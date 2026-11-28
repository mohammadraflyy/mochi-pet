//! Tebak vokal (A/I/U/E/O) dari potongan suara mikrofon, untuk lip-sync ala VTuber.
//! Cara: turunkan sample rate ke ~11–12 kHz, LPC (Levinson-Durbin) -> selubung spektrum ->
//! dua puncak pertama = formant F1 & F2 -> vokal terdekat. Semua dihitung lokal di memori;
//! audio tidak disimpan atau dikirim ke mana pun.

/// Hasil analisis satu potongan suara.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Viseme {
    Silent,
    A,
    I,
    U,
    E,
    O,
    /// Desis (s, sy, f, h): banyak energi frekuensi tinggi, tanpa vokal jelas.
    Hiss,
    /// Bersuara tapi formant tidak jelas (mis. konsonan m/n/l, vokal di antara).
    Voiced,
}

impl Viseme {
    pub fn code(self) -> &'static str {
        match self {
            Viseme::Silent => "-",
            Viseme::A => "a",
            Viseme::I => "i",
            Viseme::U => "u",
            Viseme::E => "e",
            Viseme::O => "o",
            Viseme::Hiss => "s",
            Viseme::Voiced => "n",
        }
    }
}

const ORDER: usize = 12;

/// Prototipe formant (Hz) rata-rata suara dewasa pria/wanita; vokal bahasa Indonesia ≈ vokal Jepang.
/// F1 sudah dikalibrasi +~40 Hz: puncak LPC cenderung sedikit di atas formant asli (tarikan harmonik f0).
const PROTOS: [(Viseme, f32, f32); 5] = [
    (Viseme::A, 800.0, 1280.0),
    (Viseme::I, 350.0, 2320.0),
    (Viseme::U, 400.0, 1030.0),
    (Viseme::E, 530.0, 1900.0),
    (Viseme::O, 570.0, 900.0),
];

/// Analisis satu jendela sampel mono (sudah diturunkan ke `sr` ~11–12 kHz). `rms` = volume jendela.
pub fn classify(x: &[f32], sr: f32, rms: f32, noise: f32) -> Viseme {
    if x.len() < 64 || rms < (noise * 2.0).max(0.004) {
        return Viseme::Silent;
    }
    // Zero-crossing rate: desis = sangat sering melintasi nol
    let zc = x.windows(2).filter(|w| (w[0] >= 0.0) != (w[1] >= 0.0)).count() as f32 / x.len() as f32;
    if zc * sr > 2600.0 {
        return Viseme::Hiss;
    }
    // Pre-emphasis + jendela Hamming
    let n = x.len();
    let mut y = vec![0f32; n];
    for i in 0..n {
        let pe = x[i] - if i > 0 { 0.94 * x[i - 1] } else { 0.0 };
        let w = 0.54 - 0.46 * (2.0 * std::f32::consts::PI * i as f32 / (n - 1) as f32).cos();
        y[i] = pe * w;
    }
    let Some(a) = lpc(&y, ORDER) else { return Viseme::Voiced };
    let Some((f1, f2)) = formants(&a, sr) else { return Viseme::Voiced };
    // Vokal terdekat di ruang log-frekuensi (F2 dibobot sedikit lebih kecil, rentangnya lebih lebar)
    let (mut best, mut bd) = (Viseme::Voiced, f32::MAX);
    for &(v, p1, p2) in &PROTOS {
        let d1 = (f1 / p1).ln();
        let d2 = (f2 / p2).ln() * 0.8;
        let d = d1 * d1 + d2 * d2;
        if d < bd {
            bd = d;
            best = v;
        }
    }
    if bd > 0.16 { Viseme::Voiced } else { best } // terlalu jauh dari semua vokal
}

