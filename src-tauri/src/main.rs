// Mochi — backend Rust (Tauri 2).
// Tugas: jendela transparan, hook keyboard/mouse global, layout keyboard, tray, shortcut global, pengaturan.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod input;
mod layout;
mod obs;
mod voice;
mod vowel;

use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    fs,
    path::PathBuf,
    sync::{mpsc, Mutex},
    time::{Duration, Instant},
};
use tauri::{
    menu::{CheckMenuItemBuilder, Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder},
    tray::TrayIconBuilder,
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, RunEvent, WebviewWindow, WindowEvent, Wry,
};
use tauri_plugin_global_shortcut::{Code, Modifiers, ShortcutState};

const BASE_W: f64 = 360.0;
const BASE_H: f64 = 380.0;

type Skins = &'static [(&'static str, &'static str)];
/// (id, nama, skin). Skin pertama = bawaan saat karakter dipilih. Model: ui/models/<id>.glb
const CHARACTERS: &[(&str, &str, Skins)] = &[
    ("hamster", "Hamster", &[
        ("golden", "Golden"), ("snow", "Putih Salju"), ("gray", "Abu-abu"),
        ("panda", "Panda"), ("cinnamon", "Kayu Manis"), ("mint", "Mint (fantasi)"),
    ]),
    ("lizard", "Kadal", &[("green", "Hijau"), ("teal", "Toska"), ("orange", "Oranye"), ("purple", "Ungu")]),
    ("bunny", "Kelinci", &[("snow", "Putih Salju"), ("cream", "Krim"), ("choco", "Cokelat"), ("sakura", "Sakura")]),
    ("axolotl", "Axolotl", &[("pink", "Pink"), ("gold", "Emas"), ("wild", "Liar"), ("blue", "Biru")]),
    ("cat", "Kucing", &[
        ("orange", "Oranye"), ("tuxedo", "Tuxedo"), ("white", "Putih"), ("gray", "Abu-abu"), ("siamese", "Siam"),
    ]),
    ("monkey", "Monyet", &[("brown", "Cokelat"), ("golden", "Emas"), ("gray", "Abu-abu"), ("dark", "Gelap"), ("pink", "Pink")]),
    ("human", "Manusia", &[
        ("casual", "Kasual"), ("sawo", "Sawo matang"), ("gelap", "Kulit gelap"), ("pirang", "Pirang"), ("jahe", "Rambut merah"),
    ]),
];
type Options = &'static [(&'static str, &'static str)];
/// Aksesoris (id dipakai ui/main.js: KEYBOARDS, MICE, TRAYS). Item pertama = bawaan.
const KEYBOARDS: Options = &[
    ("pastel60", "Mekanik 60% · Pastel"),
    ("dark75", "Mekanik 75% · Gelap"),
    ("retro75", "Mekanik 75% · Retro"),
    ("slim", "Tipis (gaya laptop)"),
];
const MICE: Options = &[("office", "Standar"), ("gaming", "Gaming"), ("slim", "Tipis"), ("mini", "Mini (travel)")];
const POSES: Options = &[("tray", "Berdiri + nampan"), ("sit", "Duduk di lantai (seperti kucing)")];
/// Aksesori yang dipakai karakter (id dipakai ui/main.js: ACCESSORIES).
const WEARABLES: Options = &[
    ("none", "Tanpa aksesori"), ("party", "Topi pesta"), ("crown", "Mahkota"), ("bow", "Pita"),
    ("glasses", "Kacamata"), ("headphones", "Headphone"), ("helmet", "Helm taktis (lengkap)"),
];
/// Pakaian badan (id dipakai ui/main.js: OUTFITS).
const OUTFITS: Options = &[
    ("none", "Tanpa"),
    ("tee", "Kaos bersablon"),
    ("hoodie", "Hoodie"),
    ("jacket", "Jaket bomber"),
    ("scarf", "Syal"),
    ("combat", "Seragam kamuflase"),
    ("carrier", "Plate carrier"),
    ("fullkit", "Seragam + plate carrier + sabuk"),
    ("chestrig", "Seragam + chest rig + sabuk"),
    ("softshell", "Jaket softshell taktis"),
];
/// Goggles (id dipakai ui/main.js: EYEWEAR).
const EYEWEAR: Options = &[
    ("none", "Tanpa goggles"),
    ("goggles", "Goggles lensa gelap"),
    ("gogglesAmber", "Goggles lensa kuning"),
    ("gogglesClear", "Goggles lensa bening"),
];
/// Sarung tangan (id dipakai ui/main.js: GLOVES).
const GLOVES: Options = &[
    ("none", "Tanpa sarung tangan"),
    ("tactical", "Taktis (warna kamuflase)"),
    ("black", "Taktis hitam"),
    ("fingerless", "Tanpa jari"),
];
/// Sepatu (id dipakai ui/main.js: BOOTS).
const BOOTS: Options = &[
    ("none", "Bawaan"),
    ("combat", "Bot taktis (warna kamuflase)"),
    ("black", "Bot taktis hitam"),
];
/// Varian helm taktis (id dipakai ui/main.js: HELMS).
const HELMS: Options = &[
    ("fast", "High-cut balistik"),
    ("bump", "Bump karbon berventilasi"),
    ("mich", "Full-cut bersarung kain"),
    ("pasgt", "Klasik berjaring"),
];
/// Masker wajah, slot terpisah dari aksesori kepala (id dipakai ui/main.js: MASKS).
const MASKS: Options = &[
    ("none", "Tanpa masker"),
    ("half", "Half mask (respirator)"),
    ("balaclava", "Balaclava (masker penuh)"),
    ("gaiter", "Buff kamuflase"),
];
/// Gaya rambut manusia (objek HairX_<id>_* di model; "default" = bawaan gender).
const HAIRS: Options = &[
    ("default", "Bawaan"),
    ("none", "Pendek"),
    ("long", "Panjang terurai"),
    ("ponytail", "Kuncir kuda"),
    ("bun", "Cepol"),
    ("twin", "Kuncir dua"),
];
/// Kamuflase helm taktis & plate carrier.
const CAMOS: Options = &[
    ("coyote", "Coyote"),
    ("ranger", "Ranger green"),
    ("black", "Hitam"),
    ("multicam", "Multi-kamo"),
    ("woodland", "Woodland"),
];
/// Karakter untuk teman (Mochi kedua): semua karakter + manusia perempuan.
const BUDDY_CHARS: &[(&str, &str)] = &[
    ("hamster", "Hamster"),
    ("cat", "Kucing"),
    ("bunny", "Kelinci"),
    ("axolotl", "Axolotl"),
    ("lizard", "Kadal"),
    ("monkey", "Monyet"),
    ("human", "Manusia (laki-laki)"),
    ("human_f", "Manusia (perempuan)"),
];
/// Profil pengaturan (sekali klik).
const PROFILES: [&str; 3] = ["Kerja", "Stream", "Santai"];
/// Gender (hanya karakter manusia: model human / human_f).
const GENDERS: Options = &[("male", "Laki-laki"), ("female", "Perempuan")];
/// Ekspresi tetap (hotkey Ctrl+Alt+0..6); indeks dipakai ui/main.js: EXPRS.
const EXPRESSIONS: [&str; 7] = ["Normal", "Senang", "Marah", "Sedih", "Kaget", "Tidur", "Cinta"];
/// NVG di helm taktis (id dipakai ui/main.js: helmet).
const NVGS: Options = &[("bino", "Binokular"), ("mono", "Monokular"), ("quad", "4 tabung (panoramik)"), ("none", "Tanpa NVG")];
const TRAYS: Options = &[("wood", "Kayu"), ("pastel", "Pastel"), ("deskmat", "Desk mat"), ("none", "Tanpa nampan")];

