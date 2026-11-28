//! Hook input global. Windows: hook low-level sendiri (WH_KEYBOARD_LL / WH_MOUSE_LL) yang hanya
//! membaca scancode — tidak pernah memanggil ToUnicodeEx di dalam hook, jadi dead key di aplikasi lain
//! tidak terganggu. Platform lain: rdev.

use std::sync::mpsc::Sender;

#[derive(Debug, Clone)]
pub enum Raw {
    /// `code`: kode fisik untuk blok utama (lihat layout::SC_CODES); `special`: label untuk tombol lain.
    Key { code: Option<&'static str>, special: Option<String>, left: bool, shift: bool, down: bool },
    Button { button: u8, down: bool },
    Wheel { dir: f64 },
    Move { x: f64, y: f64 },
}

fn special_left(name: &str) -> bool {
    matches!(name, "Esc" | "⇥" | "Caps" | "⇧L" | "CtrlL" | "AltL" | "⊞" | "F1" | "F2" | "F3" | "F4" | "F5" | "F6")
}

#[cfg(windows)]
mod imp {
    use super::*;
    use crate::layout::{code_for_scancode, LEFT_CODES};
    use std::sync::OnceLock;
    use windows_sys::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::*;

    static TX: OnceLock<Sender<Raw>> = OnceLock::new();
    static SHIFT: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);

