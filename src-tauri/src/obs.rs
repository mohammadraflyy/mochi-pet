//! Mode OBS: server HTTP kecil di 127.0.0.1 supaya Mochi bisa dipasang sebagai "Browser Source" di OBS
//! (latar transparan, tanpa green screen).
//!   GET /...                -> file UI yang sama dengan jendela Mochi (dari aset bawaan aplikasi)
//!   GET /obs/events?t=TOKEN -> Server-Sent Events: settings, layout, input, voice (sama seperti ke jendela utama)
//!   GET /obs/react?t=TOKEN&kind=donate|follow|sub|chat&name=..&amount=..&msg=.. -> reaksi Mochi (webhook stream)
//! Event keyboard ikut dikirim, jadi aliran event hanya dibuka dengan token rahasia yang ada di link OBS,
//! dan server hanya mendengarkan di localhost (tidak bisa diakses dari jaringan).

use std::{
    io::{BufRead, BufReader, Write},
    net::{TcpListener, TcpStream},
    sync::{Mutex, OnceLock},
    time::Duration,
};
use tauri::{AppHandle, Emitter};

pub const PORT: u16 = 47823;

struct Hub {
    token: String,
    clients: Mutex<Vec<TcpStream>>,
}

static HUB: OnceLock<Hub> = OnceLock::new();

/// Link untuk Browser Source OBS.
pub fn url(token: &str) -> String {
    format!("http://127.0.0.1:{PORT}/index.html?obs={token}")
}

/// Link webhook reaksi; {name}/{amount}/{msg} diganti oleh alat stream (Streamer.bot, SAMMI, dll.).
pub fn react_url(token: &str) -> String {
    format!("http://127.0.0.1:{PORT}/obs/react?t={token}&kind=donate&name={{name}}&amount={{amount}}&msg={{msg}}")
}

/// Dekode %XX dan '+' dari query string.
fn url_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < b.len() => {
                match u8::from_str_radix(std::str::from_utf8(&b[i + 1..i + 3]).unwrap_or(""), 16) {
                    Ok(v) => {
                        out.push(v);
                        i += 2;
                    }
                    Err(_) => out.push(b'%'),
                }
            }
            c => out.push(c),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Token acak baru (tanpa dependensi tambahan: RandomState Rust diacak per proses oleh OS).
pub fn new_token() -> String {
    use std::hash::{BuildHasher, Hasher};
    let mut out = String::new();
    for i in 0..2u64 {
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_u64(i);
        h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos());
        out.push_str(&format!("{:016x}", h.finish()));
    }
    out
}

/// Kirim event ke semua Browser Source yang tersambung. Murah bila tidak ada yang tersambung.
pub fn send(event: &str, payload: &impl serde::Serialize) {
    let Some(hub) = HUB.get() else { return };
    let mut clients = hub.clients.lock().unwrap();
    if clients.is_empty() {
        return;
    }
    let Ok(data) = serde_json::to_string(payload) else { return };
    let msg = format!("event: {event}\ndata: {data}\n\n");
    clients.retain_mut(|c| c.write_all(msg.as_bytes()).and_then(|_| c.flush()).is_ok());
}