fn valid(list: Options, v: &mut String) {
    if !list.iter().any(|o| o.0 == v) {
        *v = list[0].0.into();
    }
}

const SCALES: &[(f64, &str)] = &[(0.6, "Mini"), (1.0, "Normal"), (1.4, "Besar")];
const OPACITIES: &[f64] = &[1.0, 0.8, 0.6, 0.4];

fn skins_of(character: &str) -> Skins {
    let character = if character == "human_f" { "human" } else { character };
    CHARACTERS.iter().find(|c| c.0 == character).unwrap_or(&CHARACTERS[0]).2
}

// ---------- Pengaturan ----------
#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Settings {
    character: String,
    skin: String,
    pose: String,
    keyboard: String,
    mouse: String,
    tray: String,
    accessory: String,
    outfit: String,
    mask: String,
    helm: String,
    eyewear: String,
    gloves: String,
    boots: String,
    nvg: String,
    nvg_down: bool,
    /// Pod NVG dilipat ke samping saat dinaikkan.
    nvg_fold: bool,
    gender: String,
    /// Mode BRB / AFK: tidur + papan BRB.
    brb: bool,
    /// Pengingat istirahat & minum.
    break_remind: bool,
    hair: String,
    camo: String,
    /// Tulisan di kaos (pakaian "Kaos bersablon").
    shirt_text: String,
    /// Tulisan di name tape helm & vest (kosong = polos).
    patch_text: String,
    /// Profil tersimpan: nama -> salinan pengaturan.
    profiles: serde_json::Map<String, serde_json::Value>,
    /// Mochi kedua ("teman") di jendela sendiri.
    buddy: bool,
    buddy_character: String,
    buddy_skin: String,
    buddy_x: Option<i32>,
    buddy_y: Option<i32>,
    scale: f64,
    opacity: f64,
    eyes_follow: bool,
    privacy: bool,
    locked: bool,
    green_screen: bool,
    float_keys: bool,
    talk: bool,
    /// Token rahasia untuk link Browser Source OBS (dibuat sekali, disimpan).
    obs_token: String,
    x: Option<i32>,
    y: Option<i32>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            character: "hamster".into(),
            skin: "golden".into(),
            pose: POSES[0].0.into(),
            keyboard: KEYBOARDS[0].0.into(),
            mouse: MICE[0].0.into(),
            tray: TRAYS[0].0.into(),
            accessory: WEARABLES[0].0.into(),
            outfit: OUTFITS[0].0.into(),
            mask: MASKS[0].0.into(),
            helm: HELMS[0].0.into(),
            eyewear: EYEWEAR[0].0.into(),
            gloves: GLOVES[0].0.into(),
            boots: BOOTS[0].0.into(),
            nvg: NVGS[0].0.into(),
            nvg_down: false,
            nvg_fold: true,
            gender: GENDERS[0].0.into(),
            brb: false,
            break_remind: true,
            hair: HAIRS[0].0.into(),
            camo: CAMOS[0].0.into(),
            shirt_text: "MOCHI".into(),
            patch_text: String::new(),
            profiles: Default::default(),
            buddy: false,
            buddy_character: "cat".into(),
            buddy_skin: skins_of("cat")[0].0.into(),
            buddy_x: None,
            buddy_y: None,
            scale: 1.0,
            opacity: 1.0,
            eyes_follow: true,
            privacy: false,
            locked: false,
            green_screen: false,
            float_keys: true,
            talk: false,
            obs_token: String::new(),
            x: None,
            y: None,
        }
    }
}

/// Posisi jendela (piksel fisik) + skala DPI, dipakai untuk mengubah posisi kursor global
/// menjadi posisi relatif terhadap jendela. `desk_*` = batas seluruh desktop (semua monitor),
/// untuk memetakan kursor ke posisi mouse mini di atas mousepad.
#[derive(Clone, Copy)]
struct Geom {
    x: f64,
    y: f64,
    scale: f64,
    desk_x: f64,
    desk_y: f64,
    desk_w: f64,
    desk_h: f64,
}

struct AppState {
    voice: Mutex<Option<voice::Voice>>,
    settings: Mutex<Settings>,
    geom: Mutex<Geom>,
    /// Posisi (piksel fisik) & skala DPI jendela teman, bila terbuka.
    buddy_geom: Mutex<Option<(f64, f64, f64)>>,
    /// Versi baru yang tersedia di GitHub Releases (hasil cek updater).
    update_ready: Mutex<Option<String>>,
    layout: Mutex<layout::Layout>,
}

fn settings_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("settings.json"))
}

fn load_settings(app: &AppHandle) -> Settings {
    let mut s: Settings = settings_path(app)
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(s.trim_start_matches('\u{feff}')).ok()) // BOM dari editor Windows
        .unwrap_or_default();
    // Validasi (mis. pengaturan dari versi lama atau diedit manual)
    if s.character == "gecko" {
        s.character = "lizard".into(); // gecko (v0.5 awal) diganti kadal
    }
    if !CHARACTERS.iter().any(|c| c.0 == s.character) {
        s.character = "hamster".into();
    }
    if !skins_of(&s.character).iter().any(|k| k.0 == s.skin) {
        s.skin = skins_of(&s.character)[0].0.into();
    }
    valid(POSES, &mut s.pose);
    valid(KEYBOARDS, &mut s.keyboard);
    valid(MICE, &mut s.mouse);
    valid(TRAYS, &mut s.tray);
    valid(WEARABLES, &mut s.accessory);
    valid(OUTFITS, &mut s.outfit);
    valid(MASKS, &mut s.mask);
    valid(HELMS, &mut s.helm);
    valid(EYEWEAR, &mut s.eyewear);
    valid(GLOVES, &mut s.gloves);
    valid(BOOTS, &mut s.boots);
    valid(NVGS, &mut s.nvg);
    valid(GENDERS, &mut s.gender);
    valid(HAIRS, &mut s.hair);
    if !BUDDY_CHARS.iter().any(|c| c.0 == s.buddy_character) {
        s.buddy_character = "cat".into();
    }
    if !skins_of(&s.buddy_character).iter().any(|k| k.0 == s.buddy_skin) {
        s.buddy_skin = skins_of(&s.buddy_character)[0].0.into();
    }
    valid(CAMOS, &mut s.camo);
    if s.obs_token.len() < 16 {
        s.obs_token = obs::new_token();
    }
    s
}

