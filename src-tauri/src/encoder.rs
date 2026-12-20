//! Codificação de vídeo fora do WebRTC, usada para alcançar a GPU no Windows.
//! O WebRTC recebe os quadros prontos e só informa a taxa e quando precisa de um quadro-chave.
use crate::{Action, metrics::Counters};
use livekit::webrtc::{
    prelude::*,
    video_frame::{EncodedFrameType, EncodedVideoCodec, EncodedVideoFrame},
    video_source::native::NativeVideoSource,
};
use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

#[cfg(windows)]
use crate::media_foundation::Runtime;

pub const FPS: u32 = 30;
/// Taxa até o WebRTC medir a rede.
const START_BITRATE: u32 = 1_500_000;
const MIN_BITRATE: u32 = 150_000;
/// Redimensionar a janela recria o encoder. Espera o tamanho estabilizar.
const SETTLE: Duration = Duration::from_millis(300);
const KEY_INTERVAL: Duration = Duration::from_millis(300);

/// Um quadro H.264 em Annex B.
pub struct Unit {
    pub data: Vec<u8>,
    pub key: bool,
    pub timestamp_us: i64,
}
pub trait Backend {
    fn name(&self) -> &str;
    fn bitrate(&mut self, bps: u32);
    /// Pode devolver quadros anteriores, ou nenhum, conforme o atraso do encoder.
    fn encode(
        &mut self,
        frame: &I420Buffer,
        timestamp_us: i64,
        key: bool,
    ) -> Result<Vec<Unit>, String>;
}

/// Sem encoder próprio fora do Windows: no macOS o WebRTC já usa o VideoToolbox.
#[cfg(not(windows))]
struct Runtime;
#[cfg(not(windows))]
impl Runtime {
    fn new() -> Result<Self, String> {
        Ok(Self)
    }
    fn open(&self, _width: u32, _height: u32, _bps: u32) -> Result<Box<dyn Backend>, String> {
        #[cfg(test)]
        if let Some(path) = std::env::var_os("TEST_ENCODED") {
            return tests::Replay::open(path);
        }
        Err(String::new())
    }
}

static FAILED: AtomicBool = AtomicBool::new(false);
static WARNING: Mutex<String> = Mutex::new(String::new());

/// Motivo de a transmissão não usar a GPU. Vazio quando não houve falha.
pub fn warning() -> String {
    WARNING.lock().map(|w| w.clone()).unwrap_or_default()
}
/// Uma nova transmissão volta a tentar a GPU.
pub fn retry() {
    FAILED.store(false, Ordering::Release);
    if let Ok(mut w) = WARNING.lock() {
        w.clear();
    }
}
fn fail(reason: String) {
    FAILED.store(true, Ordering::Release);
    if let Ok(mut w) = WARNING.lock() {
        *w = reason;
    }
}

pub struct Job {
    pub video: NativeVideoSource,
    pub size: (u32, u32),
    pub max_bitrate: u32,
    pub generation: u64,
    pub active: Arc<AtomicBool>,
    pub counters: Arc<Counters>,
    pub actions: tokio::sync::mpsc::Sender<Action>,
}
pub struct Pipe(mpsc::SyncSender<(I420Buffer, i64)>);
impl Pipe {
    /// Descarta o quadro se o encoder estiver ocupado, para não acumular atraso.
    pub fn send(&self, frame: I420Buffer) {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        let _ = self.0.try_send((frame, now.as_micros() as i64));
    }
}

