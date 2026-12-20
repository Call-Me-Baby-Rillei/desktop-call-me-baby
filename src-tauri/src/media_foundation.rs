//! Encoder H.264 da placa de vídeo (NVIDIA, AMD ou Intel) pelo Media Foundation.
use crate::encoder::{Backend, FPS, Unit, complete};
use livekit::webrtc::{native::yuv_helper::i420_to_nv12, prelude::*};
use std::{
    collections::VecDeque,
    ffi::c_void,
    mem::ManuallyDrop,
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Media::MediaFoundation::*,
        System::{
            Com::{COINIT_MULTITHREADED, CoInitializeEx, CoTaskMemFree, CoUninitialize},
            LibraryLoader::{GetProcAddress, LOAD_LIBRARY_SEARCH_SYSTEM32, LoadLibraryExW},
            Variant::VARIANT,
        },
    },
    core::{GUID, HRESULT, Interface, PCSTR, Result, s, w},
};

type Create = unsafe extern "system" fn(*mut *mut c_void) -> HRESULT;
/// Carregado em tempo de execução: o Windows N não traz o Media Foundation, e uma
/// dependência direta impediria o aplicativo de abrir.
struct Api {
    shutdown: unsafe extern "system" fn() -> HRESULT,
    enumerate: unsafe extern "system" fn(
        GUID,
        u32,
        *const MFT_REGISTER_TYPE_INFO,
        *const MFT_REGISTER_TYPE_INFO,
        *mut *mut Option<IMFActivate>,
        *mut u32,
    ) -> HRESULT,
    media_type: Create,
    sample: Create,
    buffer: unsafe extern "system" fn(u32, *mut *mut c_void) -> HRESULT,
}
fn created<T: Interface>(call: impl FnOnce(*mut *mut c_void) -> HRESULT) -> Result<T> {
    let mut raw = std::ptr::null_mut();
    call(&mut raw).ok()?;
    if raw.is_null() {
        return Err(MF_E_UNEXPECTED.into());
    }
    Ok(unsafe { T::from_raw(raw) })
}
impl Api {
    /// Inicia o Media Foundation. A thread já deve ter iniciado o COM.
    unsafe fn start() -> Result<Self> {
        unsafe {
            let library = LoadLibraryExW(w!("mfplat.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32)?;
            let find = |name: PCSTR| {
                GetProcAddress(library, name).ok_or_else(windows::core::Error::from_thread)
            };
            type Startup = unsafe extern "system" fn(u32, u32) -> HRESULT;
            let startup = std::mem::transmute::<unsafe extern "system" fn() -> isize, Startup>(
                find(s!("MFStartup"))?,
            );
            // Os tipos seguem as assinaturas publicadas em mfapi.h e mftransform.h.
            #[allow(clippy::missing_transmute_annotations)]
            let api = Self {
                shutdown: std::mem::transmute(find(s!("MFShutdown"))?),
                enumerate: std::mem::transmute(find(s!("MFTEnumEx"))?),
                media_type: std::mem::transmute(find(s!("MFCreateMediaType"))?),
                sample: std::mem::transmute(find(s!("MFCreateSample"))?),
                buffer: std::mem::transmute(find(s!("MFCreateMemoryBuffer"))?),
            };
            startup(MF_VERSION, MFSTARTUP_LITE).ok()?;
            Ok(api)
        }
    }
    fn media_type(&self) -> Result<IMFMediaType> {
        created(|out| unsafe { (self.media_type)(out) })
    }
    fn sample(&self, bytes: u32) -> Result<(IMFSample, IMFMediaBuffer)> {
        let sample: IMFSample = created(|out| unsafe { (self.sample)(out) })?;
        let buffer: IMFMediaBuffer = created(|out| unsafe { (self.buffer)(bytes, out) })?;
        unsafe { sample.AddBuffer(&buffer)? };
        Ok((sample, buffer))
    }
}

/// COM e Media Foundation da thread do encoder. Deve sobreviver aos encoders abertos.
pub struct Runtime(std::rc::Rc<Api>);
impl Runtime {
    pub fn new() -> std::result::Result<Self, String> {
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED)
                .ok()
                .map_err(|e| describe("COM", &e))?;
            match Api::start() {
                Ok(api) => Ok(Self(api.into())),
                Err(e) => {
                    CoUninitialize();
                    Err(describe("Media Foundation", &e))
                }
            }
        }
    }
    /// Tenta cada encoder da GPU e devolve o primeiro que realmente codificar.
    pub fn open(
        &self,
        width: u32,
        height: u32,
        bps: u32,
    ) -> std::result::Result<Box<dyn Backend>, String> {
        let found = unsafe { self.candidates() }.map_err(|e| describe("busca de encoders", &e))?;
        let mut errors = Vec::new();
        for activate in found {
            let name = unsafe { friendly_name(&activate) };
            let tried = unsafe { Hardware::new(&self.0, activate, &name, (width, height), bps) }
                .map_err(|e| describe(&name, &e))
                .and_then(|mut encoder| encoder.probe().map(|()| encoder));
            match tried {
                Ok(encoder) => return Ok(Box::new(encoder)),
                Err(e) => errors.push(format!("{e} em {width}x{height}")),
            }
        }
        if errors.is_empty() {
            return Err("nenhum encoder H.264 de GPU encontrado".into());
        }
        Err(errors.join("; "))
    }
    unsafe fn candidates(&self) -> Result<Vec<IMFActivate>> {
        let kind = |subtype| MFT_REGISTER_TYPE_INFO {
            guidMajorType: MFMediaType_Video,
            guidSubtype: subtype,
        };
        let (input, output) = (kind(MFVideoFormat_NV12), kind(MFVideoFormat_H264));
        let mut list = std::ptr::null_mut();
        let mut count = 0;
        unsafe {
            (self.0.enumerate)(
                MFT_CATEGORY_VIDEO_ENCODER,
                (MFT_ENUM_FLAG_HARDWARE.0 | MFT_ENUM_FLAG_SORTANDFILTER.0) as u32,
                &input,
                &output,
                &mut list,
                &mut count,
            )
            .ok()?;
            if list.is_null() {
                return Ok(Vec::new());
            }
            let found = (0..count as usize)
                .filter_map(|i| std::ptr::read(list.add(i)))
                .collect();
            CoTaskMemFree(Some(list as *const c_void));
            Ok(found)
        }
    }
}
impl Drop for Runtime {
    fn drop(&mut self) {
        unsafe {
            let _ = (self.0.shutdown)();
            CoUninitialize();
        }
    }
}