fn save_settings(app: &AppHandle) {
    let s = app.state::<AppState>().settings.lock().unwrap().clone();
    if let Some(p) = settings_path(app) {
        if let Some(dir) = p.parent() {
            let _ = fs::create_dir_all(dir);
        }
        let _ = fs::write(p, serde_json::to_string_pretty(&s).unwrap_or_default());
    }
}

fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("main")
}

fn refresh_tray(app: &AppHandle) {
    if let Some(tray) = app.tray_by_id("main") {
        if let Ok(menu) = build_menu(app) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

/// Ubah pengaturan, simpan, terapkan ke jendela, beri tahu UI, dan perbarui menu tray.
fn update(app: &AppHandle, f: impl FnOnce(&mut Settings)) {
    let s = {
        let state = app.state::<AppState>();
        let mut s = state.settings.lock().unwrap();
        f(&mut s);
        s.clone()
    };
    save_settings(app);
    if let Some(w) = main_window(app) {
        let _ = w.set_size(LogicalSize::new(BASE_W * s.scale, BASE_H * s.scale));
        let _ = w.set_ignore_cursor_events(s.locked);
        keep_on_screen(&w);
    }
    sync_buddy(app, &s);
    let _ = app.emit("settings", &s);
    obs::send("settings", &s);
    refresh_tray(app);
}

/// Buka/tutup jendela teman (Mochi kedua) sesuai pengaturan, dan samakan ukuran/kunci dengan jendela utama.
fn sync_buddy(app: &AppHandle, s: &Settings) {
    let existing = app.get_webview_window("buddy");
    if !s.buddy {
        if let Some(w) = existing {
            let _ = w.destroy();
        }
        *app.state::<AppState>().buddy_geom.lock().unwrap() = None;
        return;
    }
    let w = match existing {
        Some(w) => w,
        None => {
            let Ok(w) = tauri::WebviewWindowBuilder::new(app, "buddy", tauri::WebviewUrl::App("index.html".into()))
                .title("Mochi (teman)")
                .transparent(true)
                .decorations(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .resizable(false)
                .shadow(false)
                .focused(false)
                .visible(false)
                .build()
            else {
                return;
            };
            let _ = w.set_size(LogicalSize::new(BASE_W * s.scale, BASE_H * s.scale));
            match (s.buddy_x, s.buddy_y) {
                (Some(x), Some(y)) => {
                    let _ = w.set_position(PhysicalPosition::new(x, y));
                }
                _ => {
                    // di sebelah kiri Mochi utama
                    if let (Some(m), Ok(size)) = (main_window(app), w.outer_size()) {
                        if let Ok(p) = m.outer_position() {
                            let _ = w.set_position(PhysicalPosition::new(p.x - size.width as i32 + 40, p.y));
                        }
                    }
                }
            }
            keep_on_screen(&w);
            refresh_geom(&w);
            let _ = w.show();
            w
        }
    };
    let _ = w.set_size(LogicalSize::new(BASE_W * s.scale, BASE_H * s.scale));
    let _ = w.set_ignore_cursor_events(s.locked);
}

/// Pastikan jendela berada di dalam area kerja monitor (mis. setelah ukuran jendela berubah antar versi).
fn keep_on_screen(w: &WebviewWindow) {
    let (Ok(pos), Ok(size)) = (w.outer_position(), w.outer_size()) else { return };
    let mon = w.current_monitor().ok().flatten().or_else(|| w.primary_monitor().ok().flatten());
    let Some(mon) = mon else { return };
    let area = mon.work_area();
    let (ax, ay) = (area.position.x, area.position.y);
    let (aw, ah) = (area.size.width as i32, area.size.height as i32);
    let x = pos.x.clamp(ax - size.width as i32 / 2, ax + aw - size.width as i32 / 2);
    let y = pos.y.clamp(ay, (ay + ah - size.height as i32).max(ay));
    if (x, y) != (pos.x, pos.y) {
        let _ = w.set_position(PhysicalPosition::new(x, y));
    }
}

fn reset_position(app: &AppHandle) {
    let Some(w) = main_window(app) else { return };
    let Ok(Some(mon)) = w.primary_monitor() else { return };
    let Ok(size) = w.outer_size() else { return };
    let area = mon.work_area();
    let margin = (24.0 * mon.scale_factor()) as i32;
    let x = area.position.x + area.size.width as i32 - size.width as i32 - margin;
    let y = area.position.y + area.size.height as i32 - size.height as i32;
    let _ = w.set_position(PhysicalPosition::new(x, y));
}

// ---------- Menu (tray & klik kanan) ----------
fn build_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let s = app.state::<AppState>().settings.lock().unwrap().clone();
    let layout_name = app.state::<AppState>().layout.lock().unwrap().name.clone();

    let pick = |title: &str, prefix: &str, list: Options, cur: &str| -> tauri::Result<_> {
        let mut m = SubmenuBuilder::new(app, title);
        for (id, label) in list {
            m = m.item(&CheckMenuItemBuilder::with_id(format!("{prefix}:{id}"), *label).checked(cur == *id).build(app)?);
        }
        m.build()
    };
    let check = |id: &str, label: &str, on: bool| CheckMenuItemBuilder::with_id(id, label).checked(on).build(app);

    // ---- Karakter: daftar karakter, lalu warna & gender karakter terpilih ----
    let mut chars = SubmenuBuilder::new(app, "Karakter");
    for (id, label, _) in CHARACTERS {
        chars = chars.item(&CheckMenuItemBuilder::with_id(format!("char:{id}"), *label).checked(s.character == *id).build(app)?);
    }
    let mut skins = SubmenuBuilder::new(app, "Warna");
    for (id, label) in skins_of(&s.character) {
        skins = skins.item(&CheckMenuItemBuilder::with_id(format!("skin:{id}"), *label).checked(s.skin == *id).build(app)?);
    }
    chars = chars.separator().item(&skins.build()?);
    let mut buddy = SubmenuBuilder::new(app, "Teman (Mochi kedua)").item(&check("buddy", "Tampilkan teman", s.buddy)?).separator();
    for (id, label) in BUDDY_CHARS {
        buddy = buddy.item(&CheckMenuItemBuilder::with_id(format!("bchar:{id}"), *label).checked(s.buddy_character == *id).build(app)?);
    }
    let mut bskins = SubmenuBuilder::new(app, "Warna teman");
    for (id, label) in skins_of(&s.buddy_character) {
        bskins = bskins.item(&CheckMenuItemBuilder::with_id(format!("bskin:{id}"), *label).checked(s.buddy_skin == *id).build(app)?);
    }
    let buddy = buddy.separator().item(&bskins.build()?).build()?;
    if s.character == "human" {
        chars = chars.item(&pick("Gender", "gender", GENDERS, &s.gender)?).item(&pick("Gaya rambut", "hair", HAIRS, &s.hair)?);
    }
    chars = chars.separator().item(&buddy);

    // ---- Pakaian: kepala, badan, NVG ----
    let mut nvg = SubmenuBuilder::new(app, "NVG (helm taktis)");
    for (id, label) in NVGS {
        nvg = nvg.item(&CheckMenuItemBuilder::with_id(format!("nvg:{id}"), *label).checked(s.nvg == *id).build(app)?);
    }
    let nvg = nvg.separator().item(&check("nvgdown", "Turunkan NVG", s.nvg_down)?).item(&check("nvgfold", "Lipat pod saat naik", s.nvg_fold)?).build()?;
    let wear = SubmenuBuilder::new(app, "Pakaian")
        .item(&pick("Kepala", "acc", WEARABLES, &s.accessory)?)
        .item(&pick("Jenis helm taktis", "helm", HELMS, &s.helm)?)
        .item(&pick("Goggles", "eyewear", EYEWEAR, &s.eyewear)?)
        .item(&pick("Sarung tangan", "gloves", GLOVES, &s.gloves)?)
        .item(&pick("Sepatu", "boots", BOOTS, &s.boots)?)
        .item(&pick("Masker", "mask", MASKS, &s.mask)?)
        .item(&pick("Badan", "outfit", OUTFITS, &s.outfit)?)
        .item(&nvg)
        .item(&pick("Kamuflase (helm, masker, seragam)", "camo", CAMOS, &s.camo)?)
        .separator()
        .item(&MenuItemBuilder::with_id("texts", "Ubah teks kaos dan patch…").build(app)?)
        .build()?;

    // ---- Meja: keyboard, mouse, nampan ----
    let desk = SubmenuBuilder::new(app, "Meja")
        .item(&pick("Keyboard", "kb", KEYBOARDS, &s.keyboard)?)
        .item(&pick("Mouse", "mouse", MICE, &s.mouse)?)
        .item(&pick("Nampan", "tray", TRAYS, &s.tray)?)
        .build()?;

    // ---- Tampilan: posisi, ukuran, opacity, mata, floating keys ----
    let mut sizes = SubmenuBuilder::new(app, "Ukuran");
    for (v, label) in SCALES {
        sizes = sizes.item(&CheckMenuItemBuilder::with_id(format!("scale:{v}"), *label).checked((s.scale - v).abs() < 1e-6).build(app)?);
    }
    let mut opac = SubmenuBuilder::new(app, "Opacity");
    for v in OPACITIES {
        opac = opac.item(
            &CheckMenuItemBuilder::with_id(format!("opacity:{v}"), format!("{}%", (v * 100.0) as i32))
                .checked((s.opacity - v).abs() < 1e-6)
                .build(app)?,
        );
    }
    let view = SubmenuBuilder::new(app, "Tampilan")
        .item(&pick("Posisi", "pose", POSES, &s.pose)?)
        .item(&sizes.build()?)
        .item(&opac.build()?)
        .separator()
        .item(&check("eyes", "Mata ikuti kursor", s.eyes_follow)?)
        .item(&check("float", "Floating keys", s.float_keys)?)
        .build()?;

    // ---- Interaksi: mikrofon, privasi, kunci ----
    let mut expr = SubmenuBuilder::new(app, "Ekspresi");
    for (i, label) in EXPRESSIONS.iter().enumerate() {
        expr = expr.item(&MenuItemBuilder::with_id(format!("expr:{i}"), format!("{label}   (Ctrl+Alt+{i})")).build(app)?);
    }
    let interact = SubmenuBuilder::new(app, "Interaksi")
        .item(&MenuItemBuilder::with_id("feed", "Beri camilan 🍪").build(app)?)
        .item(&expr.build()?)
        .item(&check("brb", "Mode BRB / AFK   (Ctrl+Alt+B)", s.brb)?)
        .item(&check("break", "Pengingat istirahat dan minum", s.break_remind)?)
        .separator()
        .item(&check("talk", "Ikut bicara (mikrofon)", s.talk)?)
        .item(&check("privacy", "Mode privasi   (Ctrl+Alt+P)", s.privacy)?)
        .item(&check("lock", "Kunci / klik tembus   (Ctrl+Alt+L)", s.locked)?)
        .build()?;

    // ---- Streaming (OBS) ----
    let stream = SubmenuBuilder::new(app, "Streaming (OBS)")
        .item(&MenuItemBuilder::with_id("obs", "Salin link Browser Source").build(app)?)
        .item(&MenuItemBuilder::with_id("obsdesk", "Salin link keyboard saja (tanpa karakter)").build(app)?)
        .item(&MenuItemBuilder::with_id("webhook", "Salin link webhook reaksi (donasi/chat)").build(app)?)
        .item(&check("green", "Green screen", s.green_screen)?)
        .separator()
        .item(&MenuItemBuilder::with_id("snap", "Simpan gambar PNG (transparan)").build(app)?)
        .item(&MenuItemBuilder::with_id("glb", "Ekspor model 3D (.glb)").build(app)?)
        .build()?;

    // ---- Profil & sistem ----
    let mut load = SubmenuBuilder::new(app, "Muat profil");
    let mut save = SubmenuBuilder::new(app, "Simpan ke profil");
    for name in PROFILES {
        let has = s.profiles.contains_key(name);
        load = load.item(&MenuItemBuilder::with_id(format!("pload:{name}"), if has { name.to_string() } else { format!("{name} (kosong)") }).enabled(has).build(app)?);
        save = save.item(&MenuItemBuilder::with_id(format!("psave:{name}"), name).build(app)?);
    }
    let system = SubmenuBuilder::new(app, "Profil dan sistem")
        .item(&load.build()?)
        .item(&save.build()?)
        .separator()
        .item(&check("autostart", "Jalankan saat Windows mulai", autostart::enabled())?)
        .item(&MenuItemBuilder::with_id("update", match app.state::<AppState>().update_ready.lock().unwrap().clone() {
            Some(v) => format!("Pasang pembaruan v{v}"),
            None => format!("Cek pembaruan (sekarang v{})", app.package_info().version),
        }).build(app)?)
        .build()?;

    MenuBuilder::new(app)
        .item(&MenuItemBuilder::with_id("title", "Mochi").enabled(false).build(app)?)
        .separator()
        .item(&chars.build()?)
        .item(&wear)
        .item(&desk)
        .item(&view)
        .item(&interact)
        .item(&stream)
        .item(&system)
        .separator()
        .item(&MenuItemBuilder::with_id("layout", format!("Keyboard: {layout_name}")).enabled(false).build(app)?)
        .item(&MenuItemBuilder::with_id("reset", "Kembalikan posisi").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("quit", "Keluar").build(app)?)
        .build()
}

/// Jendela kecil untuk mengubah tulisan kaos & patch (menu tidak bisa menerima ketikan).
fn open_text_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("text") {
        let _ = w.set_focus();
        return;
    }
    let _ = tauri::WebviewWindowBuilder::new(app, "text", tauri::WebviewUrl::App("text.html".into()))
        .title("Mochi - teks kaos dan patch")
        .inner_size(380.0, 250.0)
        .resizable(false)
        .always_on_top(true)
        .build();
}

#[tauri::command]
fn set_texts(app: AppHandle, shirt: String, patch: String) {
    let clean = |t: String, n: usize| t.trim().chars().filter(|c| !c.is_control()).take(n).collect::<String>();
    let (shirt, patch) = (clean(shirt, 14), clean(patch, 12));
    update(&app, move |s| {
        s.shirt_text = if shirt.is_empty() { "MOCHI".into() } else { shirt };
        s.patch_text = patch;
    });
}

/// Simpan hasil ekspor UI (base64) ke Pictures\Mochi lalu tampilkan di Explorer.
#[tauri::command]
fn save_export(app: AppHandle, data: String, ext: String) -> Result<String, String> {
    let ext = if ext == "glb" { "glb" } else { "png" };
    let bytes = base64_decode(data.split(',').next_back().unwrap_or("")).ok_or("data rusak")?;
    let dir = app.path().picture_dir().map_err(|e| e.to_string())?.join("Mochi");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let path = dir.join(format!("mochi-{stamp}.{ext}"));
    fs::write(&path, bytes).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    let _ = std::process::Command::new("explorer").arg(format!("/select,{}", path.display())).spawn();
    Ok(path.display().to_string())
}

fn base64_decode(s: &str) -> Option<Vec<u8>> {
    let val = |c: u8| -> Option<u32> {
        Some(match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        } as u32)
    };
    let clean: Vec<u8> = s.bytes().filter(|c| !c.is_ascii_whitespace() && *c != b'=').collect();
    let mut out = Vec::with_capacity(clean.len() * 3 / 4);
    for chunk in clean.chunks(4) {
        let mut n = 0u32;
        for (i, c) in chunk.iter().enumerate() {
            n |= val(*c)? << (18 - 6 * i);
        }
        out.push((n >> 16) as u8);
        if chunk.len() > 2 {
            out.push((n >> 8) as u8);
        }
        if chunk.len() > 3 {
            out.push(n as u8);
        }
    }
    Some(out)
}

