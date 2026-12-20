use crate::{Action, encoder, metrics::Counters};
use futures_util::StreamExt;
use livekit::{
    options::{VideoCodec, VideoEncoderBackend, VideoEncoding},
    prelude::*,
    webrtc::{
        desktop_capturer::*, native::yuv_helper::argb_to_i420, prelude::*,
        video_source::native::NativeVideoSource, video_stream::native::NativeVideoStream,
    },
};
use serde::{Deserialize, Serialize};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::sync::{mpsc, oneshot};

#[derive(Serialize, Deserialize, Clone)]
pub struct Source {
    pub id: String,
    pub title: String,
}
/// Altura máxima enviada. Janelas menores não são ampliadas.
#[derive(Serialize, Deserialize, Clone, Copy, Default)]
pub enum Quality {
    #[default]
    #[serde(rename = "720p")]
    Hd,
    #[serde(rename = "1080p")]
    FullHd,
}
impl Quality {
    fn size(self) -> (u32, u32) {
        match self {
            Self::Hd => (1280, 720),
            Self::FullHd => (1920, 1080),
        }
    }
    fn bitrate(self) -> u64 {
        match self {
            Self::Hd => 3_500_000,
            Self::FullHd => 6_000_000,
        }
    }
}
fn capturer() -> Option<DesktopCapturer> {
    #[allow(unused_mut)]
    let mut opts = DesktopCapturerOptions::new(DesktopCaptureSourceType::Window);
    #[cfg(target_os = "macos")]
    opts.set_sck_system_picker(false);
    DesktopCapturer::new(opts)
}
#[tauri::command]
pub async fn windows() -> Result<Vec<Source>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let cap = capturer().ok_or("Captura de janela indisponível.")?;
        Ok(cap
            .get_source_list()
            .into_iter()
            .filter(|s| !s.title().trim().is_empty())
            .map(|s| Source {
                id: s.id().to_string(),
                title: s.title(),
            })
            .collect())
    })
    .await
    .map_err(|_| "Erro ao listar janelas.")?
}

