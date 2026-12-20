use crate::{
    Action,
    auth::{self, Socket},
    metrics, video,
};
use futures_util::{SinkExt, StreamExt};
use livekit::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::Emitter;
use tokio::{
    sync::mpsc,
    time::{Duration, Instant, timeout},
};
use tokio_tungstenite::tungstenite::Message;

#[derive(Deserialize, Serialize, Default)]
#[serde(default)]
struct Member {
    id: String,
    name: String,
    stream: String,
    watching: String,
    generation: u64,
    revision: u64,
    playing: bool,
    #[serde(rename = "trackIds")]
    tracks: Tracks,
}
#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
struct Tracks {
    video: String,
    audio: String,
}
#[derive(Deserialize, Default)]
#[serde(default)]
struct Snapshot {
    id: String,
    members: Vec<Member>,
    token: String,
}
impl Snapshot {
    fn me(&self) -> Result<&Member, String> {
        self.members
            .iter()
            .find(|m| m.id == self.id)
            .ok_or("Presença removida.".into())
    }
}
#[derive(Default)]
struct Choice {
    stream: String,
    revision: u64,
    deaf: bool,
    game: bool,
}
impl Choice {
    fn selected<'a>(&self, s: &'a Snapshot) -> Option<&'a Member> {
        let me = s.me().ok()?;
        if self.stream.is_empty() || me.revision != self.revision || self.stream != me.watching {
            return None;
        }
        s.members.iter().find(|m| m.stream == self.stream)
    }
    fn wants(&self, owner: Option<&Member>, id: &str, sid: &str, source: TrackSource) -> bool {
        match source {
            TrackSource::Microphone => !self.deaf,
            TrackSource::Screenshare => owner.is_some_and(|p| p.id == id && p.tracks.video == sid),
            TrackSource::ScreenshareAudio => {
                !self.deaf
                    && self.game
                    && owner.is_some_and(|p| p.id == id && p.tracks.audio == sid)
            }
            _ => false,
        }
    }
    fn reconcile(&self, room: &Room, s: &Snapshot) -> Option<RemoteVideoTrack> {
        let owner = self.selected(s);
        let mut video = None;
        for p in room.remote_participants().values() {
            for track in p.track_publications().values() {
                let want = self.wants(
                    owner,
                    &p.identity().to_string(),
                    &track.sid().to_string(),
                    track.source(),
                );
                if want != track.is_desired() {
                    track.set_subscribed(want)
                }
                if want && let Some(RemoteTrack::Video(v)) = track.track() {
                    video = Some(v)
                }
            }
        }
        video
    }
}
const LOST: &str = "Conexão perdida. Entre novamente na sala.";
async fn send(ws: &mut Socket, v: Value) -> Result<(), String> {
    timeout(
        Duration::from_secs(3),
        ws.send(Message::Text(v.to_string().into())),
    )
    .await
    .map_err(|_| LOST)?
    .map_err(|_| LOST.into())
}
async fn read(ws: &mut Socket) -> Result<Value, String> {
    match ws.next().await {
        Some(Ok(Message::Text(t))) => serde_json::from_str(&t).map_err(|_| LOST.into()),
        Some(Ok(Message::Ping(_))) => {
            ws.flush().await.map_err(|_| LOST)?;
            Ok(Value::Null)
        }
        _ => Err(LOST.into()),
    }
}
async fn open(
    cookie: String,
    channel: Option<i64>,
) -> Result<
    (
        Socket,
        Snapshot,
        Room,
        tokio::sync::mpsc::UnboundedReceiver<RoomEvent>,
    ),
    String,
> {
    let mut ws = auth::connect(cookie, channel).await?;
    let mut s: Snapshot = serde_json::from_value(read(&mut ws).await?).map_err(|_| LOST)?;
    let mut options = RoomOptions::default();
    options.auto_subscribe = false;
    let (room, events) = Room::connect(auth::HOSTS.3, &std::mem::take(&mut s.token), options)
        .await
        .map_err(|_| "Falha ao conectar ao LiveKit.")?;
    Ok((ws, s, room, events))
}