/// Jalankan Mochi saat Windows mulai: entri HKCU\...\Run (tanpa hak admin).
mod autostart {
    const KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";

    fn reg(args: &[&str]) -> bool {
        let mut cmd = std::process::Command::new("reg");
        cmd.args(args);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        cmd.output().map(|o| o.status.success()).unwrap_or(false)
    }
    pub fn enabled() -> bool {
        reg(&["query", KEY, "/v", "Mochi"])
    }
    pub fn set(on: bool) {
        if on {
            let Ok(exe) = std::env::current_exe() else { return };
            let val = format!("\"{}\"", exe.display());
            reg(&["add", KEY, "/v", "Mochi", "/t", "REG_SZ", "/d", &val, "/f"]);
        } else {
            reg(&["delete", KEY, "/v", "Mochi", "/f"]);
        }
    }
}

/// Pesan singkat melayang di atas Mochi.
fn toast(app: &AppHandle, text: &str) {
    let _ = app.emit_to("main", "command", serde_json::json!({ "name": "toast", "text": text }));
}

/// Cek versi baru di GitHub Releases (latest.json). `manual`: beri tahu juga bila sudah terbaru / gagal.
fn check_update(app: AppHandle, manual: bool) {
    use tauri_plugin_updater::UpdaterExt;
    tauri::async_runtime::spawn(async move {
        if manual {
            toast(&app, "Mengecek pembaruan…");
        }
        let res = match app.updater() {
            Ok(u) => u.check().await,
            Err(e) => Err(e),
        };
        match res {
            Ok(Some(up)) => {
                *app.state::<AppState>().update_ready.lock().unwrap() = Some(up.version.clone());
                refresh_tray(&app);
                toast(&app, &format!("Pembaruan v{} tersedia!", up.version));
            }
            Ok(None) if manual => toast(&app, "Sudah versi terbaru ✓"),
            Err(e) => {
                eprintln!("[update] {e}");
                if manual {
                    toast(&app, "Gagal cek pembaruan");
                }
            }
            _ => {}
        }
    });
}