fn fit(w: u32, h: u32, mw: u32, mh: u32) -> (u32, u32) {
    let scale = (mw as f64 / w as f64).min(mh as f64 / h as f64).min(1.);
    (
        ((w as f64 * scale) as u32 & !1).max(2),
        ((h as f64 * scale) as u32 & !1).max(2),
    )
}
pub struct Upload {
    pub generation: u64,
    pub sid: TrackSid,
    track: LocalVideoTrack,
    attempts: u8,
    next_check: tokio::time::Instant,
    active: Arc<AtomicBool>,
    counters: Arc<Counters>,
}
impl Upload {
    pub fn metrics(&self) -> (LocalVideoTrack, Arc<Counters>) {
        (self.track.clone(), self.counters.clone())
    }
    // publish_track resolves before the SFU necessarily sees the first RTP packet.
    // Never announce a SID until the encoder has produced a real outbound stream.
    pub async fn ready(&mut self) -> bool {
        use livekit::webrtc::stats::RtcStats;
        if self.attempts >= 4 || tokio::time::Instant::now() < self.next_check {
            return false;
        }
        let Ok(stats) = self.track.get_stats().await else {
            return false;
        };
        if !stats
            .iter()
            .any(|s| matches!(s,RtcStats::OutboundRtp(r) if r.sent.bytes_sent>0))
        {
            return false;
        }
        self.attempts += 1;
        self.next_check = tokio::time::Instant::now() + Duration::from_millis(750);
        true
    }
}
impl Drop for Upload {
    fn drop(&mut self) {
        self.active.store(false, Ordering::Release)
    }
}
/// Destino dos quadros capturados.
enum Output {
    WebRtc(NativeVideoSource),
    Gpu(encoder::Pipe),
}
impl Output {
    fn send(&self, pixels: I420Buffer) {
        match self {
            Self::WebRtc(video) => {
                video.capture_frame(&VideoFrame::new(VideoRotation::VideoRotation0, pixels));
            }
            Self::Gpu(pipe) => pipe.send(pixels),
        }
    }
}
pub async fn publish(
    room: &Room,
    source: Source,
    quality: Quality,
    generation: u64,
    actions: mpsc::Sender<Action>,
) -> Result<Upload, String> {
    let (width, height) = quality.size();
    let active = Arc::new(AtomicBool::new(true));
    let counters = Arc::new(Counters::default());
    let encoded = NativeVideoSource::new_encoded(VideoResolution { width, height });
    let pipe = encoder::start(encoder::Job {
        video: encoded.clone(),
        size: (width, height),
        max_bitrate: quality.bitrate() as u32,
        generation,
        active: active.clone(),
        counters: counters.clone(),
        actions: actions.clone(),
    })
    .await;
    let (video, backend, output) = match pipe {
        Some(pipe) => (encoded, VideoEncoderBackend::PreEncoded, Output::Gpu(pipe)),
        None => {
            let raw = NativeVideoSource::new(VideoResolution { width, height }, true);
            (
                raw.clone(),
                VideoEncoderBackend::default(),
                Output::WebRtc(raw),
            )
        }
    };
    // O ensaio pode forçar o OpenH264, usado no Windows sem GPU.
    #[cfg(test)]
    let backend = match backend {
        VideoEncoderBackend::Auto if std::env::var_os("TEST_SOFTWARE").is_some() => {
            VideoEncoderBackend::Software
        }
        other => other,
    };
    let track = LocalVideoTrack::create_video_track("janela", RtcVideoSource::Native(video));
    let options = TrackPublishOptions {
        source: TrackSource::Screenshare,
        simulcast: false,
        video_codec: VideoCodec::H264,
        video_encoding: Some(VideoEncoding {
            max_bitrate: quality.bitrate(),
            max_framerate: encoder::FPS as f64,
        }),
        video_encoder: backend,
        ..Default::default()
    };
    let published = room
        .local_participant()
        .publish_track(LocalTrack::Video(track.clone()), options)
        .await
        .map_err(|_| "Não foi possível publicar a janela.")?;
    let upload = Upload {
        generation,
        sid: published.sid(),
        track,
        attempts: 0,
        next_check: tokio::time::Instant::now() + Duration::from_millis(200),
        active: active.clone(),
        counters: counters.clone(),
    };
    #[cfg(test)]
    if source.id == "test-pattern" {
        std::thread::spawn(move || {
            let mut phase = 0u8;
            while active.load(Ordering::Acquire) {
                let mut pixels = I420Buffer::new_black(width, height);
                pixels.data_mut().0.fill(phase);
                phase = phase.wrapping_add(4);
                output.send(pixels);
                std::thread::sleep(Duration::from_millis(34));
            }
        });
        return Ok(upload);
    }
    // The OS capture object stays on one thread and only exists while there is demand.
    std::thread::spawn(move || {
        let capture = || -> Option<()> {
            let mut cap = capturer()?;
            let selected = cap
                .get_source_list()
                .into_iter()
                .find(|w| w.id().to_string() == source.id && w.title() == source.title)?;
            let (tx, rx) = std::sync::mpsc::channel();
            let enabled = active.clone();
            let converted = counters.clone();
            // O callback roda dentro de capture_frame. Seu tempo é descontado da captura.
            let inside = Arc::new(AtomicU64::new(0));
            let callback = inside.clone();
            cap.start_capture(Some(selected), move |frame| {
                if !enabled.load(Ordering::Acquire) {
                    return;
                }
                let f = match frame {
                    Ok(f) => f,
                    Err(CaptureError::Temporary) => return,
                    Err(_) => {
                        let _ = tx.send(false);
                        return;
                    }
                };
                let (w, h) = (f.width(), f.height());
                if !(2..=8192).contains(&w) || !(2..=8192).contains(&h) || f.stride() < w as u32 * 4
                {
                    return;
                }
                let began = std::time::Instant::now();
                let mut pixels = I420Buffer::new(w as u32, h as u32);
                let (sy, su, sv) = pixels.strides();
                let (y, u, v) = pixels.data_mut();
                argb_to_i420(f.data(), f.stride(), y, sy, u, su, v, sv, w, h);
                let (dw, dh) = fit(w as u32, h as u32, width, height);
                if (dw, dh) != (w as u32, h as u32) {
                    pixels = pixels.scale(dw as i32, dh as i32)
                }
                converted.frame(began.elapsed());
                if enabled.load(Ordering::Acquire) {
                    output.send(pixels);
                    let _ = tx.send(true);
                }
                callback.store(began.elapsed().as_micros() as u64, Ordering::Relaxed);
            });
            let mut last = std::time::Instant::now();
            while active.load(Ordering::Acquire) {
                let start = std::time::Instant::now();
                cap.capture_frame();
                let used = Duration::from_micros(inside.swap(0, Ordering::Relaxed));
                counters.grab(start.elapsed().saturating_sub(used));
                for ok in rx.try_iter() {
                    if !ok {
                        return None;
                    }
                    last = start
                }
                if last.elapsed() > Duration::from_secs(5) {
                    return None;
                }
                std::thread::sleep(Duration::from_millis(34).saturating_sub(start.elapsed()));
            }
            Some(())
        };
        if capture().is_none() && active.load(Ordering::Acquire) {
            let _ = actions.blocking_send(Action::Lost(generation));
        }
    });
    Ok(upload)
}

