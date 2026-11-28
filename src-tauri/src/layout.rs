//! Layout keyboard: label tiap tombol berdasarkan POSISI FISIK (kode ala web: "KeyQ", "Digit1", ...),
//! dibaca dari layout aktif di Windows (QWERTY, AZERTY, QWERTZ, Dvorak, Cyrillic, dst.).

use serde::Serialize;
use std::collections::BTreeMap;

/// (scancode set 1, kode fisik). Urutan = baris keyboard dari atas.
pub const SC_CODES: &[(u32, &str)] = &[
    (0x29, "Backquote"), (0x02, "Digit1"), (0x03, "Digit2"), (0x04, "Digit3"), (0x05, "Digit4"), (0x06, "Digit5"),
    (0x07, "Digit6"), (0x08, "Digit7"), (0x09, "Digit8"), (0x0A, "Digit9"), (0x0B, "Digit0"), (0x0C, "Minus"), (0x0D, "Equal"),
    (0x10, "KeyQ"), (0x11, "KeyW"), (0x12, "KeyE"), (0x13, "KeyR"), (0x14, "KeyT"), (0x15, "KeyY"), (0x16, "KeyU"),
    (0x17, "KeyI"), (0x18, "KeyO"), (0x19, "KeyP"), (0x1A, "BracketLeft"), (0x1B, "BracketRight"), (0x2B, "Backslash"),
    (0x1E, "KeyA"), (0x1F, "KeyS"), (0x20, "KeyD"), (0x21, "KeyF"), (0x22, "KeyG"), (0x23, "KeyH"), (0x24, "KeyJ"),
    (0x25, "KeyK"), (0x26, "KeyL"), (0x27, "Semicolon"), (0x28, "Quote"),
    (0x56, "IntlBackslash"), (0x2C, "KeyZ"), (0x2D, "KeyX"), (0x2E, "KeyC"), (0x2F, "KeyV"), (0x30, "KeyB"),
    (0x31, "KeyN"), (0x32, "KeyM"), (0x33, "Comma"), (0x34, "Period"), (0x35, "Slash"), (0x39, "Space"),
];

/// Kode fisik yang diketik tangan kiri (sisanya tangan kanan).
pub const LEFT_CODES: &[&str] = &[
    "Backquote", "Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "KeyQ", "KeyW", "KeyE", "KeyR", "KeyT",
    "KeyA", "KeyS", "KeyD", "KeyF", "KeyG", "IntlBackslash", "KeyZ", "KeyX", "KeyC", "KeyV", "KeyB", "Space",
];

pub fn code_for_scancode(sc: u32) -> Option<&'static str> {
    SC_CODES.iter().find(|(s, _)| *s == sc).map(|(_, c)| *c)
}

#[derive(Clone, Serialize, Default)]
pub struct Layout {
    /// Nama untuk ditampilkan, mis. "AZERTY · fr-FR".
    pub name: String,
    /// Label tutup tombol (keycap) per kode fisik.
    pub legends: BTreeMap<&'static str, String>,
    /// Karakter saat Shift ditahan, untuk floating key.
    #[serde(skip)]
    pub shifted: BTreeMap<&'static str, String>,
    #[serde(skip)]
    pub id: usize,
}

impl Layout {
    /// Label floating key untuk tombol fisik ini (huruf selalu kapital, Shift dipakai untuk simbol).
    pub fn typed(&self, code: &str, shift: bool) -> Option<String> {
        if code == "Space" {
            return Some("␣".into());
        }
        let legend = self.legends.get(code)?;
        if shift {
            if let Some(s) = self.shifted.get(code).filter(|s| !s.is_empty()) {
                return Some(s.to_uppercase());
            }
        }
        Some(legend.clone()).filter(|s| !s.is_empty())
    }

    #[cfg_attr(windows, allow(dead_code))]
    pub fn qwerty() -> Self {
        let base = "`1234567890-=qwertyuiop[]\\asdfghjkl;'\\zxcvbnm,./ ";
        let shift = "~!@#$%^&*()_+QWERTYUIOP{}|ASDFGHJKL:\"|ZXCVBNM<>? ";
        let mut l = Layout { name: "QWERTY".into(), ..Default::default() };
        for (((_, code), b), s) in SC_CODES.iter().zip(base.chars()).zip(shift.chars()) {
            l.insert(code, b.to_string(), s.to_string());
        }
        l
    }