/// Unduh, verifikasi tanda tangan, pasang (installer NSIS mode pasif), lalu buka ulang Mochi.
fn install_update(app: AppHandle) {
    use tauri_plugin_updater::UpdaterExt;
    tauri::async_runtime::spawn(async move {
        toast(&app, "Mengunduh pembaruan…");
        let up = match app.updater() {
            Ok(u) => u.check().await,
            Err(e) => Err(e),
        };
        let Ok(Some(up)) = up else {
            toast(&app, "Pembaruan tidak ditemukan");
            return;
        };
        save_settings(&app);
        match up.download_and_install(|_, _| {}, || {}).await {
            Ok(()) => app.restart(),
            Err(e) => {
                eprintln!("[update] {e}");
                toast(&app, "Gagal memasang pembaruan");
            }
        }
    });
}

/// Perintah sekali jalan ke UI (dan Browser Source OBS): camilan, ekspresi, dll.
fn send_command(app: &AppHandle, name: &str, value: i64) {
    let payload = serde_json::json!({ "name": name, "value": value });
    obs::send("command", &payload);
    let _ = app.emit("command", payload);
}

fn on_menu(app: &AppHandle, id: &str) {
    match id {
        "quit" => app.exit(0),
        "reset" => reset_position(app),
        "eyes" => update(app, |s| s.eyes_follow = !s.eyes_follow),
        "privacy" => update(app, |s| s.privacy = !s.privacy),
        "lock" => update(app, |s| s.locked = !s.locked),
        "green" => update(app, |s| s.green_screen = !s.green_screen),
        "nvgdown" => update(app, |s| s.nvg_down = !s.nvg_down),
        "nvgfold" => update(app, |s| s.nvg_fold = !s.nvg_fold),
        "brb" => update(app, |s| s.brb = !s.brb),
        "buddy" => update(app, |s| s.buddy = !s.buddy),
        "break" => update(app, |s| s.break_remind = !s.break_remind),
        "feed" => send_command(app, "feed", 0),
        "snap" => send_command(app, "snapshot", 0),
        "glb" => send_command(app, "exportGlb", 0),
        "texts" => open_text_window(app),
        "obsdesk" => {
            let token = app.state::<AppState>().settings.lock().unwrap().obs_token.clone();
            obs::copy_to_clipboard(&format!("{}&only=desk", obs::url(&token)));
        }
        "webhook" => {
            let token = app.state::<AppState>().settings.lock().unwrap().obs_token.clone();
            obs::copy_to_clipboard(&obs::react_url(&token));
        }
        "update" => {
            let ready = app.state::<AppState>().update_ready.lock().unwrap().is_some();
            if ready {
                install_update(app.clone());
            } else {
                check_update(app.clone(), true);
            }
        }
        "autostart" => {
            autostart::set(!autostart::enabled());
            refresh_tray(app);
        }
        "obs" => {
            let token = app.state::<AppState>().settings.lock().unwrap().obs_token.clone();
            obs::copy_to_clipboard(&obs::url(&token));
        }
        "float" => update(app, |s| s.float_keys = !s.float_keys),
        "talk" => {
            update(app, |s| s.talk = !s.talk);
            sync_voice(app);
        }
        _ => {
            if let Some(v) = id.strip_prefix("char:") {
                let v = v.to_string();
                update(app, move |s| {
                    if s.character != v {
                        s.skin = skins_of(&v)[0].0.into();
                        s.character = v;
                    }
                });
            } else if let Some(v) = id.strip_prefix("pose:") {
                let v = v.to_string();
                update(app, move |s| s.pose = v);
            } else if let Some(v) = id.strip_prefix("kb:") {
                let v = v.to_string();
                update(app, move |s| s.keyboard = v);
            } else if let Some(v) = id.strip_prefix("mouse:") {
                let v = v.to_string();
                update(app, move |s| s.mouse = v);
            } else if let Some(v) = id.strip_prefix("expr:") {
                send_command(app, "expr", v.parse().unwrap_or(0));
            } else if let Some(v) = id.strip_prefix("bchar:") {
                let v = v.to_string();
                update(app, move |s| {
                    if s.buddy_character != v {
                        s.buddy_skin = skins_of(&v)[0].0.into();
                        s.buddy_character = v;
                    }
                    s.buddy = true;
                });
            } else if let Some(v) = id.strip_prefix("bskin:") {
                let v = v.to_string();
                update(app, move |s| s.buddy_skin = v);
            } else if let Some(v) = id.strip_prefix("hair:") {
                let v = v.to_string();
                update(app, move |s| s.hair = v);
            } else if let Some(v) = id.strip_prefix("camo:") {
                let v = v.to_string();
                update(app, move |s| s.camo = v);
            } else if let Some(name) = id.strip_prefix("psave:") {
                let name = name.to_string();
                update(app, move |s| {
                    let mut snap = s.clone();
                    snap.profiles = Default::default();
                    snap.obs_token = String::new();
                    snap.x = None;
                    snap.y = None;
                    (snap.buddy_x, snap.buddy_y) = (None, None);
                    if let Ok(v) = serde_json::to_value(&snap) {
                        s.profiles.insert(name, v);
                    }
                });
            } else if let Some(name) = id.strip_prefix("pload:") {
                let name = name.to_string();
                update(app, move |s| {
                    let Some(v) = s.profiles.get(&name).cloned() else { return };
                    let Ok(mut p) = serde_json::from_value::<Settings>(v) else { return };
                    p.profiles = std::mem::take(&mut s.profiles);
                    p.obs_token = std::mem::take(&mut s.obs_token);
                    (p.x, p.y) = (s.x, s.y); // posisi jendela tetap
                    (p.buddy_x, p.buddy_y) = (s.buddy_x, s.buddy_y);
                    *s = p;
                });
                sync_voice(app);
            } else if let Some(v) = id.strip_prefix("gender:") {
                let v = v.to_string();
                update(app, move |s| s.gender = v);
            } else if let Some(v) = id.strip_prefix("nvg:") {
                let v = v.to_string();
                update(app, move |s| s.nvg = v);
            } else if let Some(v) = id.strip_prefix("eyewear:") {
                let v = v.to_string();
                update(app, move |s| s.eyewear = v);
            } else if let Some(v) = id.strip_prefix("gloves:") {
                let v = v.to_string();
                update(app, move |s| s.gloves = v);
            } else if let Some(v) = id.strip_prefix("boots:") {
                let v = v.to_string();
                update(app, move |s| s.boots = v);
            } else if let Some(v) = id.strip_prefix("helm:") {
                let v = v.to_string();
                update(app, move |s| s.helm = v);
            } else if let Some(v) = id.strip_prefix("mask:") {
                let v = v.to_string();
                update(app, move |s| s.mask = v);
            } else if let Some(v) = id.strip_prefix("outfit:") {
                let v = v.to_string();
                update(app, move |s| s.outfit = v);
            } else if let Some(v) = id.strip_prefix("acc:") {
                let v = v.to_string();
                update(app, move |s| s.accessory = v);
            } else if let Some(v) = id.strip_prefix("tray:") {
                let v = v.to_string();
                update(app, move |s| s.tray = v);
            } else if let Some(v) = id.strip_prefix("skin:") {
                let v = v.to_string();
                update(app, move |s| s.skin = v);
            } else if let Some(v) = id.strip_prefix("scale:").and_then(|v| v.parse().ok()) {
                update(app, move |s| s.scale = v);
            } else if let Some(v) = id.strip_prefix("opacity:").and_then(|v| v.parse().ok()) {
                update(app, move |s| s.opacity = v);
            }
        }
    }
}