/// Koefisien LPC a[0..=p] (a[0] = 1) via autokorelasi + Levinson-Durbin.
fn lpc(y: &[f32], p: usize) -> Option<Vec<f32>> {
    let mut r = vec![0f64; p + 1];
    for (k, rk) in r.iter_mut().enumerate() {
        *rk = y[..y.len() - k].iter().zip(&y[k..]).map(|(a, b)| (*a as f64) * (*b as f64)).sum();
    }
    if r[0] <= 1e-12 {
        return None;
    }
    r[0] *= 1.0 + 1e-6; // sedikit "white noise correction" supaya stabil
    let mut a = vec![0f64; p + 1];
    a[0] = 1.0;
    let mut e = r[0];
    for i in 1..=p {
        let mut acc = r[i];
        for j in 1..i {
            acc += a[j] * r[i - j];
        }
        let k = -acc / e;
        let prev = a.clone();
        for j in 1..i {
            a[j] = prev[j] + k * prev[i - j];
        }
        a[i] = k;
        e *= 1.0 - k * k;
        if e <= 0.0 {
            return None;
        }
    }
    Some(a.into_iter().map(|v| v as f32).collect())
}

/// Dua puncak pertama selubung LPC 1/|A(e^jw)| di 200–3500 Hz.
fn formants(a: &[f32], sr: f32) -> Option<(f32, f32)> {
    const STEP: f32 = 20.0;
    let env = |f: f32| {
        let w = 2.0 * std::f32::consts::PI * f / sr;
        let (mut re, mut im) = (0f32, 0f32);
        for (k, ak) in a.iter().enumerate() {
            re += ak * (w * k as f32).cos();
            im -= ak * (w * k as f32).sin();
        }
        1.0 / (re * re + im * im).max(1e-12)
    };
    let fs: Vec<f32> = (0..).map(|i| 180.0 + i as f32 * STEP).take_while(|f| *f < 3600.0).collect();
    let h: Vec<f32> = fs.iter().map(|&f| env(f)).collect();
    let mut peaks = Vec::new();
    for i in 1..h.len() - 1 {
        if h[i] > h[i - 1] && h[i] >= h[i + 1] {
            peaks.push(fs[i]);
        }
    }
    let f1 = *peaks.iter().find(|&&f| (220.0..=1100.0).contains(&f))?;
    let f2 = *peaks.iter().find(|&&f| f > f1 + 250.0 && (650.0..=3200.0).contains(&f))?;
    Some((f1, f2))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Sintesis vokal sederhana: deretan pulsa glotal melewati resonator formant (F1, F2, F3).
    fn synth(f0: f32, fmts: &[(f32, f32)], sr: f32, n: usize) -> Vec<f32> {
        let mut x: Vec<f32> = (0..n).map(|i| if (i as f32 % (sr / f0)) < 1.0 { 1.0 } else { 0.0 }).collect();
        for &(f, bw) in fmts {
            let r = (-std::f32::consts::PI * bw / sr).exp();
            let c = 2.0 * r * (2.0 * std::f32::consts::PI * f / sr).cos();
            let (mut y1, mut y2) = (0f32, 0f32);
            for v in x.iter_mut() {
                let y = *v + c * y1 - r * r * y2;
                y2 = y1;
                y1 = y;
                *v = y;
            }
        }
        let m = x.iter().fold(0f32, |m, v| m.max(v.abs()));
        x.iter().map(|v| v / m * 0.3).collect()
    }

    #[test]
    fn recognizes_vowels() {
        let sr = 12000.0;
        let cases = [
            (Viseme::A, 750.0, 1250.0),
            (Viseme::I, 300.0, 2300.0),
            (Viseme::U, 350.0, 1050.0),
            (Viseme::E, 480.0, 1900.0),
            (Viseme::O, 500.0, 880.0),
        ];
        for f0 in [110.0, 210.0] {
            for (want, f1, f2) in cases {
                let x = synth(f0, &[(f1, 80.0), (f2, 100.0), (2900.0, 150.0)], sr, 4000);
                let w = &x[2000..2400];
                let got = classify(w, sr, 0.1, 0.0);
                assert_eq!(got, want, "f0={f0} F1={f1} F2={f2}");
            }
        }
    }

    #[test]
    fn silence_and_hiss() {
        let sr = 12000.0;
        assert_eq!(classify(&vec![0.0; 400], sr, 0.0, 0.0), Viseme::Silent);
        let mut s = 1u32;
        let noise: Vec<f32> = (0..400)
            .map(|_| {
                s ^= s << 13;
                s ^= s >> 17;
                s ^= s << 5;
                (s as f32 / u32::MAX as f32 - 0.5) * 0.2
            })
            .collect();
        assert_eq!(classify(&noise, sr, 0.05, 0.0), Viseme::Hiss);
    }
}

