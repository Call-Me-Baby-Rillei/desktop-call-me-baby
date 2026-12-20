//! Desempenho da chamada em CSV, uma linha a cada 2 s. Nunca inclui nomes, contas ou títulos de janela.
use livekit::{prelude::*, webrtc::stats::RtcStats};
use serde::Serialize;
use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    sync::{
        Arc, OnceLock,
        atomic::{AtomicU64, Ordering::Relaxed},
    },
    time::{Duration, Instant},
};
use sysinfo::{CpuRefreshKind, Pid, ProcessRefreshKind, ProcessesToUpdate, System};
use tauri::{Emitter, Manager};
use tokio::{sync::mpsc, time::timeout};

pub const INTERVAL: Duration = Duration::from_secs(2);
const KEEP: usize = 20;
const HEADER: &str = "hora,segundos,versao,sistema,processador,transmissao,assistindo,\
cpu_app_pct,cpu_motor_pct,cpu_interface_pct,ram_app_mb,ram_motor_mb,ram_interface_mb,\
cpu_total_pct,medicao_ms,\
envio_encoder,envio_hardware,envio_largura,envio_altura,captura_fps,captura_ms,conversao_ms,\
envio_fps,codificacao_ms,envio_kbps,envio_limitacao,envio_perda_pct,envio_rtt_ms,\
recepcao_decoder,recepcao_hardware,recepcao_largura,recepcao_altura,recepcao_fps,\
decodificacao_ms,recepcao_kbps,recepcao_descartados,apresentacao_fps,apresentacao_ms,\
envio_gpu_aviso,ping_ms";

/// Totais acumulados nas threads de mídia. `grab` é a captura e `work` a conversão ou apresentação.
#[derive(Default)]
pub struct Counters {
    frames: AtomicU64,
    grab: AtomicU64,
    work: AtomicU64,
    /// Nome e tempo do encoder próprio, que o WebRTC não enxerga.
    encoder: OnceLock<String>,
    encode: AtomicU64,
}
impl Counters {
    pub fn encoder(&self, name: &str) {
        let _ = self.encoder.set(name.into());
    }
    pub fn encoded(&self, time: Duration) {
        self.encode.fetch_add(time.as_micros() as u64, Relaxed);
    }
    pub fn frame(&self, work: Duration) {
        self.frames.fetch_add(1, Relaxed);
        self.work.fetch_add(work.as_micros() as u64, Relaxed);
    }
    pub fn grab(&self, time: Duration) {
        self.grab.fetch_add(time.as_micros() as u64, Relaxed);
    }
    fn totals(&self) -> [f64; 3] {
        [&self.frames, &self.grab, &self.work].map(|v| v.load(Relaxed) as f64)
    }
}

pub struct Sample {
    pub announced: bool,
    /// Faixa de voz, usada para medir o ping até o servidor de mídia.
    pub voice: LocalAudioTrack,
    pub upload: Option<(LocalVideoTrack, Arc<Counters>)>,
    pub player: Option<(RemoteVideoTrack, Arc<Counters>)>,
}

/// Uma direção do vídeo. Valores por quadro ficam vazios quando o intervalo não teve quadros.
#[derive(Default, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Video {
    codec: String,
    hardware: bool,
    width: u32,
    height: u32,
    fps: Option<f64>,
    codec_ms: Option<f64>,
    kbps: Option<f64>,
    local_fps: Option<f64>,
    grab_ms: Option<f64>,
    work_ms: Option<f64>,
    limitation: &'static str,
    loss_pct: Option<f64>,
    rtt_ms: Option<f64>,
    dropped: u32,
}
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Report {
    cpu: Option<f64>,
    ram_mb: Option<f64>,
    #[serde(skip)]
    used: Option<Used>,
    upload: Option<Video>,
    player: Option<Video>,
    ping_ms: Option<f64>,
    saving: bool,
}

/// Totais anteriores de uma faixa. Uma faixa nova recomeça a contagem.
#[derive(Default)]
struct Previous(Option<(String, Instant, [f64; 6])>);
impl Previous {
    /// `now`: quadros do codec, segundos no codec, bytes, quadros locais, µs de captura, µs de trabalho.
    fn apply(&mut self, id: String, at: Instant, now: [f64; 6], video: &mut Video) {
        if let Some((old, then, before)) = &self.0
            && *old == id
        {
            let secs = at.duration_since(*then).as_secs_f64();
            let d: [f64; 6] = std::array::from_fn(|i| (now[i] - before[i]).max(0.));
            let per = |total: f64, count: f64| (count > 0.).then(|| total / count);
            video.fps = per(d[0], secs);
            video.codec_ms = per(d[1] * 1000., d[0]);
            video.kbps = per(d[2] * 8. / 1000., secs);
            video.local_fps = per(d[3], secs);
            video.grab_ms = per(d[4] / 1000., d[3]);
            video.work_ms = per(d[5] / 1000., d[3]);
        }
        self.0 = Some((id, at, now));
    }
}