// ---------- Input global & layout keyboard ----------
/// Baca ulang layout bila layout jendela aktif berubah, lalu beri tahu UI agar label keyboard mini ikut berganti.
/// Nyalakan/matikan pendengar mikrofon sesuai pengaturan. Hanya volume + kode vokal yang dikirim ke UI.
fn sync_voice(app: &AppHandle) {
    let want = app.state::<AppState>().settings.lock().unwrap().talk;
    let state = app.state::<AppState>();
    let mut cur = state.voice.lock().unwrap();
    if want && cur.is_none() {
        let h = app.clone();
        match voice::start(move |level, vis| {
            let payload = (level, vis.code());
            obs::send("voice", &payload);
            let _ = h.emit("voice", payload);
        }) {
            Ok(v) => *cur = Some(v),
            Err(e) => {
                eprintln!("[voice] {e}");
                drop(cur);
                update(app, |s| s.talk = false); // gagal (mis. tidak ada mikrofon / akses ditolak Windows)
            }
        }
    } else if !want {
        *cur = None; // melepas mikrofon
    }
}

fn sync_layout(app: &AppHandle) {
    let id = layout::current_id();
    if id == 0 {
        return; // tidak ada jendela aktif (mis. desktop terkunci): pertahankan layout terakhir
    }
    let state = app.state::<AppState>();
    if state.layout.lock().unwrap().id == id {
        return;
    }
    let l = layout::read(id);
    let renamed = state.layout.lock().unwrap().name != l.name;
    *state.layout.lock().unwrap() = l.clone();
    let _ = app.emit("layout", &l);
    obs::send("layout", &l);
    if renamed {
        refresh_tray(app);
    }
}