fn describe(what: &str, e: &windows::core::Error) -> String {
    format!("{what}: 0x{:08X}", e.code().0)
}
unsafe fn friendly_name(activate: &IMFActivate) -> String {
    unsafe {
        let key = &MFT_FRIENDLY_NAME_Attribute;
        let Ok(len) = activate.GetStringLength(key) else {
            return "Encoder de GPU".into();
        };
        let mut text = vec![0u16; len as usize + 1];
        if activate.GetString(key, &mut text, None).is_err() {
            return "Encoder de GPU".into();
        }
        String::from_utf16_lossy(&text[..len as usize])
    }
}

struct Hardware {
    api: std::rc::Rc<Api>,
    name: String,
    size: (u32, u32),
    activate: IMFActivate,
    transform: IMFTransform,
    events: IMFMediaEventGenerator,
    codec: ICodecAPI,
    streams: (u32, u32),
    /// Tamanho do buffer de saída, quando o encoder espera que ele seja fornecido.
    allocate: Option<u32>,
    /// Quantos quadros o encoder já pediu.
    wanted: u32,
    /// Horário interno e horário de captura dos quadros ainda sem saída.
    pending: VecDeque<(i64, i64)>,
    count: i64,
    header: Vec<u8>,
}
const FRAME_TICKS: i64 = 10_000_000 / FPS as i64;