    fn insert(&mut self, code: &'static str, base: String, shifted: String) {
        let legend = if code == "Space" {
            String::new()
        } else if code.starts_with("Digit") && shifted.chars().all(|c| c.is_ascii_digit()) && !shifted.is_empty() {
            shifted.clone() // AZERTY: baris angka butuh Shift, tampilkan angkanya
        } else {
            base.to_uppercase()
        };
        self.legends.insert(code, legend);
        self.shifted.insert(code, shifted);
    }

    /// Nama keluarga layout dari baris atas huruf.
    fn family(&self) -> String {
        let row: String = ["KeyQ", "KeyW", "KeyE", "KeyR", "KeyT", "KeyY"]
            .iter()
            .map(|c| self.legends.get(c).cloned().unwrap_or_default())
            .collect();
        match row.as_str() {
            "QWERTY" => "QWERTY".into(),
            "AZERTY" => "AZERTY".into(),
            "QWERTZ" => "QWERTZ".into(),
            "QWFPGJ" => "Colemak".into(),
            r if r.contains("PYF") || r.ends_with("PY") => "Dvorak".into(),
            r if r.is_empty() => "Keyboard".into(),
            r => r.into(),
        }
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use windows_sys::Win32::Globalization::LCIDToLocaleName;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetKeyboardLayout, MapVirtualKeyExW, ToUnicodeEx, MAPVK_VSC_TO_VK_EX, VK_SHIFT};
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

    /// Layout milik jendela yang sedang aktif (layout bisa berbeda per jendela di Windows).
    pub fn current_id() -> usize {
        unsafe {
            let fg = GetForegroundWindow();
            let tid = GetWindowThreadProcessId(fg, std::ptr::null_mut());
            GetKeyboardLayout(tid) as usize
        }
    }

    fn char_for(vk: u32, sc: u32, shift: bool, hkl: usize) -> String {
        let mut state = [0u8; 256];
        if shift {
            state[VK_SHIFT as usize] = 0x80;
        }
        let mut buf = [0u16; 8];
        // wFlags bit 2 (0x4): JANGAN ubah status keyboard -> dead key (´ ^ ¨) di aplikasi lain tetap aman.
        let n = unsafe { ToUnicodeEx(vk, sc, state.as_ptr(), buf.as_mut_ptr(), buf.len() as i32, 0x4, hkl as _) };
        let len = if n < 0 { 1 } else { n as usize }; // n < 0: dead key, karakternya ada di buf[0]
        String::from_utf16_lossy(&buf[..len.min(buf.len())]).chars().filter(|c| !c.is_control()).collect()
    }

    fn locale_name(hkl: usize) -> String {
        let lcid = (hkl & 0xFFFF) as u32;
        let mut buf = [0u16; 85];
        let n = unsafe { LCIDToLocaleName(lcid, buf.as_mut_ptr(), buf.len() as i32, 0) };
        if n > 1 {
            String::from_utf16_lossy(&buf[..(n as usize - 1)])
        } else {
            format!("{lcid:04x}")
        }
    }

    pub fn read(hkl: usize) -> Layout {
        let mut l = Layout { id: hkl, ..Default::default() };
        for (sc, code) in SC_CODES {
            let vk = unsafe { MapVirtualKeyExW(*sc, MAPVK_VSC_TO_VK_EX, hkl as _) };
            if vk == 0 {
                continue;
            }
            l.insert(code, char_for(vk, *sc, false, hkl), char_for(vk, *sc, true, hkl));
        }
        l.name = format!("{} · {}", l.family(), locale_name(hkl));
        l
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;
    pub fn current_id() -> usize {
        0
    }
    pub fn read(_hkl: usize) -> Layout {
        Layout::qwerty()
    }
}

pub use imp::{current_id, read};

#[cfg(test)]
mod tests {
    #[test]
    fn reads_active_layout() {
        let l = super::read(super::current_id());
        println!("{} -> {:?}", l.name, l.legends);
        assert!(l.legends.len() > 40);
        assert_eq!(l.typed("Space", false).as_deref(), Some("␣"));
    }
}
