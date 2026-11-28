//! Mikrofon -> tingkat volume suara (RMS) + tebakan vokal untuk animasi "ikut bicara" (lip-sync).
//! Hanya angka volume & kode vokal yang dihitung; audio tidak pernah direkam, disimpan, atau dikirim ke mana pun.

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc, Arc,
};
use crate::vowel::{self, Viseme};
use std::time::Duration;

/// Selama nilai ini hidup, mikrofon didengarkan. Di-drop = mikrofon dilepas.
pub struct Voice {
    stop: Arc<AtomicBool>,
}

impl Drop for Voice {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

/// Mulai mendengarkan mikrofon bawaan. `level` dipanggil ~30x per detik dengan RMS 0..1 dan vokal terdeteksi.
pub fn start(level: impl FnMut(f32, Viseme) + Send + 'static) -> Result<Voice, String> {
    let stop = Arc::new(AtomicBool::new(false));
    let stop2 = stop.clone();
    let (tx, rx) = mpsc::channel::<Result<(), String>>();
    // cpal::Stream tidak Send: stream dibuat & dipegang di thread sendiri sampai diminta berhenti.
    std::thread::spawn(move || {
        let stream = (|| {
            let dev = cpal::default_host().default_input_device().ok_or("mikrofon tidak ditemukan")?;
            let cfg = dev.default_input_config().map_err(|e| e.to_string())?;
            let fmt = cfg.sample_format();
            let cfg: cpal::StreamConfig = cfg.into();
            let stream = match fmt {
                cpal::SampleFormat::F32 => build::<f32>(&dev, &cfg, |x| x, level)?,
                cpal::SampleFormat::I16 => build::<i16>(&dev, &cfg, |x| x as f32 / 32768.0, level)?,
                cpal::SampleFormat::U16 => build::<u16>(&dev, &cfg, |x| (x as f32 - 32768.0) / 32768.0, level)?,
                cpal::SampleFormat::I32 => build::<i32>(&dev, &cfg, |x| x as f32 / 2147483648.0, level)?,
                f => return Err(format!("format audio tidak didukung: {f:?}")),
            };
            stream.play().map_err(|e| e.to_string())?;
            Ok::<_, String>(stream)
        })();
        match stream {
            Ok(stream) => {
                let _ = tx.send(Ok(()));
                while !stop2.load(Ordering::Relaxed) {
                    std::thread::sleep(Duration::from_millis(100));
                }
                drop(stream);
            }
            Err(e) => {
                let _ = tx.send(Err(e));
            }
        }
    });
    rx.recv_timeout(Duration::from_secs(5)).map_err(|_| "mikrofon tidak merespons".to_string())??;
    Ok(Voice { stop })
}

fn build<T: cpal::SizedSample + 'static>(
    dev: &cpal::Device,
    cfg: &cpal::StreamConfig,
    conv: fn(T) -> f32,
    mut level: impl FnMut(f32, Viseme) + Send + 'static,
) -> Result<cpal::Stream, String> {
    let ch = (cfg.channels as usize).max(1);
    let sr = cfg.sample_rate.0 as f32;
    let chunk = (cfg.sample_rate.0 as usize / 30).max(1);
    // Turunkan ke ~11–12 kHz (rata-rata `dec` sampel = filter lolos-rendah sederhana); formant vokal < 3,5 kHz.
    let dec = ((sr / 11025.0).round() as usize).max(1);
    let dsr = sr / dec as f32;
    let win = (dsr * 0.032) as usize; // jendela analisis ~32 ms
    let mut ring: Vec<f32> = Vec::with_capacity(win * 2);
    let (mut acc, mut n) = (0f32, 0usize);
    let (mut dacc, mut dn) = (0f32, 0usize);
    let mut noise = 0.01f32;
    let mut hist = [Viseme::Silent; 3]; // 3 hasil terakhir, ambil mayoritas supaya mulut tidak berkedip
    let mut buf = vec![0f32; win];
    dev.build_input_stream(
        cfg,
        move |data: &[T], _: &cpal::InputCallbackInfo| {
            for frame in data.chunks(ch) {
                let v = conv(frame[0]);
                acc += v * v;
                n += 1;
                dacc += v;
                dn += 1;
                if dn >= dec {
                    ring.push(dacc / dn as f32);
                    if ring.len() > win * 2 {
                        ring.drain(..ring.len() - win);
                    }
                    dacc = 0.0;
                    dn = 0;
                }
                if n >= chunk {
                    let rms = (acc / n as f32).sqrt();
                    noise = (noise + (rms - noise) * if rms < noise { 0.25 } else { 0.0005 }).min(0.02);
                    let vis = if ring.len() >= win {
                        buf.copy_from_slice(&ring[ring.len() - win..]);
                        vowel::classify(&buf, dsr, rms, noise)
                    } else {
                        Viseme::Silent
                    };
                    hist.rotate_left(1);
                    hist[2] = vis;
                    let pick = if hist[0] == hist[1] && hist[1] != vis && vis != Viseme::Silent { hist[0] } else { vis };
                    level(rms, pick);
                    acc = 0.0;
                    n = 0;
                }
            }
        },
        |e| eprintln!("[voice] {e}"),
        None,
    )
    .map_err(|e| e.to_string())
}