/// Mulai server. `initial` dipanggil saat Browser Source tersambung, untuk mengirim pengaturan & layout terkini.
pub fn start(app: AppHandle, token: String, initial: fn(&AppHandle) -> Vec<(&'static str, serde_json::Value)>) {
    if HUB.set(Hub { token, clients: Mutex::new(Vec::new()) }).is_err() {
        return;
    }
    std::thread::spawn(move || {
        let listener = match TcpListener::bind(("127.0.0.1", PORT)) {
            Ok(l) => l,
            Err(e) => {
                eprintln!("[obs] port {PORT} tidak bisa dipakai: {e}");
                return;
            }
        };
        for stream in listener.incoming().flatten() {
            let app = app.clone();
            std::thread::spawn(move || {
                let _ = handle(stream, &app, initial);
            });
        }
    });
}

fn handle(
    mut stream: TcpStream,
    app: &AppHandle,
    initial: fn(&AppHandle) -> Vec<(&'static str, serde_json::Value)>,
) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut line = String::new();
    reader.read_line(&mut line)?;
    // Lewati header permintaan
    loop {
        let mut h = String::new();
        if reader.read_line(&mut h)? == 0 || h == "\r\n" || h == "\n" {
            break;
        }
    }
    let mut parts = line.split_whitespace();
    let (method, target) = (parts.next().unwrap_or(""), parts.next().unwrap_or("/"));
    if method != "GET" {
        return respond(&mut stream, "405 Method Not Allowed", "text/plain", b"");
    }
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let hub = HUB.get().expect("hub");

    if path == "/obs/events" {
        let ok = query.split('&').any(|kv| kv.strip_prefix("t=") == Some(hub.token.as_str()));
        if !ok {
            return respond(&mut stream, "403 Forbidden", "text/plain", b"token salah");
        }
        stream.set_read_timeout(None)?;
        stream.set_nodelay(true)?;
        let mut head = String::from(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\nConnection: keep-alive\r\n\r\n",
        );
        for (ev, v) in initial(app) {
            head.push_str(&format!("event: {ev}\ndata: {v}\n\n"));
        }
        stream.write_all(head.as_bytes())?;
        stream.flush()?;
        hub.clients.lock().unwrap().push(stream);
        return Ok(());
    }

    if path == "/obs/react" {
        let get = |k: &str| query.split('&').find_map(|kv| kv.strip_prefix(k).and_then(|v| v.strip_prefix('='))).map(url_decode);
        if get("t").as_deref() != Some(hub.token.as_str()) {
            return respond(&mut stream, "403 Forbidden", "text/plain", b"token salah");
        }
        let clip = |v: Option<String>, n: usize| {
            let v = v.unwrap_or_default();
            // placeholder yang tidak diganti alat stream ({name}) dianggap kosong
            if v.starts_with('{') { String::new() } else { v.chars().filter(|c| !c.is_control()).take(n).collect() }
        };
        let payload = serde_json::json!({
            "name": "react",
            "kind": clip(get("kind"), 12),
            "user": clip(get("name"), 24),
            "amount": clip(get("amount"), 16),
            "msg": clip(get("msg"), 60),
        });
        let _ = app.emit("command", &payload);
        send("command", &payload);
        return respond(&mut stream, "200 OK", "text/plain", b"ok");
    }

    // File UI dari aset aplikasi (sama persis dengan jendela utama)
    let rel = path.trim_start_matches('/');
    let rel = if rel.is_empty() { "index.html" } else { rel };
    if rel.contains("..") {
        return respond(&mut stream, "400 Bad Request", "text/plain", b"");
    }
    match app.asset_resolver().get(rel.to_string()) {
        Some(asset) => {
            let mime = match rel.rsplit('.').next() {
                Some("glb") => "model/gltf-binary".to_string(),
                Some("js" | "mjs") => "text/javascript".to_string(),
                _ => asset.mime_type().to_string(),
            };
            respond(&mut stream, "200 OK", &mime, asset.bytes())
        }
        None => respond(&mut stream, "404 Not Found", "text/plain", b"tidak ada"),
    }
}

fn respond(stream: &mut TcpStream, status: &str, mime: &str, body: &[u8]) -> std::io::Result<()> {
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body)?;
    stream.flush()
}

/// Salin teks ke clipboard Windows (lewat clip.exe, tanpa jendela konsol).
pub fn copy_to_clipboard(text: &str) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};
        if let Ok(mut child) = Command::new("clip").stdin(Stdio::piped()).creation_flags(0x0800_0000).spawn() {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(text.as_bytes());
            }
            let _ = child.wait();
        }
    }
    #[cfg(not(windows))]
    let _ = text;
}