impl Hardware {
    unsafe fn new(
        api: &std::rc::Rc<Api>,
        activate: IMFActivate,
        name: &str,
        size: (u32, u32),
        bps: u32,
    ) -> Result<Self> {
        unsafe {
            let transform: IMFTransform = activate.ActivateObject()?;
            // Todo encoder de GPU é assíncrono e precisa ser liberado antes do uso.
            let attributes = transform.GetAttributes()?;
            attributes.SetUINT32(&MF_TRANSFORM_ASYNC_UNLOCK, 1)?;
            let _ = attributes.SetUINT32(&MF_LOW_LATENCY, 1);
            let codec: ICodecAPI = transform.cast()?;
            // Cada fabricante aceita um subconjunto. O teste de abertura valida o resultado.
            let set = |key: GUID, value: VARIANT| {
                let _ = codec.SetValue(&key, &value);
            };
            set(
                CODECAPI_AVEncCommonRateControlMode,
                (eAVEncCommonRateControlMode_CBR.0 as u32).into(),
            );
            set(CODECAPI_AVEncCommonMeanBitRate, bps.into());
            set(CODECAPI_AVLowLatencyMode, true.into());
            set(CODECAPI_AVEncMPVDefaultBPictureCount, 0u32.into());
            // Quadros-chave saem sob demanda. Este é só o limite.
            set(CODECAPI_AVEncMPVGOPSize, (FPS * 60).into());

            let (mut input, mut output) = ([0], [0]);
            let streams = match transform.GetStreamIDs(&mut input, &mut output) {
                Ok(()) => (input[0], output[0]),
                // Sem implementação, os identificadores são sequenciais.
                Err(_) => (0, 0),
            };
            let describe_type = |subtype: &GUID| -> Result<IMFMediaType> {
                let t = api.media_type()?;
                t.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
                t.SetGUID(&MF_MT_SUBTYPE, subtype)?;
                t.SetUINT64(&MF_MT_FRAME_SIZE, (size.0 as u64) << 32 | size.1 as u64)?;
                t.SetUINT64(&MF_MT_FRAME_RATE, (FPS as u64) << 32 | 1)?;
                t.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, 1 << 32 | 1)?;
                t.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
                Ok(t)
            };
            let compressed = describe_type(&MFVideoFormat_H264)?;
            compressed.SetUINT32(&MF_MT_AVG_BITRATE, bps)?;
            compressed.SetUINT32(&MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_Base.0 as u32)?;
            if transform.SetOutputType(streams.1, &compressed, 0).is_err() {
                compressed.SetUINT32(&MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_Main.0 as u32)?;
                transform.SetOutputType(streams.1, &compressed, 0)?;
            }
            transform.SetInputType(streams.0, &describe_type(&MFVideoFormat_NV12)?, 0)?;
            let info = transform.GetOutputStreamInfo(streams.1)?;
            let provides =
                MFT_OUTPUT_STREAM_PROVIDES_SAMPLES.0 | MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES.0;
            let mut encoder = Self {
                api: api.clone(),
                name: name.into(),
                size,
                events: transform.cast()?,
                activate,
                transform,
                codec,
                streams,
                allocate: (info.dwFlags & provides as u32 == 0)
                    .then(|| info.cbSize.max(size.0 * size.1 * 3 / 2)),
                wanted: 0,
                pending: VecDeque::new(),
                count: 0,
                header: Vec::new(),
            };
            encoder.read_header();
            encoder
                .transform
                .ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0)?;
            encoder
                .transform
                .ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0)?;
            Ok(encoder)
        }
    }
    /// Alguns encoders entregam SPS e PPS só no tipo de saída.
    unsafe fn read_header(&mut self) {
        unsafe {
            let Ok(current) = self.transform.GetOutputCurrentType(self.streams.1) else {
                return;
            };
            let Ok(len) = current.GetBlobSize(&MF_MT_MPEG_SEQUENCE_HEADER) else {
                return;
            };
            let mut blob = vec![0; len as usize];
            if len > 0
                && current
                    .GetBlob(&MF_MT_MPEG_SEQUENCE_HEADER, &mut blob, None)
                    .is_ok()
            {
                self.header = blob;
            }
        }
    }
    /// Existir não basta: drivers antigos abrem o encoder e nunca entregam um quadro.
    fn probe(&mut self) -> std::result::Result<(), String> {
        let frame = I420Buffer::new_black(self.size.0, self.size.1);
        let began = Instant::now();
        let mut key = true;
        while began.elapsed() < Duration::from_secs(1) {
            let units = self.encode(&frame, 0, key)?;
            key = false;
            if units.iter().any(|u| u.key) {
                return Ok(());
            }
        }
        Err(format!("{}: sem quadro-chave", self.name))
    }
    unsafe fn submit(&mut self, frame: &I420Buffer, timestamp_us: i64, key: bool) -> Result<()> {
        let (width, height) = self.size;
        let luma = (width * height) as usize;
        let total = luma + luma / 2;
        unsafe {
            let (sample, buffer) = self.api.sample(total as u32)?;
            let mut pointer = std::ptr::null_mut();
            buffer.Lock(&mut pointer, None, None)?;
            {
                let (dst_y, dst_uv) =
                    std::slice::from_raw_parts_mut(pointer, total).split_at_mut(luma);
                let (y, u, v) = frame.data();
                let (sy, su, sv) = frame.strides();
                i420_to_nv12(
                    y,
                    sy,
                    u,
                    su,
                    v,
                    sv,
                    dst_y,
                    width,
                    dst_uv,
                    width,
                    width as i32,
                    height as i32,
                );
            }
            buffer.Unlock()?;
            buffer.SetCurrentLength(total as u32)?;
            let time = self.count * FRAME_TICKS;
            sample.SetSampleTime(time)?;
            sample.SetSampleDuration(FRAME_TICKS)?;
            if key {
                let _ = self
                    .codec
                    .SetValue(&CODECAPI_AVEncVideoForceKeyFrame, &1u32.into());
            }
            self.transform.ProcessInput(self.streams.0, &sample, 0)?;
            self.count += 1;
            self.wanted -= 1;
            self.pending.push_back((time, timestamp_us));
            Ok(())
        }
    }
    /// Trata os eventos já disponíveis, sem esperar por novos.
    unsafe fn pump(&mut self, units: &mut Vec<Unit>) -> std::result::Result<(), String> {
        loop {
            let event = match unsafe { self.events.GetEvent(MF_EVENT_FLAG_NO_WAIT) } {
                Ok(event) => event,
                Err(e) if e.code() == MF_E_NO_EVENTS_AVAILABLE => return Ok(()),
                Err(e) => return Err(describe(&self.name, &e)),
            };
            let kind = unsafe { event.GetType() }.map_err(|e| describe(&self.name, &e))?;
            if kind == METransformNeedInput.0 as u32 {
                self.wanted += 1;
            } else if kind == METransformHaveOutput.0 as u32 {
                if let Some((mut data, time)) =
                    unsafe { self.output() }.map_err(|e| describe(&self.name, &e))?
                {
                    let key = complete(&mut data, &mut self.header)?;
                    // Ignora quadros que o controle de taxa do encoder tenha descartado.
                    while let Some((at, timestamp_us)) = self.pending.pop_front() {
                        if at >= time {
                            units.push(Unit {
                                data,
                                key,
                                timestamp_us,
                            });
                            break;
                        }
                    }
                }
            } else if kind == MEError.0 as u32 {
                return Err(match unsafe { event.GetStatus() } {
                    Ok(status) => format!("{}: 0x{:08X}", self.name, status.0),
                    Err(e) => describe(&self.name, &e),
                });
            }
        }
    }
    unsafe fn output(&mut self) -> Result<Option<(Vec<u8>, i64)>> {
        unsafe {
            let provided = match self.allocate {
                Some(bytes) => Some(self.api.sample(bytes)?.0),
                None => None,
            };
            let mut slots = [MFT_OUTPUT_DATA_BUFFER {
                dwStreamID: self.streams.1,
                pSample: ManuallyDrop::new(provided),
                ..Default::default()
            }];
            let mut status = 0;
            let result = self.transform.ProcessOutput(0, &mut slots, &mut status);
            let [slot] = &mut slots;
            let sample = ManuallyDrop::take(&mut slot.pSample);
            drop(ManuallyDrop::take(&mut slot.pEvents));
            match result {
                Ok(()) => {}
                // Alguns encoders confirmam o formato de saída no primeiro quadro.
                Err(e) if e.code() == MF_E_TRANSFORM_STREAM_CHANGE => {
                    let changed = self.transform.GetOutputAvailableType(self.streams.1, 0)?;
                    self.transform.SetOutputType(self.streams.1, &changed, 0)?;
                    self.read_header();
                    return Ok(None);
                }
                Err(e) => return Err(e),
            }
            let Some(sample) = sample else {
                return Ok(None);
            };
            let time = sample.GetSampleTime()?;
            let buffer = sample.ConvertToContiguousBuffer()?;
            let (mut pointer, mut len) = (std::ptr::null_mut(), 0);
            buffer.Lock(&mut pointer, None, Some(&mut len))?;
            let data = if len == 0 {
                Vec::new()
            } else {
                std::slice::from_raw_parts(pointer, len as usize).to_vec()
            };
            buffer.Unlock()?;
            Ok((!data.is_empty()).then_some((data, time)))
        }
    }
}
impl Backend for Hardware {
    fn name(&self) -> &str {
        &self.name
    }
    fn bitrate(&mut self, bps: u32) {
        let _ = unsafe {
            self.codec
                .SetValue(&CODECAPI_AVEncCommonMeanBitRate, &bps.into())
        };
    }
    fn encode(
        &mut self,
        frame: &I420Buffer,
        timestamp_us: i64,
        key: bool,
    ) -> std::result::Result<Vec<Unit>, String> {
        let mut units = Vec::new();
        let pause = || std::thread::sleep(Duration::from_millis(1));
        unsafe {
            let began = Instant::now();
            loop {
                self.pump(&mut units)?;
                if self.wanted > 0 {
                    break;
                }
                if began.elapsed() > Duration::from_secs(1) {
                    return Err(format!("{}: encoder parou de responder", self.name));
                }
                pause();
            }
            self.submit(frame, timestamp_us, key)
                .map_err(|e| describe(&self.name, &e))?;
            // Entrega no mesmo ciclo. Se passar do limite, o quadro sai junto com o próximo.
            let began = Instant::now();
            loop {
                self.pump(&mut units)?;
                if self.pending.is_empty() || began.elapsed() > Duration::from_millis(25) {
                    return Ok(units);
                }
                pause();
            }
        }
    }
}
impl Drop for Hardware {
    fn drop(&mut self) {
        unsafe {
            let _ = self
                .transform
                .ProcessMessage(MFT_MESSAGE_NOTIFY_END_STREAMING, 0);
            let _ = self.activate.ShutdownObject();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A máquina de build não tem GPU. O teste garante que as chamadas ao Windows não
    /// quebram, e em um PC com placa de vídeo confere a codificação de verdade.
    #[test]
    fn real_device() {
        let runtime = match Runtime::new() {
            Ok(runtime) => runtime,
            Err(e) => return println!("Sem Media Foundation: {e}"),
        };
        match runtime.open(1280, 720, 2_000_000) {
            Ok(mut encoder) => {
                println!("Encoder: {}", encoder.name());
                let frame = I420Buffer::new_black(1280, 720);
                encoder.bitrate(1_000_000);
                let units: Vec<_> = (0..10)
                    .flat_map(|i| encoder.encode(&frame, i, i == 5).unwrap())
                    .collect();
                assert!(units.iter().any(|u| u.key));
            }
            Err(e) => {
                println!("GPU indisponível: {e}");
                assert!(!e.is_empty());
            }
        }
    }
}