    /// Label untuk tombol di luar blok utama, berdasarkan virtual-key code.
    fn special(vk: u32, ext: bool) -> Option<&'static str> {
        Some(match vk {
            0x0D => "↵",
            0x08 => "⌫",
            0x09 => "⇥",
            0xA0 => "⇧L",
            0xA1 => "⇧",
            0xA2 => "CtrlL",
            0xA3 => "Ctrl",
            0xA4 => "AltL",
            0xA5 => "Alt",
            0x5B | 0x5C => "⊞",
            0x1B => "Esc",
            0x14 => "Caps",
            0x2E => "Del",
            0x26 => "↑",
            0x28 => "↓",
            0x25 => "←",
            0x27 => "→",
            0x60..=0x69 if !ext => ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"][(vk - 0x60) as usize],
            0x6A => "*",
            0x6B => "+",
            0x6D => "-",
            0x6F => "/",
            0x70..=0x7B => ["F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12"][(vk - 0x70) as usize],
            _ => return None,
        })
    }

    unsafe extern "system" fn kb_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code == HC_ACTION as i32 {
            let k = &*(lparam as *const KBDLLHOOKSTRUCT);
            let msg = wparam as u32;
            let down = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
            if down || msg == WM_KEYUP || msg == WM_SYSKEYUP {
                let ext = k.flags & LLKHF_EXTENDED != 0;
                if k.vkCode == 0xA0 || k.vkCode == 0xA1 {
                    let bit = if k.vkCode == 0xA0 { 1 } else { 2 };
                    if down {
                        SHIFT.fetch_or(bit, std::sync::atomic::Ordering::Relaxed);
                    } else {
                        SHIFT.fetch_and(!bit, std::sync::atomic::Ordering::Relaxed);
                    }
                }
                let code = if ext { None } else { code_for_scancode(k.scanCode) };
                let special = if code.is_none() { special(k.vkCode, ext) } else { None };
                let left = match (code, special) {
                    (Some(c), _) => LEFT_CODES.contains(&c),
                    (None, Some(s)) => special_left(s),
                    _ => false,
                };
                let shift = SHIFT.load(std::sync::atomic::Ordering::Relaxed) != 0;
                let special = special.map(|s| s.trim_end_matches('L').to_string());
                if let Some(tx) = TX.get() {
                    let _ = tx.send(Raw::Key { code, special, left, shift, down });
                }
            }
        }
        CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
    }

    unsafe extern "system" fn mouse_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code == HC_ACTION as i32 {
            let m = &*(lparam as *const MSLLHOOKSTRUCT);
            let ev = match wparam as u32 {
                WM_MOUSEMOVE => Some(Raw::Move { x: m.pt.x as f64, y: m.pt.y as f64 }),
                WM_LBUTTONDOWN => Some(Raw::Button { button: 1, down: true }),
                WM_LBUTTONUP => Some(Raw::Button { button: 1, down: false }),
                WM_RBUTTONDOWN => Some(Raw::Button { button: 2, down: true }),
                WM_RBUTTONUP => Some(Raw::Button { button: 2, down: false }),
                WM_MBUTTONDOWN => Some(Raw::Button { button: 3, down: true }),
                WM_MBUTTONUP => Some(Raw::Button { button: 3, down: false }),
                WM_MOUSEWHEEL => Some(Raw::Wheel { dir: -((m.mouseData >> 16) as i16).signum() as f64 }),
                _ => None,
            };
            if let (Some(ev), Some(tx)) = (ev, TX.get()) {
                let _ = tx.send(ev);
            }
        }
        CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
    }

    pub fn start(tx: Sender<Raw>) {
        std::thread::spawn(move || unsafe {
            let _ = TX.set(tx);
            let hmod = GetModuleHandleW(std::ptr::null());
            let kb = SetWindowsHookExW(WH_KEYBOARD_LL, Some(kb_proc), hmod, 0);
            let ms = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_proc), hmod, 0);
            if kb.is_null() || ms.is_null() {
                eprintln!("Gagal memasang hook input global");
                return;
            }
            // Hook low-level butuh message loop di thread yang memasangnya.
            let mut msg: MSG = std::mem::zeroed();
            while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        });
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;
    use crate::layout::LEFT_CODES;

    fn code(raw: &str) -> Option<&'static str> {
        let all: &[&'static str] = &[
            "KeyA", "KeyB", "KeyC", "KeyD", "KeyE", "KeyF", "KeyG", "KeyH", "KeyI", "KeyJ", "KeyK", "KeyL", "KeyM",
            "KeyN", "KeyO", "KeyP", "KeyQ", "KeyR", "KeyS", "KeyT", "KeyU", "KeyV", "KeyW", "KeyX", "KeyY", "KeyZ",
        ];
        if let Some(c) = all.iter().find(|c| **c == raw) {
            return Some(c);
        }
        Some(match raw {
            "Num1" => "Digit1", "Num2" => "Digit2", "Num3" => "Digit3", "Num4" => "Digit4", "Num5" => "Digit5",
            "Num6" => "Digit6", "Num7" => "Digit7", "Num8" => "Digit8", "Num9" => "Digit9", "Num0" => "Digit0",
            "SemiColon" => "Semicolon", "Comma" => "Comma", "Dot" => "Period", "Slash" => "Slash", "Space" => "Space",
            "Minus" => "Minus", "Equal" => "Equal", "LeftBracket" => "BracketLeft", "RightBracket" => "BracketRight",
            "BackSlash" => "Backslash", "Quote" => "Quote", "BackQuote" => "Backquote", "IntlBackslash" => "IntlBackslash",
            _ => return None,
        })
    }

    fn special(raw: &str) -> Option<&'static str> {
        Some(match raw {
            "Return" => "↵", "Backspace" => "⌫", "Tab" => "⇥", "ShiftLeft" => "⇧L", "ShiftRight" => "⇧",
            "ControlLeft" => "CtrlL", "ControlRight" => "Ctrl", "Alt" => "AltL", "AltGr" => "Alt",
            "MetaLeft" | "MetaRight" => "⊞", "Escape" => "Esc", "CapsLock" => "Caps", "Delete" => "Del",
            "UpArrow" => "↑", "DownArrow" => "↓", "LeftArrow" => "←", "RightArrow" => "→",
            _ => return None,
        })
    }

    pub fn start(tx: Sender<Raw>) {
        std::thread::spawn(move || {
            let mut shift = false;
            let result = rdev::listen(move |ev| {
                use rdev::{Button, EventType};
                let out = match ev.event_type {
                    EventType::KeyPress(k) | EventType::KeyRelease(k) => {
                        let down = matches!(ev.event_type, EventType::KeyPress(_));
                        let raw = format!("{k:?}");
                        if raw.starts_with("Shift") {
                            shift = down;
                        }
                        let c = code(&raw);
                        let sp = if c.is_none() { special(&raw) } else { None };
                        let left = c.map(|c| LEFT_CODES.contains(&c)).unwrap_or_else(|| sp.map(special_left).unwrap_or(false));
                        Raw::Key { code: c, special: sp.map(|s| s.trim_end_matches('L').to_string()), left, shift, down }
                    }
                    EventType::ButtonPress(b) | EventType::ButtonRelease(b) => Raw::Button {
                        button: match b { Button::Left => 1, Button::Right => 2, Button::Middle => 3, _ => 0 },
                        down: matches!(ev.event_type, EventType::ButtonPress(_)),
                    },
                    EventType::Wheel { delta_y, .. } => Raw::Wheel { dir: (delta_y as f64).signum() },
                    EventType::MouseMove { x, y } => Raw::Move { x, y },
                };
                let _ = tx.send(out);
            });
            if let Err(e) = result {
                eprintln!("Hook input gagal: {e:?}");
            }
        });
    }
}

pub use imp::start;