struct Voice {
    audio: PlatformAudio,
    mic: LocalAudioTrack,
}
impl Drop for Voice {
    fn drop(&mut self) {
        self.mic.mute();
        let _ = self.audio.stop_recording();
    }
}
impl Voice {
    async fn start(room: &Room) -> Result<Self, String> {
        let audio = PlatformAudio::new().map_err(|_| "Áudio nativo indisponível.")?;
        let mic = LocalAudioTrack::create_audio_track("microfone", audio.rtc_source());
        let voice = Self { mic, audio };
        voice
            .audio
            .start_recording()
            .map_err(|_| "Confira a permissão do microfone e o dispositivo padrão.")?;
        room.local_participant()
            .publish_track(
                LocalTrack::Audio(voice.mic.clone()),
                TrackPublishOptions {
                    source: TrackSource::Microphone,
                    dtx: true,
                    ..Default::default()
                },
            )
            .await
            .map_err(|_| "Falha ao publicar voz.")?;
        Ok(voice)
    }
}
async fn stop_upload(room: &Room, upload: &mut Option<video::Upload>) -> Result<(), String> {
    if let Some(old) = upload.take() {
        let sid = old.sid.clone();
        drop(old);
        timeout(
            Duration::from_secs(3),
            room.local_participant().unpublish_track(&sid),
        )
        .await
        .map_err(|_| LOST)?
        .map_err(|_| LOST)?;
    }
    Ok(())
}