// A native window owns its framebuffer on the UI thread. Never send pixels to JS.
type Surface = softbuffer::Surface<tauri::Window, tauri::Window>;
thread_local! {static VIEW:std::cell::RefCell<Option<(String,Surface)>>=const{std::cell::RefCell::new(None)};}
pub struct Player {
    task: tokio::task::JoinHandle<()>,
    window: tauri::Window,
    track: RemoteVideoTrack,
    counters: Arc<Counters>,
}
impl Player {
    pub fn metrics(&self) -> (RemoteVideoTrack, Arc<Counters>) {
        (self.track.clone(), self.counters.clone())
    }
}
impl Drop for Player {
    fn drop(&mut self) {
        self.task.abort();
        let label = self.window.label().to_owned();
        let _ = self.window.run_on_main_thread(move || {
            VIEW.with_borrow_mut(|v| {
                if v.as_ref().is_some_and(|(id, _)| id == &label) {
                    v.take();
                }
            })
        });
        let _ = self.window.destroy();
    }
}
pub fn play(
    app: &tauri::AppHandle,
    track: RemoteVideoTrack,
    rev: u64,
    actions: mpsc::Sender<Action>,
) -> Result<Player, String> {
    let label = format!("video-{rev}");
    let window = tauri::window::WindowBuilder::new(app, &label)
        .title("Call Me Baby • Transmissão")
        .inner_size(960., 540.)
        .build()
        .map_err(|_| "Erro ao abrir player.")?;
    let close = actions.clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
            let _ = close.try_send(Action::Closed(rev));
        }
    });
    let win = window.clone();
    let counters = Arc::new(Counters::default());
    let drawn_frames = counters.clone();
    let rtc = track.rtc_track();
    let task = tokio::spawn(async move {
        let mut frames = NativeVideoStream::new(rtc);
        let mut first = true;
        let mut rgb = Vec::new();
        while let Some(frame) = frames.next().await {
            let began = std::time::Instant::now();
            let Ok(size) = win.inner_size() else { break };
            if size.width < 2 || size.height < 2 {
                continue;
            }
            let (w, h) = fit(
                frame.buffer.width(),
                frame.buffer.height(),
                size.width,
                size.height,
            );
            rgb.resize((w * h) as usize, 0u32);
            let mut pixels = frame.buffer.to_i420();
            if (w, h) != (frame.buffer.width(), frame.buffer.height()) {
                pixels = pixels.scale(w as i32, h as i32)
            }
            let (y, u, v) = pixels.data();
            let (sy, su, sv) = pixels.strides();
            livekit::webrtc::native::yuv_helper::i420_to_argb(
                y,
                sy,
                u,
                su,
                v,
                sv,
                bytemuck::cast_slice_mut(&mut rgb),
                4 * w,
                w as i32,
                h as i32,
            );
            let view = win.clone();
            let (done, wait) = oneshot::channel();
            if win
                .run_on_main_thread(move || {
                    let drawn = VIEW.with_borrow_mut(|slot| -> Option<()> {
                        if slot.as_ref().is_none_or(|(id, _)| id != view.label()) {
                            let context = softbuffer::Context::new(view.clone()).ok()?;
                            *slot =
                                Some((view.label().to_owned(), Surface::new(&context, view).ok()?));
                        }
                        let surface = &mut slot.as_mut()?.1;
                        surface
                            .resize(size.width.try_into().ok()?, size.height.try_into().ok()?)
                            .ok()?;
                        let mut dest = surface.buffer_mut().ok()?;
                        dest.fill(0);
                        for row in 0..h {
                            let start = ((row + (size.height - h) / 2) * size.width
                                + (size.width - w) / 2)
                                as usize;
                            dest[start..start + w as usize].copy_from_slice(
                                &rgb[(row * w) as usize..((row + 1) * w) as usize],
                            );
                        }
                        dest.present().ok()
                    });
                    let _ = done.send((drawn.is_some(), rgb));
                })
                .is_err()
            {
                break;
            }
            let Ok((true, buffer)) = wait.await else {
                break;
            };
            rgb = buffer;
            drawn_frames.frame(began.elapsed());
            if first {
                let _ = actions.send(Action::Frame(rev)).await;
                first = false;
            }
        }
        let _ = actions.send(Action::Closed(rev)).await;
    });
    Ok(Player {
        window,
        task,
        track,
        counters,
    })
}

#[test]
fn sizing() {
    assert_eq!(fit(3440, 1440, 1280, 720), (1280, 534));
    assert_eq!(fit(640, 480, 1280, 720), (640, 480));
    let (w, h) = Quality::FullHd.size();
    assert_eq!(fit(2560, 1440, w, h), (1920, 1080));
    assert_eq!(fit(3440, 1440, w, h), (1920, 802));
    assert_eq!(fit(1252, 720, w, h), (1252, 720));
    let q: Quality = serde_json::from_str("\"1080p\"").unwrap();
    assert_eq!(q.size(), (1920, 1080));
}