fn start_input(app: AppHandle) {
    let (tx, rx) = mpsc::channel();
    input::start(tx);
    // Hook hanya mengirim data mentah; pemrosesan (layout, JSON, emit) di thread ini supaya hook tetap cepat.
    std::thread::spawn(move || {
        let mut last_move = Instant::now();
        let mut last_check = Instant::now();
        loop {
            let ev = match rx.recv_timeout(Duration::from_secs(1)) {
                Ok(ev) => ev,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    sync_layout(&app); // juga saat diam, mis. ganti layout lewat Win+Space
                    continue;
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            };
            let payload = match ev {
                input::Raw::Key { code, special, left, shift, down } => {
                    if down && last_check.elapsed() > Duration::from_millis(250) {
                        last_check = Instant::now();
                        sync_layout(&app);
                    }
                    let privacy = app.state::<AppState>().settings.lock().unwrap().privacy;
                    let side = if left { "left" } else { "right" };
                    // Mode privasi: hanya sisi tangan. Tombol tidak pernah disimpan.
                    let (code, label) = if privacy {
                        (None, None)
                    } else {
                        let label = match code {
                            Some(c) => app.state::<AppState>().layout.lock().unwrap().typed(c, shift),
                            None => special,
                        };
                        (code, Some(label.unwrap_or_else(|| "•".into())))
                    };
                    json!({ "type": "key", "side": side, "down": down, "code": code, "label": label })
                }
                input::Raw::Button { button, down } => json!({ "type": "button", "button": button, "down": down }),
                input::Raw::Wheel { dir } => json!({ "type": "wheel", "dir": dir }),
                input::Raw::Move { x, y } => {
                    if last_move.elapsed() < Duration::from_millis(30) {
                        continue;
                    }
                    last_move = Instant::now();
                    let st = app.state::<AppState>();
                    let g = *st.geom.lock().unwrap();
                    let b = *st.buddy_geom.lock().unwrap();
                    let scale = st.settings.lock().unwrap().scale;
                    let (nx, ny) = (((x - g.desk_x) / g.desk_w).clamp(0.0, 1.0), ((y - g.desk_y) / g.desk_h).clamp(0.0, 1.0));
                    // Pusat jendela lain relatif ke jendela ini (px CSS)
                    let peer = |ox: f64, oy: f64, from: (f64, f64, f64)| {
                        json!({ "x": (ox - from.0) / from.2 + BASE_W * scale / 2.0, "y": (oy - from.1) / from.2 + BASE_H * scale / 2.0 })
                    };
                    if let Some(b) = b {
                        let _ = app.emit_to("buddy", "input", json!({
                            "type": "move", "x": (x - b.0) / b.2, "y": (y - b.1) / b.2, "nx": nx, "ny": ny,
                            "peer": peer(g.x, g.y, b),
                        }));
                    }
                    // Posisi kursor relatif ke jendela (px CSS): untuk mata & deteksi klik-tembus. Tidak disimpan.
                    let mut p = json!({ "type": "move", "x": (x - g.x) / g.scale, "y": (y - g.y) / g.scale, "nx": nx, "ny": ny });
                    if let Some(b) = b {
                        p["peer"] = peer(b.0, b.1, (g.x, g.y, g.scale));
                    }
                    obs::send("input", &json!({ "type": "move", "x": p["x"], "y": p["y"], "nx": nx, "ny": ny }));
                    let _ = app.emit_to("main", "input", p);
                    continue;
                }
            };
            obs::send("input", &payload);
            let _ = app.emit_to("buddy", "input", payload.clone());
            let _ = app.emit_to("main", "input", payload);
        }
    });
}

fn refresh_geom(w: &WebviewWindow) {
    let (Ok(pos), Ok(scale)) = (w.outer_position(), w.scale_factor()) else { return };
    if w.label() == "buddy" {
        let state = w.state::<AppState>();
        *state.buddy_geom.lock().unwrap() = Some((pos.x as f64, pos.y as f64, scale));
        let mut s = state.settings.lock().unwrap();
        (s.buddy_x, s.buddy_y) = (Some(pos.x), Some(pos.y));
        return;
    }
    if w.label() != "main" {
        return;
    }
    // Batas desktop gabungan semua monitor (piksel fisik).
    let (mut x0, mut y0, mut x1, mut y1) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
    for m in w.available_monitors().unwrap_or_default() {
        let (p, s) = (m.position(), m.size());
        x0 = x0.min(p.x as f64);
        y0 = y0.min(p.y as f64);
        x1 = x1.max(p.x as f64 + s.width as f64);
        y1 = y1.max(p.y as f64 + s.height as f64);
    }
    if x1 <= x0 || y1 <= y0 {
        (x0, y0, x1, y1) = (0.0, 0.0, 1920.0, 1080.0);
    }
    let state = w.state::<AppState>();
    *state.geom.lock().unwrap() = Geom {
        x: pos.x as f64,
        y: pos.y as f64,
        scale,
        desk_x: x0,
        desk_y: y0,
        desk_w: x1 - x0,
        desk_h: y1 - y0,
    };
    let mut s = state.settings.lock().unwrap();
    s.x = Some(pos.x);
    s.y = Some(pos.y);
}