async fn sent(
    track: &LocalVideoTrack,
    counters: &Counters,
    previous: &mut Previous,
) -> Option<Video> {
    let stats = timeout(Duration::from_secs(1), track.get_stats())
        .await
        .ok()?
        .ok()?;
    let mut video = Video::default();
    let mut found = false;
    for stat in stats {
        match stat {
            RtcStats::OutboundRtp(r) if r.stream.kind == "video" => {
                use livekit::webrtc::stats::QualityLimitationReason::*;
                let o = r.outbound;
                let [frames, grab, work] = counters.totals();
                video.codec = o.encoder_implementation;
                video.hardware = o.power_efficient_encoder;
                let mut encode_time = o.total_encode_time;
                if let Some(name) = counters.encoder.get() {
                    video.codec = name.clone();
                    video.hardware = true;
                    encode_time = counters.encode.load(Relaxed) as f64 / 1e6;
                }
                (video.width, video.height) = (o.frame_width, o.frame_height);
                video.limitation = match o.quality_limitation_reason {
                    None => "nenhuma",
                    Cpu => "cpu",
                    Bandwidth => "rede",
                    Other => "outra",
                };
                previous.apply(
                    track.sid().to_string(),
                    Instant::now(),
                    [
                        o.frames_encoded as f64,
                        encode_time,
                        r.sent.bytes_sent as f64,
                        frames,
                        grab,
                        work,
                    ],
                    &mut video,
                );
                found = true;
            }
            RtcStats::RemoteInboundRtp(r) if r.stream.kind == "video" => {
                video.loss_pct = Some(r.remote_inbound.fraction_lost * 100.);
                video.rtt_ms = Some(r.remote_inbound.round_trip_time * 1000.);
            }
            _ => {}
        }
    }
    found.then_some(video)
}
/// Ida e volta do par ICE em uso, em milissegundos.
async fn ping(track: &LocalAudioTrack) -> Option<f64> {
    let stats = timeout(Duration::from_secs(1), track.get_stats())
        .await
        .ok()?
        .ok()?;
    stats.into_iter().find_map(|stat| match stat {
        RtcStats::CandidatePair(c)
            if c.candidate_pair.nominated && c.candidate_pair.current_round_trip_time > 0. =>
        {
            Some(c.candidate_pair.current_round_trip_time * 1000.)
        }
        _ => None,
    })
}
async fn received(
    track: &RemoteVideoTrack,
    counters: &Counters,
    previous: &mut Previous,
) -> Option<Video> {
    let stats = timeout(Duration::from_secs(1), track.get_stats())
        .await
        .ok()?
        .ok()?;
    stats.into_iter().find_map(|stat| {
        let RtcStats::InboundRtp(r) = stat else {
            return None;
        };
        if r.stream.kind != "video" {
            return None;
        }
        let i = r.inbound;
        let [frames, grab, work] = counters.totals();
        let mut video = Video {
            codec: i.decoder_implementation,
            hardware: i.power_efficient_decoder,
            width: i.frame_width,
            height: i.frame_height,
            dropped: i.frames_dropped,
            ..Default::default()
        };
        previous.apply(
            track.sid().to_string(),
            Instant::now(),
            [
                i.frames_decoded as f64,
                i.total_decode_time,
                i.bytes_received as f64,
                frames,
                grab,
                work,
            ],
            &mut video,
        );
        Some(video)
    })
}