pub async fn run(
    app: tauri::AppHandle,
    cookie: String,
    channel: i64,
    tx: mpsc::Sender<Action>,
    mut rx: mpsc::Receiver<Action>,
    mut stopped: tokio::sync::oneshot::Receiver<()>,
) -> Result<(), String> {
    // Vale até o fim da chamada, depois que a sala fecha o áudio.
    #[cfg(windows)]
    let _ducking = crate::ducking::disable().await;
    let (mut ws, mut state, room, mut events) = tokio::select! {
    r=timeout(Duration::from_secs(14),open(cookie, Some(channel)))=>r.map_err(|_|LOST)??,
    _=&mut stopped=>return Ok(())
    };
    let session = async {
        let voice = timeout(Duration::from_secs(10), Voice::start(&room))
            .await
            .map_err(|_| "Tempo esgotado ao iniciar o microfone.")??;
        let mut choice = Choice {
            game: true,
            ..Default::default()
        };
        let mut source: Option<video::Source> = None;
        let mut quality = video::Quality::default();
        let mut upload: Option<video::Upload> = None;
        let mut player: Option<video::Player> = None;
        let mut heartbeat = Instant::now();
        let mut deadline = None;
        let mut timer = tokio::time::interval(Duration::from_millis(500));
        let mut notice = String::new();
        let recorder = metrics::start(app.clone());
        let mut sampled = Instant::now();
        loop {
            let me = state.me()?;
            if me.revision >= choice.revision && me.watching != choice.stream {
                choice.stream.clear();
                player.take();
                deadline = None;
            }
            let demand =
                !me.stream.is_empty() && state.members.iter().any(|p| p.watching == me.stream);
            if !demand
                || upload
                    .as_ref()
                    .is_some_and(|u| u.generation != me.generation)
            {
                stop_upload(&room, &mut upload).await?
            }
            if demand
                && upload.is_none()
                && let Some(src) = source.clone()
            {
                match timeout(
                    Duration::from_secs(6),
                    video::publish(&room, src, quality, me.generation, tx.clone()),
                )
                .await
                .map_err(|_| LOST)?
                {
                    Ok(up) => upload = Some(up),
                    Err(e) => {
                        notice = e;
                        source = None;
                        send(&mut ws, json!({"type":"share.end","streamId":me.stream})).await?
                    }
                }
            }
            if let Some(v) = choice.reconcile(&room, &state) {
                if player.is_none() {
                    match video::play(&app, v, choice.revision, tx.clone()) {
                        Ok(p) => player = Some(p),
                        Err(e) => {
                            notice = e;
                            choice.stream.clear();
                            choice.reconcile(&room, &state);
                            choice.revision += 1;
                            deadline = None;
                            send(&mut ws,json!({"type":"watch.set","streamId":"","revision":choice.revision})).await?
                        }
                    }
                }
            } else {
                player.take();
            }
            let mut speaking: Vec<_> = room
                .remote_participants()
                .values()
                .filter(|p| p.is_speaking())
                .map(|p| p.identity().to_string())
                .collect();
            if room.local_participant().is_speaking() {
                speaking.push(state.id.clone())
            }
            app.emit_to("main", "channel", json!({
                "id":state.id, "members":state.members, "speaking":speaking,
                "muted":voice.mic.is_muted(), "deaf":choice.deaf, "game":choice.game,
                "source":source, "quality":quality, "publishing":upload.is_some() && !me.tracks.video.is_empty(), "notice":notice
            })).map_err(|_| LOST)?;
            let action = loop {
                tokio::select! {
                    event = events.recv() => match event {
                        None | Some(RoomEvent::Disconnected{..} | RoomEvent::Reconnecting) => return Err(LOST.into()),
                        Some(RoomEvent::TrackPublished{..} | RoomEvent::TrackSubscribed{..}
                            | RoomEvent::TrackUnsubscribed{..} | RoomEvent::TrackUnpublished{..}
                            | RoomEvent::ActiveSpeakersChanged{..} | RoomEvent::Reconnected) => break None,
                        _ => {}
                    },
                    msg = read(&mut ws) => {
                        let msg = msg?;
                        heartbeat = Instant::now();
                        match msg["type"].as_str() {
                            Some("channel.snapshot") => {
                                state = serde_json::from_value(msg).map_err(|_|LOST)?;
                                break None
                            }
                            Some("watch.error") => {
                                notice = msg["message"].as_str().unwrap_or("Tela indisponível.").into();
                                break None
                            }
                            Some("channel.closed") => {
                                return Err(msg["message"].as_str().unwrap_or("O canal de voz foi excluído.").into())
                            }
                            _ => {}
                        }
                    },
                    _ = timer.tick() => {
                        if heartbeat.elapsed() >= Duration::from_secs(15) { return Err(LOST.into()) }
                        if deadline.is_some_and(|d| Instant::now() >= d) {
                            notice = "Sem imagem em 10 segundos.".into();
                            break Some(Action::Watch {stream:String::new()})
                        }
                        if sampled.elapsed() >= metrics::INTERVAL {
                            sampled = Instant::now();
                            // Descarta a amostra se a anterior ainda não terminou.
                            let _ = recorder.try_send(metrics::Sample {
                                announced: !me.stream.is_empty(),
                                voice: voice.mic.clone(),
                                upload: upload.as_ref().map(|u| u.metrics()),
                                player: player.as_ref().map(|p| p.metrics()),
                            });
                        }
                        if let Some(up) = upload.as_mut()
                            && me.tracks.video != up.sid.to_string() && up.ready().await {
                            send(&mut ws, json!({
                                "type":"share.ready", "streamId":me.stream,
                                "generation":me.generation,"trackIds":{"video":up.sid.to_string()}
                            })).await?;
                        }
                    },
                    action = rx.recv() => break action,
                }
            };
            let Some(action) = action else { continue };
            let me = state.me()?;
            match action {
                Action::Mute => {
                    if voice.mic.is_muted() {
                        if voice.audio.start_recording().is_ok() {
                            voice.mic.unmute()
                        } else {
                            notice = "Microfone indisponível.".into()
                        }
                    } else {
                        voice.mic.mute();
                        let _ = voice.audio.stop_recording();
                    }
                }
                Action::Deafen => choice.deaf = !choice.deaf,
                Action::Game => choice.game = !choice.game,
                Action::Watch { stream } => {
                    player.take();
                    choice.stream.clear();
                    choice.reconcile(&room, &state);
                    choice.revision += 1;
                    choice.stream = stream;
                    deadline = (!choice.stream.is_empty())
                        .then(|| Instant::now() + Duration::from_secs(10));
                    if deadline.is_some() {
                        notice.clear()
                    }
                    send(&mut ws,json!({"type":"watch.set","streamId":choice.stream,"revision":choice.revision})).await?;
                }
                Action::Frame(r) if r == choice.revision => {
                    if let Some(p) = choice.selected(&state) {
                        deadline = None;
                        send(&mut ws,json!({"type":"watch.playing","streamId":p.stream,"generation":p.generation,"revision":r})).await?
                    }
                }
                Action::Closed(r) if r == choice.revision => {
                    let _ = tx.try_send(Action::Watch {
                        stream: String::new(),
                    });
                }
                Action::Share {
                    source: src,
                    quality: chosen,
                } if source.is_none() && me.stream.is_empty() => {
                    notice.clear();
                    source = Some(src);
                    quality = chosen;
                    crate::encoder::retry();
                    send(&mut ws, json!({"type":"share.offer"})).await?;
                }
                Action::Lost(g) if upload.as_ref().is_some_and(|u| u.generation == g) => {
                    notice = "A janela não está disponível.".into();
                    let _ = tx.try_send(Action::End);
                }
                // O laço publica de novo enquanto houver quem assista.
                Action::Software(g) if upload.as_ref().is_some_and(|u| u.generation == g) => {
                    stop_upload(&room, &mut upload).await?;
                }
                Action::End if !me.stream.is_empty() => {
                    source = None;
                    stop_upload(&room, &mut upload).await?;
                    send(&mut ws, json!({"type":"share.end","streamId":me.stream})).await?;
                }
                _ => {}
            }
        }
    };
    let result = tokio::select! {r=session=>r,_=stopped=>Ok(())};
    drop(ws);
    let _ = timeout(Duration::from_secs(4), room.close()).await;
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn selective() {
        let m = Member {
            id: "a".into(),
            tracks: Tracks {
                video: "v".into(),
                audio: "s".into(),
            },
            ..Default::default()
        };
        let mut c = Choice::default();
        assert!(c.wants(None, "a", "mic", TrackSource::Microphone));
        assert!(!c.wants(None, "a", "v", TrackSource::Screenshare));
        assert!(!c.wants(Some(&m), "b", "v", TrackSource::Screenshare));
        assert!(!c.wants(Some(&m), "a", "stale", TrackSource::Screenshare));
        assert!(!c.wants(Some(&m), "a", "v", TrackSource::Camera));
        assert!(!c.wants(Some(&m), "a", "s", TrackSource::ScreenshareAudio));
        c.game = true;
        assert!(c.wants(Some(&m), "a", "s", TrackSource::ScreenshareAudio));
        c.deaf = true;
        assert!(!c.wants(None, "a", "mic", TrackSource::Microphone));
        assert!(!c.wants(Some(&m), "a", "s", TrackSource::ScreenshareAudio));
        assert!(c.wants(Some(&m), "a", "v", TrackSource::Screenshare));
    }

    #[cfg(feature = "local")]
    #[tokio::test(flavor = "multi_thread", worker_threads = 3)]
    #[ignore = "requires the isolated local test stack and the web peer"]
    async fn web_peer() {
        use livekit::webrtc::{
            audio_source::native::NativeAudioSource, audio_stream::native::NativeAudioStream,
            prelude::*, video_stream::native::NativeVideoStream,
        };
        let (user, cookie) =
            auth::authenticate("Native".into(), std::env::var("TEST_PASSWORD").unwrap())
                .await
                .unwrap();
        assert_eq!(user.username, "Native");
        let (mut ws, mut s, room, mut events) = open(cookie, Some(1)).await.unwrap();
        let audio = NativeAudioSource::new(AudioSourceOptions::default(), 48000, 1, 100);
        let mic =
            LocalAudioTrack::create_audio_track("test", RtcAudioSource::Native(audio.clone()));
        room.local_participant()
            .publish_track(
                LocalTrack::Audio(mic),
                TrackPublishOptions {
                    source: TrackSource::Microphone,
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        let pump = tokio::spawn(async move {
            let mut frame = AudioFrame::new(48000, 1, 480);
            for (i, x) in frame.data.to_mut().iter_mut().enumerate() {
                *x = ((i as f32 * std::f32::consts::TAU / 100.).sin() * 6000.) as i16;
            }
            loop {
                audio.capture_frame(&frame).await.unwrap();
            }
        });
        let mut choice = Choice::default();
        let mut heard = false;
        let receive = async {
            loop {
                choice.reconcile(&room, &s);
                if heard
                    && choice.stream.is_empty()
                    && let Some(p) = s.members.iter().find(|p| !p.stream.is_empty())
                {
                    choice.stream = p.stream.clone();
                    choice.revision = 1;
                    send(
                        &mut ws,
                        json!({"type":"watch.set","streamId":choice.stream,"revision":1}),
                    )
                    .await
                    .unwrap();
                }
                let event = tokio::select! {
                    msg = read(&mut ws) => {
                        let msg = msg.unwrap();
                        if msg["type"] == "channel.snapshot" { s = serde_json::from_value(msg).unwrap(); }
                        continue
                    }
                    e = events.recv() => e.unwrap(),
                };
                match event {
                    RoomEvent::TrackSubscribed {
                        track: RemoteTrack::Audio(a),
                        ..
                    } => {
                        let mut stream = NativeAudioStream::new(a.rtc_track(), 48000, 1);
                        while let Some(f) = stream.next().await {
                            if f.data.iter().any(|v| v.unsigned_abs() > 50) {
                                heard = true;
                                println!("Áudio Web recebido no Rust");
                                break;
                            }
                        }
                    }
                    RoomEvent::TrackSubscribed {
                        track: RemoteTrack::Video(v),
                        ..
                    } => {
                        assert!(heard && !choice.stream.is_empty());
                        let mut stream = NativeVideoStream::new(v.rtc_track());
                        let f = stream.next().await.unwrap();
                        println!("Vídeo recebido: {}x{}", f.buffer.width(), f.buffer.height());
                        assert!(f.buffer.width() > 0);
                        send(&mut ws,json!({"type":"watch.playing","streamId":choice.stream,"generation":choice.selected(&s).unwrap().generation,"revision":1})).await.unwrap();
                        tokio::time::sleep(Duration::from_millis(1200)).await;
                        send(
                            &mut ws,
                            json!({"type":"watch.set","streamId":"","revision":2}),
                        )
                        .await
                        .unwrap();
                        break;
                    }
                    _ => {}
                }
            }
        };
        timeout(Duration::from_secs(25), receive).await.unwrap();
        send(&mut ws, json!({"type":"share.offer"})).await.unwrap();
        let (actions, mut failures) = mpsc::channel(4);
        // Com falha simulada da GPU, espera a troca para o encoder do WebRTC.
        let mut fallback = std::env::var_os("TEST_ENCODED_FAIL").is_some();
        let mut upload: Option<video::Upload> = None;
        let mut played = false;
        let publish = async {
            loop {
                let msg = read(&mut ws).await.unwrap();
                if msg["type"] == "watch.error" {
                    panic!("erro de controle: {}", msg["message"])
                }
                if msg["type"] != "channel.snapshot" {
                    continue;
                }
                let state: Snapshot = serde_json::from_value(msg).unwrap();
                let me = state.me().unwrap();
                if me.stream.is_empty() {
                    continue;
                }
                if let Some(viewer) = state.members.iter().find(|m| m.watching == me.stream) {
                    if upload.is_none() {
                        let source = video::Source {
                            id: "test-pattern".into(),
                            title: "Synthetic".into(),
                        };
                        let mut up = video::publish(
                            &room,
                            source,
                            video::Quality::FullHd,
                            me.generation,
                            actions.clone(),
                        )
                        .await
                        .unwrap();
                        while !up.ready().await {
                            tokio::time::sleep(Duration::from_millis(100)).await
                        }
                        send(&mut ws,json!({"type":"share.ready","generation":me.generation,"streamId":me.stream,"trackIds":{"video":up.sid.to_string()}})).await.unwrap();
                        upload = Some(up);
                    }
                    if viewer.playing && !played {
                        tokio::time::sleep(Duration::from_millis(600)).await;
                        let (track, counters) = upload.as_ref().unwrap().metrics();
                        metrics::check_sent(&track, &counters).await;
                        if fallback {
                            assert!(matches!(
                                failures.recv().await,
                                Some(Action::Software(g)) if g == me.generation
                            ));
                            println!("Falha simulada: {}", crate::encoder::warning());
                            stop_upload(&room, &mut upload).await.unwrap();
                            let source = video::Source {
                                id: "test-pattern".into(),
                                title: "Synthetic".into(),
                            };
                            let mut up = video::publish(
                                &room,
                                source,
                                video::Quality::FullHd,
                                me.generation,
                                actions.clone(),
                            )
                            .await
                            .unwrap();
                            while !up.ready().await {
                                tokio::time::sleep(Duration::from_millis(100)).await
                            }
                            send(&mut ws,json!({"type":"share.ready","generation":me.generation,"streamId":me.stream,"trackIds":{"video":up.sid.to_string()}})).await.unwrap();
                            let (track, counters) = up.metrics();
                            metrics::check_sent(&track, &counters).await;
                            upload = Some(up);
                            fallback = false;
                        }
                    }
                    played |= viewer.playing;
                } else if played {
                    stop_upload(&room, &mut upload).await.unwrap();
                    assert_eq!(room.local_participant().track_publications().len(), 1);
                    println!("Envio nativo encerrado, somente voz publicada");
                    break;
                }
            }
        };
        timeout(Duration::from_secs(20), publish).await.unwrap();
        pump.abort();
        room.close().await.unwrap();
    }
}