// ---------- Perintah dari UI ----------
#[tauri::command]
fn get_settings(state: tauri::State<AppState>) -> Settings {
    state.settings.lock().unwrap().clone()
}

/// Dikirim ke Browser Source OBS saat baru tersambung.
fn obs_initial(app: &AppHandle) -> Vec<(&'static str, serde_json::Value)> {
    let st = app.state::<AppState>();
    let s = st.settings.lock().unwrap().clone();
    let l = st.layout.lock().unwrap().clone();
    vec![
        ("settings", serde_json::to_value(&s).unwrap_or_default()),
        ("layout", serde_json::to_value(&l).unwrap_or_default()),
    ]
}

#[tauri::command]
fn get_layout(state: tauri::State<AppState>) -> layout::Layout {
    state.layout.lock().unwrap().clone()
}

/// UI memanggil ini saat kursor masuk/keluar dari badan karakter, agar area transparan tembus klik.
#[tauri::command]
fn set_ignore(window: WebviewWindow, state: tauri::State<AppState>, ignore: bool) {
    if !state.settings.lock().unwrap().locked {
        let _ = window.set_ignore_cursor_events(ignore);
    }
}

/// Log dari UI (error JS) ke stderr — membantu diagnosis.
#[tauri::command]
fn ui_log(msg: String) {
    eprintln!("[ui] {msg}");
}

#[tauri::command]
fn show_menu(app: AppHandle, window: WebviewWindow) {
    if let Ok(menu) = build_menu(&app) {
        let _ = window.popup_menu(&menu);
    }
}

fn main() {
    let shortcuts = tauri_plugin_global_shortcut::Builder::new()
        .with_shortcuts([
            "ctrl+alt+l", "ctrl+alt+p", "ctrl+alt+b", "ctrl+alt+0", "ctrl+alt+1", "ctrl+alt+2", "ctrl+alt+3", "ctrl+alt+4",
            "ctrl+alt+5", "ctrl+alt+6",
        ])
        .expect("shortcut tidak valid")
        .with_handler(|app, shortcut, event| {
            if event.state() != ShortcutState::Pressed {
                return;
            }
            if shortcut.matches(Modifiers::CONTROL | Modifiers::ALT, Code::KeyL) {
                update(app, |s| s.locked = !s.locked);
            } else if shortcut.matches(Modifiers::CONTROL | Modifiers::ALT, Code::KeyP) {
                update(app, |s| s.privacy = !s.privacy);
            } else if shortcut.matches(Modifiers::CONTROL | Modifiers::ALT, Code::KeyB) {
                update(app, |s| s.brb = !s.brb);
            } else {
                let digits = [Code::Digit0, Code::Digit1, Code::Digit2, Code::Digit3, Code::Digit4, Code::Digit5, Code::Digit6];
                if let Some(i) = digits.iter().position(|d| shortcut.matches(Modifiers::CONTROL | Modifiers::ALT, *d)) {
                    send_command(app, "expr", i as i64);
                }
            }
        })
        .build();

    let app = tauri::Builder::default()
        // Harus plugin pertama: peluncuran kedua langsung keluar (WebView2 tidak bisa berbagi folder data).
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = main_window(app) {
                let _ = w.show();
            }
        }))
        .plugin(shortcuts)
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![get_settings, get_layout, set_ignore, show_menu, ui_log, set_texts, save_export])
        .on_menu_event(|app, event| on_menu(app, event.id().as_ref()))
        .on_window_event(|window, event| {
            if matches!(event, WindowEvent::Moved(_) | WindowEvent::ScaleFactorChanged { .. }) {
                if let Some(w) = window.app_handle().get_webview_window(window.label()) {
                    refresh_geom(&w);
                }
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let s = load_settings(&handle);
            app.manage(AppState {
                voice: Mutex::new(None),
                settings: Mutex::new(s.clone()),
                geom: Mutex::new(Geom { x: 0.0, y: 0.0, scale: 1.0, desk_x: 0.0, desk_y: 0.0, desk_w: 1920.0, desk_h: 1080.0 }),
                buddy_geom: Mutex::new(None),
                update_ready: Mutex::new(None),
                layout: Mutex::new(layout::read(layout::current_id())),
            });
            save_settings(&handle); // simpan token OBS yang baru dibuat supaya link tetap sama

            let w = main_window(&handle).expect("jendela utama tidak ada");
            w.set_size(LogicalSize::new(BASE_W * s.scale, BASE_H * s.scale))?;
            match (s.x, s.y) {
                (Some(x), Some(y)) => w.set_position(PhysicalPosition::new(x, y))?,
                _ => reset_position(&handle),
            }
            keep_on_screen(&w);
            w.set_ignore_cursor_events(s.locked)?;
            refresh_geom(&w);
            w.show()?;
            sync_voice(&handle);
            sync_buddy(&handle, &s);
            // Cek pembaruan diam-diam setelah aplikasi siap
            {
                let h = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(15));
                    check_update(h, false);
                });
            }

            TrayIconBuilder::with_id("main")
                .icon(app.default_window_icon().cloned().expect("ikon tidak ada"))
                .tooltip("Mochi")
                .menu(&build_menu(&handle)?)
                .build(app)?;

            // Uji otomatis (hanya build debug): MOCHI_CYCLE=1 berganti karakter & aksesoris tiap 3 detik lewat jalur menu.
            #[cfg(debug_assertions)]
            if std::env::var("MOCHI_CYCLE").is_ok() {
                let h = handle.clone();
                std::thread::spawn(move || {
                    let steps = [
                        "char:lizard", "talk", "pose:sit", "kb:dark75", "mouse:gaming", "tray:deskmat", "char:bunny", "kb:retro75", "mouse:mini",
                        "tray:pastel", "pose:tray", "talk", "char:axolotl", "kb:slim", "mouse:slim", "tray:none", "char:hamster", "kb:pastel60",
                        "mouse:office", "tray:wood",
                    ];
                    for id in steps {
                        std::thread::sleep(Duration::from_secs(3));
                        eprintln!("[cycle] {id}");
                        let h2 = h.clone();
                        let _ = h.run_on_main_thread(move || on_menu(&h2, id));
                    }
                    eprintln!("[cycle] selesai");
                });
            }

            obs::start(handle.clone(), s.obs_token.clone(), obs_initial);
            start_input(handle);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("gagal menjalankan Mochi");

    app.run(|app, event| {
        if let RunEvent::Exit = event {
            save_settings(app);
        }
    });
}