/// Leituras diretas do Windows. O `sysinfo` soma páginas compartilhadas na RAM e, se os
/// contadores de desempenho não abrem, recarrega todos eles a cada leitura de CPU.
#[cfg(windows)]
mod native {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, FILETIME},
        System::{
            ProcessStatus::{
                GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX2,
            },
            Threading::{GetSystemTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
        },
    };

    /// Conjunto de trabalho privado, o valor da coluna Memória do Gerenciador de Tarefas.
    /// Exige Windows 10 22H2 ou mais novo.
    pub fn private_memory(pid: u32) -> Option<u64> {
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return None;
            }
            let mut info: PROCESS_MEMORY_COUNTERS_EX2 = std::mem::zeroed();
            let size = size_of::<PROCESS_MEMORY_COUNTERS_EX2>() as u32;
            info.cb = size;
            let ok = GetProcessMemoryInfo(
                handle,
                (&raw mut info).cast::<PROCESS_MEMORY_COUNTERS>(),
                size,
            );
            CloseHandle(handle);
            // Versões antigas aceitam a estrutura, mas deixam o campo novo zerado.
            (ok != 0 && info.PrivateWorkingSetSize > 0).then_some(info.PrivateWorkingSetSize as u64)
        }
    }
    /// Tempo ocioso e tempo total somados em todos os núcleos.
    pub fn system_times() -> Option<(u64, u64)> {
        let mut t = [FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        }; 3];
        let [idle, kernel, user] = &mut t;
        if unsafe { GetSystemTimes(idle, kernel, user) } == 0 {
            return None;
        }
        let [idle, kernel, user] =
            t.map(|t| (t.dwHighDateTime as u64) << 32 | t.dwLowDateTime as u64);
        // O tempo de kernel já inclui o ocioso.
        Some((idle, kernel + user))
    }
}

/// Uso de um grupo de processos. A CPU é a porcentagem da máquina inteira.
#[derive(Clone, Copy, Default)]
struct Load {
    cpu: f64,
    ram_mb: Option<f64>,
}
impl Load {
    fn add(&mut self, other: Load) {
        self.cpu += other.cpu;
        self.ram_mb = self.ram_mb.zip(other.ram_mb).map(|(a, b)| a + b);
    }
}
#[derive(Clone, Copy)]
struct Used {
    /// Processo principal em Rust: voz, vídeo e captura.
    engine: Load,
    /// Processos filhos, que no Windows são os do WebView2.
    interface: Load,
    system_cpu: Option<f64>,
    cost_ms: f64,
}
struct Usage {
    system: System,
    root: Pid,
    #[cfg(windows)]
    times: Option<(u64, u64)>,
}
impl Usage {
    fn new() -> Option<Self> {
        let mut usage = Self {
            system: System::new().ok()?,
            root: Pid::from_u32(std::process::id()),
            #[cfg(windows)]
            times: None,
        };
        usage.system.refresh_cpu_list(CpuRefreshKind::nothing());
        usage.read();
        Some(usage)
    }
    #[cfg(windows)]
    fn system_cpu(&mut self) -> Option<f64> {
        let now = native::system_times();
        let before = std::mem::replace(&mut self.times, now);
        let ((idle, total), (idle0, total0)) = now.zip(before)?;
        let span = total.saturating_sub(total0);
        (span > 0).then(|| 100. - 100. * idle.saturating_sub(idle0) as f64 / span as f64)
    }
    #[cfg(not(windows))]
    fn system_cpu(&mut self) -> Option<f64> {
        self.system.refresh_cpu_usage();
        Some(self.system.global_cpu_usage() as f64)
    }
    fn read(&mut self) -> Used {
        let began = Instant::now();
        let system_cpu = self.system_cpu();
        let kind = ProcessRefreshKind::nothing().with_cpu();
        #[cfg(not(windows))]
        let kind = kind.with_memory();
        self.system
            .refresh_processes_specifics(ProcessesToUpdate::All, true, kind);
        let processes = self.system.processes();
        let ours = |mut pid: Pid| {
            // Limite contra ciclos: o Windows reutiliza PIDs de pais encerrados.
            for _ in 0..16 {
                if pid == self.root {
                    return true;
                }
                match processes.get(&pid).and_then(|p| p.parent()) {
                    Some(parent) => pid = parent,
                    None => return false,
                }
            }
            false
        };
        let cores = self.system.cpus().len().max(1) as f64;
        let mut engine = Load::default();
        let mut interface = Load {
            cpu: 0.,
            ram_mb: Some(0.),
        };
        for (pid, process) in processes.iter().filter(|(pid, _)| ours(**pid)) {
            #[cfg(windows)]
            let bytes = native::private_memory(pid.as_u32());
            #[cfg(not(windows))]
            let bytes = Some(process.memory());
            let load = Load {
                cpu: process.cpu_usage() as f64 / cores,
                ram_mb: bytes.map(|b| b as f64 / 1_048_576.),
            };
            if *pid == self.root {
                engine = load;
            } else {
                interface.add(load);
            }
        }
        Used {
            engine,
            interface,
            system_cpu,
            cost_ms: began.elapsed().as_secs_f64() * 1000.,
        }
    }
}

