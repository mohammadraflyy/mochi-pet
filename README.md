# Mochi 🐹 — pet desktop 3D yang ikut mengetik

Pet desktop: hewan 3D kecil di pojok layar yang ikut menekan tombol yang kamu tekan, memegang mouse saat kamu memakai mouse, dan tertidur kalau ditinggal.

Setiap karakter **berdiri utuh** dengan gaya masing-masing (hamster & kelinci tegak, kadal kuda-kuda lebar dengan ekor panjang, axolotl melayang). Keyboard & mouse mini ada di nampan di depan perut, posisinya disesuaikan per karakter (`CHARS[..].stand` di `ui/main.js`).
**Ikut bicara** (klik kanan → *Ikut bicara (mikrofon)*, bawaan mati): mulut karakter bergerak mengikuti suaramu, kepala ikut mengangguk kecil. Hanya **tingkat volume** mikrofon yang dibaca (`src-tauri/src/voice.rs`); suara tidak direkam, disimpan, atau dikirim ke mana pun. Derau latar (kipas, AC) disaring otomatis. Saat aktif, Windows menampilkan ikon mikrofon di taskbar; matikan menu ini untuk melepas mikrofon. Jika mikrofon tidak ada atau akses ditolak (Pengaturan Windows → Privasi → Mikrofon → izinkan aplikasi desktop), menu otomatis mati lagi.

Posisi (klik kanan → **Posisi**):
- **Berdiri + nampan** (bawaan): karakter berdiri memegang nampan berisi keyboard & mouse setinggi perut.
- **Duduk di lantai**: duduk seperti kucing, keyboard & mouse di lantai, kaki depan turun ke tombol; saat memakai mouse badan condong ke arah mouse (makin jauh mouse, makin condong).

Keyboard & mouse menghadap karakter (sudut pandang karakter): tangan kiri karakter mengetik sisi kiri keyboard, tangan kanannya memegang mouse.

Aksesoris (klik kanan → **Aksesoris**), ukurannya mengikuti benda asli (1u = 19,05 mm, layout ANSI):
- **Keyboard**: Mekanik 60% Pastel · Mekanik 75% Gelap · Mekanik 75% Retro · Tipis (gaya laptop). Keycap mekanik meruncing seperti aslinya; Shift, Enter, Ctrl, panah, F1–F12 ikut menyala saat ditekan.
- **Mouse**: Standar (118×62×38 mm) · Gaming (126×66×41 mm, RGB & tombol samping) · Tipis (114×57×21 mm) · Mini/travel (98×55×33 mm).
- **Nampan**: Kayu (dengan bibir & pegangan) · Pastel · Desk mat · Tanpa nampan.

Pakaian (klik kanan → **Pakaian**), semua slot bisa dipadukan:
- **Kepala**: topi pesta, mahkota, pita, kacamata, headphone, helm taktis (shroud + mount NVG berengsel, tali dagu) dengan empat varian di *Jenis helm taktis*: high-cut balistik (rail ARC + headset) · bump karbon berventilasi · full-cut bersarung kain · klasik berjaring. NVG: binokular · monokular · 4 tabung · tanpa; *Turunkan NVG* untuk memakainya di depan mata.
- **Masker**: half mask (respirator) · balaclava · buff kamuflase. Dibentuk dari kepala tiap karakter; mulut & hidung tertutup selama dipakai.
- **Badan**: kaos bersablon · hoodie · jaket bomber · syal · seragam kamuflase · plate carrier · seragam + plate carrier.
- **Kamuflase** (helm, masker, seragam, vest): coyote · ranger green · hitam · multi-kamo · woodland.

Karakter: 🐹 Hamster · 🦎 Kadal · 🐰 Kelinci · 🩷 Axolotl (masing-masing dengan beberapa warna).

**Stack:** Rust + Tauri 2 (backend, hook input global Win32 low-level; `rdev` di macOS/Linux) · Three.js (render 3D toon-shaded) · model hamster dari Blender (glTF) · WebView2.

## Menjalankan

Prasyarat: Node.js, Rust (`rustup`), Visual Studio Build Tools (C++), dan WebView2 (bawaan Windows 10/11).

```bash
npm install
npm run dev      # mode pengembangan
npm run build    # installer .exe (NSIS) di src-tauri/target/release/bundle/nsis/
```

Model 3D (perlu Blender 4.5):

```bash
npm run model              # semua karakter -> ui/models/<karakter>.glb + tools/blender/<karakter>.blend
npm run model -- lizard    # satu karakter saja
```

Semua karakter dibangun dari satu script Python Blender (`SPECS` di `build_mochi.py`): bentuk badan, pipi, moncong, telinga/insang, mata, alis,
kumis, gigi, bintik, ekor, kaki depan, rig tulang `root → body → head`, dan shape key `CheekPuff`.
Untuk menambah karakter: tambah entri di `SPECS` (Python), di `CHARACTERS` (`src-tauri/src/main.rs`, untuk menu), dan di `CHARS` (`ui/main.js`, untuk warna).
Bisa juga buka `tools/blender/<karakter>.blend`, edit manual, lalu ekspor ke `ui/models/<karakter>.glb` (glTF Binary).
Nama objek & material dipakai oleh `ui/main.js` (mis. `EyeOpen_L`, `Ear_R`, `Tail`, `Paw`, material `fur`/`belly`/`limb`/`gill`), jadi pertahankan namanya.