/// Abre o encoder e só devolve o canal depois que ele codificou quadros de teste.
pub async fn start(job: Job) -> Option<Pipe> {
    if FAILED.load(Ordering::Acquire) {
        return None;
    }
    let (tx, rx) = mpsc::sync_channel(1);
    let (ready, opened) = tokio::sync::oneshot::channel();
    // Os objetos do encoder não mudam de thread.
    std::thread::spawn(move || {
        let runtime = match Runtime::new() {
            Ok(runtime) => runtime,
            Err(e) => {
                let _ = ready.send(Err(e));
                return;
            }
        };
        let bitrate = START_BITRATE.min(job.max_bitrate);
        let backend = match runtime.open(job.size.0, job.size.1, bitrate) {
            Ok(backend) => backend,
            Err(e) => {
                let _ = ready.send(Err(e));
                return;
            }
        };
        if ready.send(Ok(())).is_err() {
            return;
        }
        job.counters.encoder(backend.name());
        if let Err(e) = run(&runtime, backend, bitrate, &job, rx)
            && job.active.load(Ordering::Acquire)
        {
            fail(e);
            let _ = job.actions.blocking_send(Action::Software(job.generation));
        }
    });
    let reason = match tokio::time::timeout(Duration::from_secs(3), opened).await {
        Ok(Ok(Ok(()))) => return Some(Pipe(tx)),
        Ok(Ok(Err(e))) => e,
        Ok(Err(_)) => "encoder encerrado".into(),
        Err(_) => "tempo esgotado ao abrir o encoder".into(),
    };
    fail(reason);
    None
}

fn run(
    runtime: &Runtime,
    first: Box<dyn Backend>,
    mut bitrate: u32,
    job: &Job,
    frames: mpsc::Receiver<(I420Buffer, i64)>,
) -> Result<(), String> {
    let mut backend = Some(first);
    let mut size = job.size;
    let mut resizing: Option<((u32, u32), Instant)> = None;
    let mut key = true;
    let mut last_key: Option<Instant> = None;
    while let Ok((frame, timestamp_us)) = frames.recv() {
        if !job.active.load(Ordering::Acquire) {
            break;
        }
        let current = (frame.width(), frame.height());
        if current != size {
            let since = match resizing {
                Some((target, since)) if target == current => since,
                _ => Instant::now(),
            };
            resizing = Some((current, since));
            if last_key.is_some() && since.elapsed() < SETTLE {
                continue;
            }
            // Fecha antes de abrir: a GPU limita as sessões simultâneas.
            drop(backend.take());
            size = current;
            key = true;
            last_key = None;
        }
        resizing = None;
        if let Some(rate) = job.video.take_rate_control_request() {
            let wanted = (rate.target_bitrate_bps.min(job.max_bitrate as u64) as u32)
                .max(MIN_BITRATE.min(job.max_bitrate));
            // Mudanças pequenas não compensam o custo de reconfigurar o encoder.
            if wanted.abs_diff(bitrate) > bitrate / 20 {
                bitrate = wanted;
                if let Some(b) = backend.as_mut() {
                    b.bitrate(bitrate)
                }
            }
        }
        let encoder = match backend.as_mut() {
            Some(b) => b,
            None => backend.insert(runtime.open(size.0, size.1, bitrate)?),
        };
        key |= job.video.take_keyframe_request();
        let force = key && last_key.is_none_or(|at| at.elapsed() >= KEY_INTERVAL);
        if force {
            key = false;
            last_key = Some(Instant::now());
        }
        let began = Instant::now();
        let units = encoder.encode(&frame, timestamp_us, force)?;
        job.counters.encoded(began.elapsed());
        for unit in units {
            job.video.capture_encoded_frame(&EncodedVideoFrame {
                codec: EncodedVideoCodec::H264,
                payload: &unit.data,
                timestamp_us: unit.timestamp_us,
                frame_type: if unit.key {
                    EncodedFrameType::Key
                } else {
                    EncodedFrameType::Delta
                },
                resolution: VideoResolution {
                    width: size.0,
                    height: size.1,
                },
                frame_metadata: None,
            });
        }
    }
    Ok(())
}