fn text(value: &str) -> String {
    format!("\"{}\"", value.replace('"', "\"\""))
}
fn number(value: Option<f64>) -> String {
    value.map_or(String::new(), |v| format!("{v:.2}"))
}
fn row(prefix: &[String], report: &Report) -> String {
    let mut cells = prefix.to_vec();
    let used = report.used;
    cells.extend(
        [
            report.cpu,
            used.map(|u| u.engine.cpu),
            used.map(|u| u.interface.cpu),
            report.ram_mb,
            used.and_then(|u| u.engine.ram_mb),
            used.and_then(|u| u.interface.ram_mb),
            used.and_then(|u| u.system_cpu),
            used.map(|u| u.cost_ms),
        ]
        .map(number),
    );
    match &report.upload {
        Some(v) => cells.extend([
            text(&v.codec),
            (v.hardware as u8).to_string(),
            v.width.to_string(),
            v.height.to_string(),
            number(v.local_fps),
            number(v.grab_ms),
            number(v.work_ms),
            number(v.fps),
            number(v.codec_ms),
            number(v.kbps),
            v.limitation.into(),
            number(v.loss_pct),
            number(v.rtt_ms),
        ]),
        None => cells.extend(vec![String::new(); 13]),
    }
    match &report.player {
        Some(v) => cells.extend([
            text(&v.codec),
            (v.hardware as u8).to_string(),
            v.width.to_string(),
            v.height.to_string(),
            number(v.fps),
            number(v.codec_ms),
            number(v.kbps),
            v.dropped.to_string(),
            number(v.local_fps),
            number(v.work_ms),
        ]),
        None => cells.extend(vec![String::new(); 10]),
    }
    cells.push(text(&crate::encoder::warning()));
    cells.push(number(report.ping_ms));
    cells.join(",")
}

fn folder(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_log_dir()
        .map_err(|_| "Pasta de métricas indisponível.")?
        .join("metricas");
    fs::create_dir_all(&dir).map_err(|_| "Não foi possível criar a pasta de métricas.")?;
    Ok(dir)
}
fn create(dir: &Path) -> Option<File> {
    let mut old: Vec<_> = fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("chamada-") && n.ends_with(".csv"))
        })
        .collect();
    // O nome começa pela data, então a ordem alfabética é a cronológica.
    old.sort();
    for path in old.iter().take((old.len() + 1).saturating_sub(KEEP)) {
        let _ = fs::remove_file(path);
    }
    let name = chrono::Local::now().format("chamada-%Y-%m-%d-%H%M%S.csv");
    let mut file = File::create(dir.join(name.to_string())).ok()?;
    writeln!(file, "{HEADER}").ok()?;
    Some(file)
}

/// Registra até o remetente ser descartado. Roda fora do laço da chamada para não atrasar a voz.
pub fn start(app: tauri::AppHandle) -> mpsc::Sender<Sample> {
    let (tx, mut rx) = mpsc::channel::<Sample>(1);
    tokio::spawn(async move {
        let mut file = folder(&app).ok().and_then(|dir| create(&dir));
        let mut usage = tokio::task::block_in_place(Usage::new);
        let machine = [
            app.package_info().version.to_string(),
            text(&System::long_os_version().unwrap_or_default()),
            text(
                usage
                    .as_ref()
                    .and_then(|u| u.system.cpus().first())
                    .map_or("", |c| c.brand())
                    .trim(),
            ),
        ];
        let started = Instant::now();
        let (mut up, mut down) = (Previous::default(), Previous::default());
        while let Some(sample) = rx.recv().await {
            let upload = match &sample.upload {
                Some((track, counters)) => sent(track, counters, &mut up).await,
                None => None,
            };
            let player = match &sample.player {
                Some((track, counters)) => received(track, counters, &mut down).await,
                None => None,
            };
            let ping_ms = ping(&sample.voice).await;
            let used = usage
                .as_mut()
                .map(|u| tokio::task::block_in_place(|| u.read()));
            let total = used.map(|u| {
                let mut all = u.engine;
                all.add(u.interface);
                all
            });
            let mut report = Report {
                cpu: total.map(|t| t.cpu),
                ram_mb: total.and_then(|t| t.ram_mb),
                used,
                upload,
                player,
                ping_ms,
                saving: false,
            };
            let mut prefix = vec![
                chrono::Local::now()
                    .format("%Y-%m-%dT%H:%M:%S%.3f%:z")
                    .to_string(),
                format!("{:.1}", started.elapsed().as_secs_f64()),
            ];
            prefix.extend(machine.clone());
            prefix.extend([
                match (&sample.upload, sample.announced) {
                    (Some(_), _) => "ativa",
                    (None, true) => "anunciada",
                    (None, false) => "nenhuma",
                }
                .into(),
                (sample.player.is_some() as u8).to_string(),
            ]);
            if let Some(out) = &mut file
                && writeln!(out, "{}", row(&prefix, &report)).is_err()
            {
                file = None;
            }
            report.saving = file.is_some();
            let _ = app.emit_to("main", "metrics", report);
        }
    });
    tx
}