Demo web (tanpa Rust, input hanya di halaman):

```bash
npm run vendor
node tools/serve.mjs        # buka http://localhost:8765
# pose uji: ?pose=typing|float|focus|startle|sleep|pat|look|yawn|groom|wave|daydream|lookAround  &at=0..1
#           &char=hamster|lizard|bunny|axolotl  &skin=...  &layout=azerty|qwertz  &swap=<karakter>  &freeze
# pakaian:  &acc=helmet &helm=fast|bump|mich|pasgt &nvg=bino|mono|quad|none &nvgdown=1 &nvgfold=0 &mask=half|balaclava|gaiter &eyewear=goggles|gogglesAmber|gogglesClear &gloves=tactical|black|fingerless &boots=combat|black &outfit=combat|fullkit|chestrig|softshell|carrier|tee|hoodie|jacket|scarf &camo=...
```

## Fitur

| Fitur | Cara |
|---|---|
| Pilih karakter: hamster, kadal, kelinci, axolotl (ekor bergoyang, insang melambai) | Menu → *Karakter* / *Warna* |
| Ikut mengetik: kaki kiri/kanan sesuai sisi tombol, tombol 3D turun & menyala | otomatis |
| Label keyboard mini mengikuti layout yang terdeteksi (QWERTY, AZERTY, QWERTZ, Dvorak, dll.), berganti otomatis saat layout diganti (Win+Space) | otomatis |
| Mouse mini bergerak di mousepad mengikuti posisi kursor di layar (semua monitor), kaki kanan ikut | otomatis |
| Floating keys: huruf yang diketik melayang naik seperti angka damage (Enter/Space/Backspace lebih besar, oranye) | Menu → *Floating keys* |
| Tombol mouse menyala saat klik, roda berputar saat scroll | otomatis |
| Mata mengikuti kursor + berkedip | Menu → *Mata ikuti kursor* |
| Tidur setelah 25 detik diam (zzz), bangun sambil geleng kepala | otomatis |
| Dielus: tahan klik di kepala → mata ^ ^, pipi mengembung & merona, alis naik, telinga berkedut | klik kiri tahan |
| Kepala menoleh & mengangguk mengikuti kursor; badan condong ke sisi tangan yang mengetik | otomatis |
| Ekspresi: fokus saat mengetik cepat (alis menukik, pipi mengembung, keringat), "oops" saat Backspace, lompat kecil saat Enter, kaget saat dibangunkan | otomatis |
| Aksi spontan saat diam: menguap + peregangan, cuci muka, menoleh ke sana-sini, melamun | otomatis |
| Melambai saat kursor mendekat | otomatis |
| Tidur: kepala menunduk, telinga layu, pipi kembang-kempis, gelembung ingus | otomatis |
| Geser posisi (drag native) | seret badan/nampan keyboard |
| Menu: karakter, warna, ukuran, opacity, dll. | klik kanan karakter / ikon tray |
| Kunci / klik tembus | `Ctrl+Alt+L` |
| Mode privasi (hanya tahu kiri/kanan) | `Ctrl+Alt+P` |
| Green screen untuk OBS | Menu |

Area transparan tembus klik: backend mengirim posisi kursor, UI melakukan raycast ke model 3D, lalu mengaktifkan/mematikan `set_ignore_cursor_events`.

## Struktur

```
src-tauri/src/main.rs     backend Rust: jendela, tray/menu, karakter, shortcut, pengaturan, single-instance
src-tauri/src/input.rs    hook keyboard/mouse global (Win32 WH_*_LL; rdev di OS lain)
src-tauri/src/layout.rs   deteksi layout keyboard aktif -> label tiap tombol fisik
src-tauri/tauri.conf.json konfigurasi jendela transparan & bundle
ui/index.html             halaman + import map Three.js
ui/main.js                scene 3D, animasi, lengan rubber-hose, floating keys, raycast klik-tembus, demo web
ui/models/*.glb           model karakter hasil ekspor Blender
tools/blender/            script pembangun model + file .blend
tools/build-model.mjs     menjalankan Blender headless (npm run model)
tools/vendor.mjs          salin Three.js ke ui/vendor
tools/make-icon.mjs       generator ikon sumber (lalu `npm run icon`)
tools/serve.mjs           server statis untuk demo/uji visual
```

## Privasi

Hook hanya membaca kode posisi tombol (scancode) dan tidak mengubah status keyboard, jadi dead key (´ ^ ¨) di aplikasi lain tetap normal. Nama tombol hanya dikirim ke UI selama tombol ditekan, untuk menyalakan tombol di gambar. Tidak disimpan, tidak dicatat, tidak dikirim ke internet (aplikasi ini tidak punya koneksi jaringan). Posisi kursor hanya dipakai untuk mata, mouse mini & deteksi klik-tembus. Floating keys hanya ada di layar ~1 detik dan mati di mode privasi. Yang disimpan hanya `settings.json` di `%APPDATA%\com.mochipet.app\`.

## Langkah berikutnya

- Code signing installer Windows (hindari peringatan SmartScreen)
- Sistem lisensi (license key Lemon Squeezy / Paddle)
- Lengan ber-rig (IK) dari Blender, lebih banyak shape key (mulut senyum/cemberut)
- Pose tambahan: melamun, peregangan, makan biji bunga matahari