/// Início de cada NAL, contando o código de início, e o seu tipo.
fn nals(data: &[u8]) -> Vec<(usize, u8)> {
    let mut found = Vec::new();
    let mut i = 0;
    while i + 3 < data.len() {
        if data[i..i + 3] == [0, 0, 1] {
            let start = if i > 0 && data[i - 1] == 0 { i - 1 } else { i };
            found.push((start, data[i + 3] & 0x1f));
            i += 3;
        } else {
            i += 1;
        }
    }
    found
}
/// Guarda SPS e PPS e os repõe nos quadros-chave que vierem sem eles.
/// Quem começa a assistir depois depende disso. Devolve se o quadro é chave.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
pub fn complete(data: &mut Vec<u8>, header: &mut Vec<u8>) -> Result<bool, String> {
    let found = nals(data);
    let has = |kind| found.iter().any(|(_, k)| *k == kind);
    if has(7) && has(8) {
        header.clear();
        for (i, (start, kind)) in found.iter().enumerate() {
            if matches!(kind, 7 | 8) {
                let end = found.get(i + 1).map_or(data.len(), |(next, _)| *next);
                header.extend_from_slice(&data[*start..end]);
            }
        }
    } else if has(5) {
        if header.is_empty() {
            return Err("quadro-chave sem SPS".into());
        }
        data.splice(0..0, header.iter().copied());
    }
    Ok(has(5))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Repete um arquivo H.264 gravado. Um pedido de quadro-chave volta ao começo.
    pub struct Replay {
        units: Vec<Vec<u8>>,
        next: usize,
        total: usize,
        fail_at: usize,
    }
    impl Replay {
        pub fn open(path: std::ffi::OsString) -> Result<Box<dyn Backend>, String> {
            let data = std::fs::read(path).map_err(|e| e.to_string())?;
            // O arquivo de teste começa cada quadro com um delimitador (AUD).
            let mut cuts: Vec<_> = nals(&data)
                .into_iter()
                .filter(|(_, kind)| *kind == 9)
                .map(|(at, _)| at)
                .collect();
            cuts.push(data.len());
            Ok(Box::new(Self {
                units: cuts.windows(2).map(|c| data[c[0]..c[1]].to_vec()).collect(),
                next: 0,
                total: 0,
                fail_at: std::env::var("TEST_ENCODED_FAIL")
                    .map_or(usize::MAX, |n| n.parse().unwrap()),
            }))
        }
    }
    impl Backend for Replay {
        fn name(&self) -> &str {
            "Replay"
        }
        fn bitrate(&mut self, bps: u32) {
            println!("Taxa pedida pelo WebRTC: {bps}");
        }
        fn encode(
            &mut self,
            _: &I420Buffer,
            timestamp_us: i64,
            key: bool,
        ) -> Result<Vec<Unit>, String> {
            self.total += 1;
            if self.total > self.fail_at {
                return Err("falha simulada".into());
            }
            if key || self.next == self.units.len() {
                println!("Quadro-chave no quadro {}", self.total);
                self.next = 0;
            }
            let mut data = self.units[self.next].clone();
            self.next += 1;
            let key = complete(&mut data, &mut Vec::new())?;
            Ok(vec![Unit {
                data,
                key,
                timestamp_us,
            }])
        }
    }

    #[test]
    fn parameter_sets() {
        let sps = [0, 0, 0, 1, 0x67, 1, 2];
        let pps = [0, 0, 1, 0x68, 3];
        let idr = [0, 0, 0, 1, 0x65, 9, 9];
        let delta = vec![0, 0, 0, 1, 0x41, 7];
        let mut header = Vec::new();
        assert!(complete(&mut idr.to_vec(), &mut header).is_err());
        let mut full = [&sps[..], &pps, &idr].concat();
        let original = full.clone();
        assert_eq!(complete(&mut full, &mut header), Ok(true));
        assert_eq!(full, original);
        assert_eq!(header, [&sps[..], &pps].concat());
        let mut bare = idr.to_vec();
        assert_eq!(complete(&mut bare, &mut header), Ok(true));
        assert_eq!(bare, original);
        let mut same = delta.clone();
        assert_eq!(complete(&mut same, &mut header), Ok(false));
        assert_eq!(same, delta);
    }
}