#[tauri::command]
pub fn open_metrics(app: tauri::AppHandle) -> Result<(), String> {
    let dir = folder(&app)?;
    let program = if cfg!(windows) { "explorer" } else { "open" };
    std::process::Command::new(program)
        .arg(dir)
        .spawn()
        .map(|_| ())
        .map_err(|_| "Não foi possível abrir a pasta de métricas.".into())
}

#[cfg(all(test, feature = "local"))]
pub async fn check_sent(track: &LocalVideoTrack, counters: &Counters) {
    let mut previous = Previous::default();
    sent(track, counters, &mut previous).await.unwrap();
    tokio::time::sleep(Duration::from_millis(500)).await;
    let video = sent(track, counters, &mut previous).await.unwrap();
    println!(
        "Métricas do envio: {} {}x{} fps={:?} ms={:?} kbps={:?}",
        video.codec, video.width, video.height, video.fps, video.codec_ms, video.kbps
    );
    assert_eq!((video.width, video.height), (1920, 1080));
    assert!(!video.codec.is_empty() && video.fps.unwrap() > 0. && video.codec_ms.is_some());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rates() {
        let (mut p, t) = (Previous::default(), Instant::now());
        let mut v = Video::default();
        p.apply("a".into(), t, [10., 0.1, 1000., 10., 0., 0.], &mut v);
        assert!(v.fps.is_none());
        let next = [70., 0.4, 251_000., 70., 120_000., 60_000.];
        p.apply("a".into(), t + INTERVAL, next, &mut v);
        let close = |a: Option<f64>, b: f64| assert!((a.unwrap() - b).abs() < 1e-6);
        close(v.fps, 30.);
        close(v.codec_ms, 5.);
        close(v.kbps, 1000.);
        close(v.grab_ms, 2.);
        close(v.work_ms, 1.);
        // Sem quadros não há tempo por quadro, e uma faixa nova não herda os totais.
        p.apply("a".into(), t + INTERVAL * 2, next, &mut v);
        assert_eq!(v.fps, Some(0.));
        assert!(v.codec_ms.is_none());
        let mut fresh = Video::default();
        p.apply("b".into(), t + INTERVAL * 3, next, &mut fresh);
        assert!(fresh.fps.is_none());
    }
    #[test]
    fn columns() {
        let prefix = vec!["x".to_string(); 7];
        let mut report = Report {
            cpu: Some(1.),
            ram_mb: Some(2.),
            used: None,
            upload: None,
            player: None,
            ping_ms: Some(30.),
            saving: true,
        };
        let count = |s: &str| s.matches(',').count();
        assert_eq!(count(&row(&prefix, &report)), count(HEADER));
        report.upload = Some(Video::default());
        report.player = Some(Video::default());
        assert_eq!(count(&row(&prefix, &report)), count(HEADER));
        assert_eq!(text("a, \"b\""), "\"a, \"\"b\"\"\"");
    }
    #[test]
    fn rotation() {
        let dir = std::env::temp_dir().join(format!("cmb-metricas-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        for i in 0..25 {
            fs::write(dir.join(format!("chamada-2000-01-01-0000{i:02}.csv")), "").unwrap();
        }
        fs::write(dir.join("outro.csv"), "").unwrap();
        assert!(create(&dir).is_some());
        assert_eq!(fs::read_dir(&dir).unwrap().count(), KEEP + 1);
        assert!(!dir.join("chamada-2000-01-01-000000.csv").exists());
        assert!(dir.join("chamada-2000-01-01-000024.csv").exists());
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn own_process() {
        let mut usage = Usage::new().unwrap();
        std::thread::sleep(Duration::from_millis(250));
        let used = usage.read();
        // O Windows pode não informar a memória privada. Nunca deve aparecer como zero.
        assert!(used.engine.ram_mb.is_none_or(|ram| ram > 1.));
        assert!(cfg!(windows) || used.engine.ram_mb.is_some());
        assert!(used.engine.cpu >= 0.);
        assert!((0. ..=100.).contains(&used.system_cpu.unwrap()));
    }
}
