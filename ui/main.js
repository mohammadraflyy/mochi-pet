// Mochi — UI 3D (Three.js). Karakter dari Blender (models/<karakter>.glb), meja & keyboard prosedural.
// Berjalan di dalam Tauri; tanpa Tauri jadi demo web (ketik di halaman) dan mendukung
// ?pose=typing|sleep|pat|look|float &char=... &skin=... &layout=azerty untuk uji visual.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';

const TAURI = window.__TAURI__;
const invoke = (cmd, args) => (TAURI ? TAURI.core.invoke(cmd, args) : Promise.resolve(null));
const params = new URLSearchParams(location.search);
// Jendela teman (Mochi kedua): karakter & warna sendiri, tanpa aksesori; posisi jendela lain dikirim lewat input "peer"
const BUDDY = !!TAURI && TAURI.window.getCurrentWindow().label === 'buddy';
const DESK_ONLY = params.get('only') === 'desk'; // OBS: overlay keyboard & mouse saja (tanpa karakter)
const FREEZE = !TAURI && params.has('freeze');
const TEST_MOUTH = !TAURI && params.has('mouth') ? Number(params.get('mouth')) : null;
const TEST_SMILE = !TAURI && params.has('smile') ? Number(params.get('smile')) : null; // demo: &smile=0..1
if (TAURI) {
  window.addEventListener('error', (e) => invoke('ui_log', { msg: `${e.message} @${e.filename}:${e.lineno}` }));
  window.addEventListener('unhandledrejection', (e) => invoke('ui_log', { msg: `promise: ${e.reason?.stack || e.reason}` }));
} // uji visual: floating keys & ekspresi kaget dibekukan

// ---------- Renderer, kamera, cahaya ----------
const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: !TAURI });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5)); // >1.5 hampir tak terlihat bedanya, beban GPU naik ~2x
renderer.setClearColor(0x000000, 0);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap; // PCF + shadow.radius: tepi lembut, lebih ringan dari PCFSoft

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(27, 1, 0.1, 50);
camera.position.set(0.05, 5.4, 9.5);
camera.lookAt(0.05, 1.12, 0.75);

scene.add(new THREE.HemisphereLight(0xfff6ea, 0x8a7a6a, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.set(-3, 6, 5);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, { left: -4, right: 4, top: 4, bottom: -2, near: 1, far: 20 });
sun.shadow.radius = 4;
sun.shadow.bias = -0.002;
sun.shadow.normalBias = 0.02; // cegah garis-garis bayangan (shadow acne) di lapisan perut yang menempel badan
scene.add(sun);

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

// ---------- Material toon + outline ----------
const gradient = new THREE.DataTexture(new Uint8Array([110, 110, 110, 255, 190, 190, 190, 255, 255, 255, 255, 255]), 3, 1);
gradient.minFilter = gradient.magFilter = THREE.NearestFilter;
gradient.needsUpdate = true;
const toon = (color, extra = {}) => new THREE.MeshToonMaterial({ color, gradientMap: gradient, ...extra });
const basic = (color, extra = {}) => new THREE.MeshBasicMaterial({ color, ...extra });
const LINE = 0x3a2a1e;
const outlineScaled = basic(LINE, { side: THREE.BackSide });

/** Outline "inverted hull" yang mendorong verteks sepanjang normal: tebal konstan, cocok untuk model glTF. */
const outlineCache = new Map();
function outlineMat(thickness) {
  if (!outlineCache.has(thickness)) {
    const m = basic(LINE, { side: THREE.BackSide });
    m.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>\ntransformed += normalize(normal) * ${thickness.toFixed(4)};`);
    };
    m.customProgramCacheKey = () => `outline-${thickness}`;
    outlineCache.set(thickness, m);
  }
  return outlineCache.get(thickness);
}

const M = {
  fur: toon(0xf2a83c), belly: toon(0xfff1d8), ear: toon(0xf2a83c), earIn: toon(0xf6b3a6), limb: toon(0xf2a83c),
  eye: basic(0x22180f), shine: basic(0xffffff), nose: toon(0xe9767a), pad: toon(0xf6b3a6),
  cheek: basic(0xff9d8f, { transparent: true, opacity: 0.45, depthWrite: false }),
  brow: toon(0x9a5a1e), mouthIn: basic(0x7a2e2e), tooth: toon(0xffffff), spot: toon(0x7a4a2a), gill: toon(0xe8608a),
  hair: toon(0x3b2a20), shoe: toon(0x3a3f4a), pants: toon(0x4a5a78),
  desk: toon(0xc99a6b), kb: toon(0xf1ece3), mouse: toon(0xf3efe8), mpad: toon(0x6f8fae), wheel: toon(0x7d7468),
};

// ---------- Karakter & warna ----------
// Model: models/<id>.glb (tools/blender/build_mochi.py). Warna yang tidak disebut memakai DEFAULT_SKIN.
// earAxis/earSway: arah & goyangan terus-menerus telinga (insang axolotl bergoyang pelan).
/** Model yang dimuat: manusia punya varian perempuan (human_f) dengan rambut panjang & bulu mata. */
const modelIdOf = (s) => (s.character === 'human' && s.gender === 'female' ? 'human_f' : s.character || 'hamster');
const DEFAULT_SKIN = { earIn: 0xf6b3a6, pad: 0xf6b3a6, nose: 0xe9767a, cheek: 0xff9d8f, spot: 0x7a4a2a, gill: 0xe8608a };
const two = (fur, belly, extra = {}) => ({ fur, belly, ear: fur, limb: fur, ...extra });
const CHARS = {
  // stand: cara berdiri per karakter. tray* = posisi nampan, s* = bahu, face = tinggi wajah, float = melayang.
  hamster: { stand: { tray: { trayY: 0.74, trayZ: 1.5, sx: 0.58, sy: 0.95, sz: 0.5, face: 1.38 }, sit: { trayZ: 1.6, sx: 0.5, sy: 0.88, sz: 0.62, face: 1.38 } }, skins: {
    golden: two(0xcd8c4e, 0xfff4e4, { earIn: 0xf4a6a6 }),
    snow: two(0xfbf8f2, 0xffffff, { earIn: 0xf7c1c6 }),
    gray: two(0xa7a39c, 0xf2eee6, { earIn: 0xe8b4ad }),
    panda: two(0xfbf8f2, 0xffffff, { ear: 0x2b2b2b, earIn: 0x555555, limb: 0x2b2b2b, brow: 0x2b2b2b }),
    cinnamon: two(0xb8693a, 0xf6dcc2, { earIn: 0xf0a99a }),
    mint: two(0x9fe0c8, 0xeffff8, { earIn: 0xffb8c8 }),
  } },
  lizard: {
    acc: { hatZ: 0.14, phoneZ: -0.05, helmEyes: true, plateScale: 1.5, plateDy: -0.06 }, /* topi di moncong depan mata: mata menonjol menutupi puncak kepala */ tailWag: 0.1, arm: 0.075, stand: { tray: { trayY: 0.92, trayZ: 1.15, sx: 0.34, sy: 1.25, sz: 0.25, face: 1.95 }, sit: { trayZ: 1.4, sx: 0.32, sy: 1.12, sz: 0.4, face: 1.95, pitch: 0.06 } }, skins: {
    green: two(0x86c27e, 0xc6e4b2, { pad: 0x97cf8c }),
    teal: two(0x4fb8a8, 0xc2efe4, { pad: 0x74cfc0 }),
    orange: two(0xf0964a, 0xffe2b8, { pad: 0xf7b070 }),
    purple: two(0xa088dc, 0xe2d8ff, { pad: 0xb8a4ec }),
  } },
  bunny: { stand: { tray: { trayY: 0.72, trayZ: 1.5, sx: 0.58, sy: 0.92, sz: 0.5, face: 1.4 }, sit: { trayZ: 1.58, sx: 0.5, sy: 0.85, sz: 0.6, face: 1.4 } }, skins: {
    snow: two(0xffffff, 0xfff8f8, { earIn: 0xf7a8b8 }),
    cream: two(0xf3e2c4, 0xffffff, { earIn: 0xf7b8c0 }),
    choco: two(0x8a5a3c, 0xf3dfc8, { earIn: 0xe8a8a0 }),
    sakura: two(0xffd1df, 0xffffff, { earIn: 0xff9fb8, nose: 0xff6f9c }),
  } },
  cat: { stand: { tray: { trayY: 0.74, trayZ: 1.5, sx: 0.56, sy: 0.95, sz: 0.5, face: 1.38 }, sit: { trayZ: 1.6, sx: 0.5, sy: 0.88, sz: 0.62, face: 1.38 } }, tailWag: 0.14, skins: {
    orange: two(0xf0a45a, 0xfff2e2, { earIn: 0xf6b0a6 }),
    tuxedo: two(0x34343a, 0xf7f5f2, { earIn: 0xd49aa2, brow: 0x1e1e22 }),
    white: two(0xfbf8f2, 0xffffff, { earIn: 0xf7b8c0 }),
    gray: two(0x9a9ca6, 0xeceef2, { earIn: 0xe6b0b6 }),
    siamese: two(0xf3e6d0, 0xfff8ee, { ear: 0x5a4032, earIn: 0x8a6a5a, limb: 0x5a4032 }),
  } },
  // Monyet: wajah & perut terang (belly), telapak tangan/kaki & telinga dalam = kulit (pad/earIn)
  monkey: { acc: { plateScale: 1.1 }, tailWag: 0.12, stand: { tray: { trayY: 0.74, trayZ: 1.5, sx: 0.56, sy: 0.95, sz: 0.5, face: 1.38 }, sit: { trayZ: 1.6, sx: 0.5, sy: 0.88, sz: 0.62, face: 1.38 } }, skins: {
    brown: two(0x9c6438, 0xf2d9b8, { pad: 0xe8c3a0, earIn: 0xe6b893, nose: 0x6b4026, brow: 0x5a3520 }),
    golden: two(0xd9953f, 0xfbe6c4, { pad: 0xf0cfa4, earIn: 0xf0c49a, nose: 0x8a5a2a, brow: 0x8a5a2a }),
    gray: two(0x8b857d, 0xeee4d6, { pad: 0xe6cdb8, earIn: 0xe3c2ad, nose: 0x5a524a, brow: 0x4a443e }),
    dark: two(0x3d322b, 0xe9cfb0, { pad: 0xdcb898, earIn: 0xd8b090, nose: 0x2a221d, brow: 0x1e1814 }),
    pink: two(0xf0a6b8, 0xfff0f2, { pad: 0xffd3dc, earIn: 0xffc4d0, nose: 0xc96a80, brow: 0xc96a80 }),
  } },
  // Manusia chibi: kulit = fur/ear/pad (tangan), kemeja = belly + limb (lengan baju), rambut, celana, sepatu.
  human: {
    acc: { plateScale: 1.2 },
    stand: { tray: { trayY: 0.74, trayZ: 1.2, sx: 0.55, sy: 0.92, sz: 0.3, face: 1.48 }, sit: { trayZ: 1.4, sx: 0.5, sy: 0.86, sz: 0.42, face: 1.48 } },
    skins: {
      casual: { fur: 0xf6cfae, ear: 0xf6cfae, pad: 0xf6cfae, earIn: 0xe9a98e, nose: 0xd99a80, hair: 0x3b2a20, brow: 0x3b2a20, belly: 0xf3efe6, limb: 0xf3efe6, pants: 0x4a5a78, shoe: 0x3a3f4a, cheek: 0xff9d8f },
      sawo: { fur: 0xd9a074, ear: 0xd9a074, pad: 0xd9a074, earIn: 0xc0805a, nose: 0xb97d58, hair: 0x1f1a17, brow: 0x1f1a17, belly: 0x6f8f5e, limb: 0x6f8f5e, pants: 0x3b3f46, shoe: 0x2a2c31, cheek: 0xf08a78 },
      gelap: { fur: 0x8d5a3b, ear: 0x8d5a3b, pad: 0x8d5a3b, earIn: 0x6f4329, nose: 0x6f4329, hair: 0x15110f, brow: 0x15110f, belly: 0xe7c14a, limb: 0xe7c14a, pants: 0x2f3a52, shoe: 0xf1efe9, cheek: 0xd9776a },
      pirang: { fur: 0xf7dcc4, ear: 0xf7dcc4, pad: 0xf7dcc4, earIn: 0xeab09a, nose: 0xe0a58c, hair: 0xe6c06a, brow: 0xb88c3c, belly: 0x8fb3d9, limb: 0x8fb3d9, pants: 0x55607a, shoe: 0x7a5a3c, cheek: 0xff9d8f },
      jahe: { fur: 0xf5cfb0, ear: 0xf5cfb0, pad: 0xf5cfb0, earIn: 0xe9a98e, nose: 0xdb9c80, hair: 0xc2602e, brow: 0x9c4a22, belly: 0x3a4f6e, limb: 0x3a4f6e, pants: 0x6b5a48, shoe: 0x2a2c31, cheek: 0xff9d8f },
    },
  },
  axolotl: { acc: { plateScale: 1.25 }, restBrows: true, tailWag: 0.18, stand: { tray: { trayY: 0.68, trayZ: 1.38, sx: 0.48, sy: 0.62, sz: 0.35, face: 1.2, float: 0.32 }, sit: { trayZ: 1.5, sx: 0.46, sy: 0.6, sz: 0.45, face: 1.2, float: 0.1, pitch: 0.05 } }, earAxis: 'z', earSway: 0.1, skins: {
    pink: two(0xf6c8cb, 0xfbe2e2, { gill: 0xf0a0aa, cheek: 0xf59aa6, pad: 0xf3b8bd }),
    gold: two(0xffe08a, 0xfff3c4, { gill: 0xff9a6a, cheek: 0xff9a7a, pad: 0xffc890 }),
    wild: two(0x8c8a78, 0xc9c6ae, { gill: 0xb0607a, cheek: 0xd08a8a, pad: 0xb8b49a }),
    blue: two(0x9fc4f2, 0xe2eeff, { gill: 0x6a8fe0, cheek: 0xb08ae0, pad: 0xc0d8ff }),
  } },
};
CHARS.human_f = CHARS.human; // varian perempuan: bentuk badan, warna, aksesori sama
function applySkin(charId, skinId) {
  const skins = (CHARS[charId] || CHARS.hamster).skins;
  const s = { ...DEFAULT_SKIN, ...(skins[skinId] || Object.values(skins)[0]) };
  for (const k of Object.keys(s)) if (M[k]) M[k].color.setHex(s[k]);
  if (!s.brow) M.brow.color.setHex(s.fur).multiplyScalar(0.55); // alis/lubang hidung = bulu lebih gelap
  const sleeve = String(charId).startsWith('human') && OUTFIT_SLEEVE[state.settings?.outfit];
  if (sleeve) M.limb.color.setHex(sleeve);
}

const solids = []; // mesh statis yang bisa diklik (sisanya tembus klik)
let charSolids = []; // mesh karakter yang bisa diklik (diganti saat ganti karakter)
function mesh(geo, mat, { outline = 0, shadow = true, parent = scene, solid = true } = {}) {
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = shadow;
  m.receiveShadow = true;
  if (outline) {
    const o = new THREE.Mesh(geo, outlineScaled);
    o.scale.setScalar(1 + outline);
    m.add(o);
  }
  parent.add(m);
  if (solid) solids.push(m);
  return m;
}
const sphere = new THREE.SphereGeometry(1, 48, 32);

// ---------- Lantai (bayangan saja) ----------
const ground = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), new THREE.ShadowMaterial({ opacity: 0.2 }));
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

// ---------- Aksesoris: nampan, keyboard, mouse (proporsi benda asli) ----------
// 1u = 19,05 mm = jarak antar tombol keyboard. Semua dibangun di "trayIn" (koordinat nampan); nampan lalu
// diperkecil agar muat, dimiringkan ke kamera & diposisikan per karakter (CHARS[..].stand).
const U = 0.262;
const MM = U / 19.05;
const tray = new THREE.Group();
scene.add(tray);
const trayIn = new THREE.Group();
trayIn.rotation.y = Math.PI; // sudut pandang karakter: keyboard & mouse menghadap karakter (terbalik bagi penonton)
tray.add(trayIn);
/** Arah x di layar untuk tangan karakter: tangan kiri karakter (tombol sisi kiri) tampak di kanan layar. */
const screenX = (side) => (side === 'left' ? 1 : -1);
let desk = null;
let deskW = 7;
const keys = {};
const KB = { top: 0.3 }; // tinggi permukaan keycap (koordinat nampan)
const PAD = { x: 0, z: 0, w: 1, d: 1 };
const mouseGroup = new THREE.Group();
const mouseTarget = new THREE.Vector3();
const MOUSE_GRIP = new THREE.Vector3(); // posisi kaki relatif ke mouse (koordinat nampan)
const MOUSE_SIZE = { w: 0.8, l: 1.6 };
let wheel = new THREE.Object3D();
const btn = {};

const k1 = (codes) => codes.map((c) => [c, 1]);
const NUM_ROW = ['Backquote', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0', 'Minus', 'Equal'];
const Q_ROW = ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP', 'BracketLeft', 'BracketRight'];
const A_ROW = ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Quote'];
const Z_ROW = ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'Period', 'Slash'];
const F_ROW = Array.from({ length: 12 }, (_, i) => `F${i + 1}`);
// Baris: [kode, lebar (u), { h: tinggi (u), dz: geser (u), back: tumpuk di posisi tombol sebelumnya }] — ANSI standar.
const MAIN4 = [
  [...k1(NUM_ROW), ['Backspace', 2]],
  [['Tab', 1.5], ...k1(Q_ROW), ['Backslash', 1.5]],
  [['CapsLock', 1.75], ...k1(A_ROW), ['Enter', 2.25]],
  [['ShiftLeft', 2.25], ...k1(Z_ROW), ['ShiftRight', 2.75]],
];
const LAYOUT60 = [...MAIN4, [['ControlLeft', 1.25], ['MetaLeft', 1.25], ['AltLeft', 1.25], ['Space', 6.25], ['AltRight', 1.25], ['MetaRight', 1.25], ['ContextMenu', 1.25], ['ControlRight', 1.25]]];
const LAYOUT75 = [
  { gap: 0.25, keys: [['Escape', 1], ...k1(F_ROW), ['PrintScreen', 1], ['Insert', 1], ['Delete', 1]] },
  [...MAIN4[0], ['Home', 1]],
  [...MAIN4[1], ['PageUp', 1]],
  [...MAIN4[2], ['PageDown', 1]],
  [['ShiftLeft', 2.25], ...k1(Z_ROW), ['ShiftRight', 1.75], ['ArrowUp', 1], ['End', 1]],
  [['ControlLeft', 1.25], ['MetaLeft', 1.25], ['AltLeft', 1.25], ['Space', 6.25], ['AltRight', 1], ['Fn', 1], ['ControlRight', 1], ['ArrowLeft', 1], ['ArrowDown', 1], ['ArrowRight', 1]],
];
const LAYOUT_SLIM = [
  { h: 0.55, keys: [['Escape', 1.5], ...k1(F_ROW), ['Delete', 1.5]] },
  ...MAIN4,
  [['ControlLeft', 1.25], ['MetaLeft', 1.25], ['AltLeft', 1.25], ['Space', 5.75], ['AltRight', 1.25], ['ControlRight', 1.25],
    ['ArrowLeft', 1], ['ArrowUp', 1, { h: 0.5, dz: -0.25 }], ['ArrowDown', 1, { h: 0.5, dz: 0.25, back: true }], ['ArrowRight', 1]],
];
const FIXED_LEGEND = {
  Backspace: '⌫', Tab: '⇥', CapsLock: 'Caps', Enter: '↵', ShiftLeft: '⇧', ShiftRight: '⇧', ControlLeft: 'Ctrl', ControlRight: 'Ctrl',
  MetaLeft: '⊞', MetaRight: '⊞', AltLeft: 'Alt', AltRight: 'Alt', ContextMenu: '☰', Fn: 'Fn', Escape: 'Esc', PrintScreen: 'Prt',
  Insert: 'Ins', Delete: 'Del', Home: 'Home', End: 'End', PageUp: 'PgUp', PageDown: 'PgDn', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
};
for (const f of F_ROW) FIXED_LEGEND[f] = f;
const ALPHA = new Set([...NUM_ROW, ...Q_ROW, ...A_ROW, ...Z_ROW, 'Backslash', 'Space']);
const PUNCT = { Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/' };
const QWERTY = {};
for (const c of [...NUM_ROW, ...Q_ROW, ...A_ROW, ...Z_ROW, 'Backslash']) QWERTY[c] = PUNCT[c] || c.replace(/^(Key|Digit)/, '');

// Pilihan (id sama dengan menu di src-tauri/src/main.rs). Item pertama = bawaan.
const KEYBOARDS = {
  pastel60: { rows: LAYOUT60, style: 'mech', case: 0xf7d6e2, plate: 0xe2b4c6, alpha: 0xfffaf3, mod: 0xd8c8f2, ink: '#7a5a6a', accent: { Enter: 0xff9fbd, Space: 0xfffaf3 } },
  dark75: { rows: LAYOUT75, style: 'mech', case: 0x3a3f4a, plate: 0x24272e, alpha: 0x5d6372, mod: 0x444955, ink: '#eef0f4', accent: { Escape: 0xf08a4b, Enter: 0xf08a4b } },
  retro75: { rows: LAYOUT75, style: 'mech', case: 0xdcd2b8, plate: 0x8b857a, alpha: 0xf2ead4, mod: 0x9e988c, ink: '#3c3830', inkMod: '#f6f1e4', accent: { Escape: 0xd9534f } },
  slim: { rows: LAYOUT_SLIM, style: 'slim', case: 0xd5d8de, alpha: 0xfcfcfd, mod: 0xfcfcfd, ink: '#4a4d55' },
};
// Ukuran mouse dalam mm (panjang, lebar, tinggi); peak = letak punuk (-1 depan .. 1 belakang).
const MICE = {
  office: { L: 118, W: 62, H: 38, peak: 0.3, waist: 0.05, front: 0.84, color: 0xf3f1ec, wheel: 0x6f7380, line: true },
  gaming: { L: 126, W: 66, H: 41, peak: 0.2, waist: 0.12, front: 0.9, color: 0x2e3138, wheel: 0x1f2126, line: true, rgb: 0x55e0c8, side: 0x3d414a },
  slim: { L: 114, W: 57, H: 21, peak: 0.05, waist: 0, front: 0.93, color: 0xfafafa, wheel: null, line: false },
  mini: { L: 98, W: 55, H: 33, peak: 0.3, waist: 0.04, front: 0.86, color: 0xffc9d6, wheel: 0xffffff, line: true },
};
const TRAYS = {
  wood: { board: 0xc99a6b, rim: 0xb5865a, pad: 0x6f8fae },
  pastel: { board: 0xf6c9d6, pad: 0xfff4f8 },
  deskmat: { mat: 0x4f566a, pad: null },
  none: { pad: 0x6f8fae },
};

function addOutline(m, t) {
  m.add(new THREE.Mesh(m.geometry, outlineMat(t)));
  return m;
}
const geoCache = new Map();
function cached(id, make) {
  if (!geoCache.has(id)) geoCache.set(id, make());
  return geoCache.get(id);
}
/** Keycap: mekanik = meruncing ke atas (alas ~18 mm, atas ~13 mm untuk 1u); tipis = chiclet datar. */
function keycapGeo(w, h, slim) {
  return cached(`cap|${w}|${h}|${slim}`, () => {
    if (slim) return new RoundedBoxGeometry(w * U - 3.2 * MM, 2.4 * MM, h * U - 3.2 * MM, 2, 1 * MM);
    const bw = w * U - 0.9 * MM, bd = h * U - 0.9 * MM, ch = 9 * MM, inset = 2.6 * MM;
    const g = new RoundedBoxGeometry(bw, ch, bd, 2, 1.6 * MM);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const t = (p.getY(i) + ch / 2) / ch;
      p.setX(i, p.getX(i) * (1 - (inset * t) / (bw / 2)));
      p.setZ(i, p.getZ(i) * (1 - (inset * t) / (bd / 2)));
    }
    return g;
  });
}

const legendCache = new Map();
function legendTexture(text, aspect, ink) {
  const id = `${text}|${aspect.toFixed(2)}|${ink}`;
  if (!legendCache.has(id)) {
    const c = document.createElement('canvas');
    c.width = Math.round(64 * Math.min(aspect, 4));
    c.height = 64;
    const g = c.getContext('2d');
    g.font = `800 ${text.length > 3 ? 19 : text.length > 1 ? 25 : 40}px "Segoe UI", system-ui, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = ink;
    g.fillText(text, c.width / 2, 35);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    legendCache.set(id, t);
  }
  return legendCache.get(id);
}
let layoutLegends = QWERTY;
/** Terapkan label layout: { KeyQ: 'A', Digit1: '1', ... }. Tombol khusus (Shift, Enter, ...) memakai label tetap. */
function setLegends(legends = layoutLegends) {
  layoutLegends = legends;
  for (const [code, k] of Object.entries(keys)) {
    const text = FIXED_LEGEND[code] || (legends[code] || '').slice(0, 2);
    k.legend.visible = !!text;
    if (text) k.legend.material.map = legendTexture(text, k.aspect, k.ink);
    k.legend.material.needsUpdate = true;
  }
}

function buildKeyboard(kb, group) {
  const slim = kb.style === 'slim';
  const rows = kb.rows.map((r) => (Array.isArray(r) ? { keys: r } : r));
  const widthU = Math.max(...rows.map((r) => r.keys.reduce((s, [, w, o]) => s + (o?.back ? 0 : w), 0)));
  const depthU = rows.reduce((s, r) => s + (r.h || 1) + (r.gap || 0), 0);
  const bezel = (slim ? 5 : 7) * MM;
  const W = widthU * U + 2 * bezel, D = depthU * U + 2 * bezel;
  const caseH = (slim ? 6 : 15) * MM;
  const body = mesh(new RoundedBoxGeometry(W, caseH, D, 3, (slim ? 2 : 4) * MM), toon(kb.case), { parent: group, shadow: false });
  body.position.y = caseH / 2;
  addOutline(body, 0.02);
  if (!slim) { // pelat di bawah keycap, tampak di sela-sela tombol
    const plate = mesh(new THREE.BoxGeometry(widthU * U, 1 * MM, depthU * U), toon(kb.plate), { parent: group, shadow: false, solid: false });
    plate.position.y = caseH + 0.5 * MM;
  }
  const capH = slim ? 2.4 * MM : 9 * MM;
  const baseY = caseH + (slim ? 0 : 3 * MM); // keycap mekanik duduk di atas switch
  KB.top = baseY + capH;
  let z = -D / 2 + bezel;
  for (const r of rows) {
    const rh = r.h || 1;
    let x = -W / 2 + bezel;
    for (const [code, w, o = {}] of r.keys) {
      const h = o.h || rh;
      if (o.back) x -= w * U;
      const cx = x + (w * U) / 2, cz = z + (rh * U) / 2 + (o.dz || 0) * U;
      const alpha = ALPHA.has(code);
      const base = kb.accent?.[code] ?? (alpha ? kb.alpha : kb.mod);
      const mat = toon(base);
      const km = mesh(keycapGeo(w, h, slim), mat, { parent: group, shadow: false });
      const y0 = baseY + capH / 2;
      km.position.set(cx, y0, cz);
      const topW = w * U - (slim ? 3.2 : 6.1) * MM, topD = h * U - (slim ? 3.2 : 6.1) * MM;
      const legend = new THREE.Mesh(cached(`lg|${topW.toFixed(4)}|${topD.toFixed(4)}`, () => new THREE.PlaneGeometry(topW * 0.9, topD * 0.9)),
        basic(0xffffff, { transparent: true, depthWrite: false }));
      legend.rotation.x = -Math.PI / 2;
      legend.position.y = capH / 2 + 0.3 * MM;
      legend.visible = false;
      km.add(legend);
      keys[code] = {
        mesh: km, mat, legend, base, x: group.position.x + cx, z: group.position.z + cz, y0, travel: (slim ? 1.2 : 3.5) * MM,
        ink: !alpha && kb.inkMod ? kb.inkMod : kb.ink, aspect: topW / topD, lit: 0, down: false,
      };
      x += w * U;
    }
    z += (rh + (r.gap || 0)) * U;
  }
  return { W, D };
}

/** Bentuk mouse: tapak bulat-telur (depan sedikit lebih sempit), punuk di belakang, alas datar. Depan = -z. */
function mouseShape(m) {
  const L = m.L * MM, W = m.W * MM, H = m.H * MM;
  const halfW = (s) => (W / 2) * Math.cbrt(Math.max(0, 1 - Math.abs(s) ** 3))
    * (m.front + ((1 - m.front) * (s + 1)) / 2) * (1 - m.waist * Math.exp(-(((s + 0.05) / 0.3) ** 2)));
  const hump = (s) => {
    const d = (s - m.peak) / (s > m.peak ? 1 - m.peak : 1 + m.peak);
    return 0.3 + 0.7 * Math.sqrt(Math.max(0, 1 - d * d));
  };
  const topY = (s, cx) => 2 * MM + (H - 2 * MM) * hump(s) * Math.pow(Math.max(0, 1 - cx * cx), 0.32);
  return { L, W, H, halfW, topY };
}
function buildMouse(m) {
  const sh = mouseShape(m);
  const g = new THREE.SphereGeometry(1, 48, 32);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const s = THREE.MathUtils.clamp(p.getZ(i), -1, 1);
    const r = Math.sqrt(Math.max(1e-9, 1 - s * s));
    const cx = THREE.MathUtils.clamp(p.getX(i) / r, -1, 1), cy = p.getY(i) / r;
    const y = cy >= 0 ? sh.topY(s, cx) : 2 * MM * (1 + cy);
    p.setXYZ(i, sh.halfW(s) * cx, y, (s * sh.L) / 2);
  }
  g.computeVertexNormals();
  const body = mesh(g, toon(m.color), { parent: mouseGroup, shadow: false });
  addOutline(body, 0.02);
  const at = (cx, s, lift = 0.3 * MM) => new THREE.Vector3(sh.halfW(s) * cx, sh.topY(s, cx) + lift, (s * sh.L) / 2);
  const lineMat = basic(LINE, { transparent: true, opacity: 0.55 });
  const strip = (pts, r, mat) => mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, r, 6), mat, { parent: mouseGroup, shadow: false, solid: false });
  if (m.line) { // celah tombol kiri/kanan
    strip(Array.from({ length: 9 }, (_, i) => at(0, -0.97 + i * 0.1)), 0.45 * MM, lineMat);
    strip(Array.from({ length: 9 }, (_, i) => at(-0.9 + i * 0.225, -0.15)), 0.45 * MM, lineMat);
  }
  wheel = new THREE.Object3D();
  if (m.wheel != null) {
    const ws = -0.55, wy = sh.topY(ws, 0);
    const slot = mesh(new RoundedBoxGeometry(9 * MM, 1.5 * MM, 22 * MM, 2, 0.7 * MM), basic(0x2a2a2e), { parent: mouseGroup, shadow: false, solid: false });
    slot.position.set(0, wy - 0.3 * MM, (ws * sh.L) / 2);
    wheel = mesh(new THREE.CylinderGeometry(10.5 * MM, 10.5 * MM, 7 * MM, 20), toon(m.wheel), { parent: mouseGroup, shadow: false });
    wheel.rotation.z = Math.PI / 2;
    wheel.position.set(0, wy - 5 * MM, (ws * sh.L) / 2);
  }
  if (m.rgb != null) { // lampu RGB di kedua sisi + logo
    const glow = basic(m.rgb);
    for (const side of [-1, 1]) strip(Array.from({ length: 9 }, (_, i) => { const s = -0.55 + i * 0.16; return new THREE.Vector3(side * sh.halfW(s) * 1.004, 4 * MM, (s * sh.L) / 2); }), 0.9 * MM, glow);
    const logo = mesh(new THREE.CircleGeometry(5 * MM, 6), glow, { parent: mouseGroup, shadow: false, solid: false });
    logo.position.copy(at(0, 0.5, 0.5 * MM));
    logo.rotation.x = -Math.PI / 2;
  }
  if (m.side != null) { // tombol samping (maju/mundur)
    for (const s of [-0.1, 0.18]) {
      const b = mesh(new THREE.CapsuleGeometry(3 * MM, 11 * MM, 4, 8), toon(m.side), { parent: mouseGroup, shadow: false, solid: false });
      b.rotation.x = Math.PI / 2;
      b.position.set(-sh.halfW(s) * 0.99, sh.topY(s, 0) * 0.52, (s * sh.L) / 2);
    }
  }
  for (const [b, cx] of [[1, -0.45], [2, 0.45]]) { // cahaya saat tombol diklik
    const s = -0.6;
    const mat = toon(0xffc94d, { transparent: true, opacity: 0 });
    const light = mesh(sphere, mat, { parent: mouseGroup, shadow: false, solid: false });
    light.scale.set(sh.halfW(s) * 0.36, 0.4 * MM, sh.L * 0.17);
    light.position.copy(at(cx, s, 0.6 * MM));
    const dz = (sh.topY(s + 0.02, cx) - sh.topY(s - 0.02, cx)) / (0.02 * sh.L);
    const dx = (sh.topY(s, cx + 0.02) - sh.topY(s, cx - 0.02)) / (0.04 * sh.halfW(s));
    light.rotation.set(-Math.atan(dz), 0, Math.atan(dx));
    btn[b] = { mat, lit: 0, down: false };
  }
  const gs = Math.min(0.75, m.peak + 0.3);
  MOUSE_GRIP.set(0, sh.topY(gs, 0) + 0.08, (gs * sh.L) / 2);
  MOUSE_SIZE.w = sh.W;
  MOUSE_SIZE.l = sh.L;
}

/** Lepas geometri & material nampan lama dari memori GPU (yang dipakai bersama/di-cache tidak disentuh). */
function disposeDesk(old) {
  const sharedGeo = new Set([...geoCache.values(), sphere]);
  const sharedMat = new Set([...Object.values(M), outlineScaled, ...outlineCache.values()]);
  const geos = new Set(), mats = new Set();
  old.traverse((o) => {
    if (o.geometry && !sharedGeo.has(o.geometry)) geos.add(o.geometry);
    for (const m of [o.material].flat()) if (m && !sharedMat.has(m)) mats.add(m);
  });
  for (const g of geos) g.dispose();
  for (const m of mats) m.dispose(); // tekstur label di-cache (legendCache), tidak dilepas
}

/** Bangun ulang nampan + keyboard + mouse sesuai pilihan. */
function buildDesk(kbId, mouseId, trayId) {
  const kb = KEYBOARDS[kbId] || KEYBOARDS.pastel60;
  const mo = MICE[mouseId] || MICE.office;
  const tr = TRAYS[trayId] || TRAYS.wood;
  if (desk) {
    for (let i = solids.length - 1; i >= 0; i--) {
      for (let o = solids[i]; o; o = o.parent) if (o === desk) { solids.splice(i, 1); break; }
    }
    trayIn.remove(desk);
    disposeDesk(desk);
  }
  for (const k of Object.keys(keys)) delete keys[k];
  desk = new THREE.Group();
  trayIn.add(desk);
  mouseGroup.clear();
  desk.add(mouseGroup);

  const padW = 190 * MM, padD = 140 * MM, gap = 0.25, margin = 0.24;
  const kbGroup = new THREE.Group();
  desk.add(kbGroup);
  // posisi keyboard dihitung dulu dari lebar layout, baru tombolnya dibuat
  const probe = kb.rows.map((r) => (Array.isArray(r) ? r : r.keys));
  const kbWu = Math.max(...probe.map((r) => r.reduce((s, [, w, o]) => s + (o?.back ? 0 : w), 0)));
  const kbW0 = kbWu * U + 2 * (kb.style === 'slim' ? 5 : 7) * MM;
  const total = kbW0 + gap + padW;
  kbGroup.position.x = -total / 2 + kbW0 / 2;
  const { W: kbW, D: kbD } = buildKeyboard(kb, kbGroup);
  Object.assign(PAD, { x: total / 2 - padW / 2, z: 0, w: padW, d: padD });

  const boardW = total + 2 * margin, boardD = Math.max(kbD, padD) + 2 * margin;
  deskW = boardW;
  if (tr.board != null) {
    const th = 0.16;
    const board = mesh(new RoundedBoxGeometry(boardW, th, boardD, 3, 0.07), toon(tr.board), { parent: desk, shadow: false });
    board.position.y = -th / 2;
    addOutline(board, 0.02);
    if (tr.rim != null) { // bibir nampan + pegangan
      const rimMat = toon(tr.rim), h = 0.13, tk = 0.09;
      for (const [w, d, x, z] of [[boardW, tk, 0, -boardD / 2 + tk / 2], [boardW, tk, 0, boardD / 2 - tk / 2], [tk, boardD, -boardW / 2 + tk / 2, 0], [tk, boardD, boardW / 2 - tk / 2, 0]]) {
        const r = mesh(new RoundedBoxGeometry(w, h, d, 2, 0.035), rimMat, { parent: desk, shadow: false });
        r.position.set(x, h / 2 - 0.02, z);
      }
      for (const side of [-1, 1]) {
        const hd = mesh(new THREE.TorusGeometry(0.22, 0.045, 8, 20, Math.PI), rimMat, { parent: desk, shadow: false });
        hd.rotation.set(-Math.PI / 2, 0, side > 0 ? -Math.PI / 2 : Math.PI / 2);
        hd.position.set(side * boardW / 2, 0.05, 0);
        addOutline(hd, 0.012);
      }
    }
  }
  if (tr.mat != null) { // desk mat kain di bawah keyboard & mouse
    const felt = mesh(new RoundedBoxGeometry(boardW - 0.1, 0.03, boardD - 0.15, 2, 0.012), toon(tr.mat), { parent: desk, shadow: false });
    felt.position.y = 0.015;
    addOutline(felt, 0.015);
    kbGroup.position.y = 0.03;
  }
  let padTop = tr.mat != null ? 0.03 : 0;
  if (tr.pad != null) {
    const pad = mesh(new RoundedBoxGeometry(padW, 3 * MM, padD, 2, 1.4 * MM), toon(tr.pad), { parent: desk, shadow: false });
    pad.position.set(PAD.x, 1.5 * MM, PAD.z);
    padTop = 3 * MM;
  }
  buildMouse(mo);
  mouseGroup.position.set(PAD.x, padTop, PAD.z);
  mouseTarget.copy(mouseGroup.position);
  setLegends();
  applyStand();
}

/** Petakan posisi kursor di layar (0..1) ke posisi mouse mini di atas mousepad. */
function mouseTo(nx, ny) {
  // nampan diputar 180° (POV karakter), jadi x dibalik supaya mouse mini bergerak searah kursor di layar pengguna
  mouseTarget.x = PAD.x - (nx - 0.5) * Math.max(0, PAD.w - MOUSE_SIZE.w - 0.1);
  mouseTarget.z = PAD.z + (ny - 0.5) * Math.max(0, PAD.d - MOUSE_SIZE.l - 0.1);
}

// ---------- Mochi (model Blender: rig root -> body -> head, shape key CheekPuff) ----------
const root = new THREE.Group(); // pivot di dasar badan: goyang saat dielus, geleng saat bangun, lompat kecil
const ROOT_Y = -0.12; // dasar badan (z 0.14 di Blender) menapak lantai
root.position.set(0, ROOT_Y, 0);
scene.add(root);
const charG = new THREE.Group(); // napas
root.add(charG);

const OUTLINE = { fur: 0.024, ear: 0.02, limb: 0.02, gill: 0.014, hair: 0.022, shoe: 0.018, pants: 0.018 };
const NO_SHADOW = new Set(['eye', 'shine', 'cheek', 'nose', 'pad', 'earIn', 'brow', 'mouthIn', 'tooth', 'spot']);
let morphPairs = []; // [mesh, outline] — pengaruh morph outline disamakan tiap frame
function dressModel(obj) {
  const meshes = [];
  obj.traverse((o) => { if (o.isMesh) meshes.push(o); });
  for (const o of meshes) {
    const name = o.material.name;
    if (M[name]) o.material = M[name];
    o.castShadow = !NO_SHADOW.has(name);
    o.receiveShadow = true;
    if (o.isSkinnedMesh) o.frustumCulled = false;
    if (OUTLINE[name]) {
      let line;
      if (o.isSkinnedMesh) {
        line = new THREE.SkinnedMesh(o.geometry, outlineMat(OUTLINE[name]));
        line.bind(o.skeleton, o.bindMatrix);
        line.position.copy(o.position);
        line.quaternion.copy(o.quaternion);
        line.scale.copy(o.scale);
        line.frustumCulled = false;
        o.parent.add(line);
      } else {
        line = new THREE.Mesh(o.geometry, outlineMat(OUTLINE[name]));
        o.add(line);
      }
      if (o.morphTargetInfluences) morphPairs.push([o, line]);
    }
    if (name !== 'cheek') charSolids.push(o);
  }
}

/** Rotasi objek dalam ruang model (x = angguk, y = toleh, z = miring), terlepas dari orientasi rest-nya. */
function boneDriver(bone) {
  const p = bone.parent.getWorldQuaternion(new THREE.Quaternion());
  return { bone, base: bone.quaternion.clone(), p, pInv: p.clone().invert() };
}
const qDelta = new THREE.Quaternion();
const eDelta = new THREE.Euler();
function driveBone(r, pitch, yaw, roll) {
  qDelta.setFromEuler(eDelta.set(pitch, yaw, roll, 'YXZ'));
  r.bone.quaternion.copy(r.pInv).multiply(qDelta).multiply(r.p).multiply(r.base);
}

// ---------- Lengan "rubber hose" + kaki depan dari model ----------
const FIT_W = 3.05; // lebar nampan maksimum di layar (unit dunia)
// Duduk seperti kucing: keyboard & mouse di lantai depan badan, kaki depan turun ke tombol.
// Dua posisi (menu "Posisi"): tray = berdiri memegang nampan setinggi perut; sit = duduk seperti kucing,
// keyboard & mouse di lantai, badan condong ke arah mouse. cam = posisi kamera, lookAt.
const POSES = {
  tray: { trayY: 0.58, trayZ: 1.5, tilt: 0.62, scale: 0.56, sx: 0.6, sy: 1.0, sz: 0.4, face: 1.4, float: 0, pitch: 0,
    rootLean: 0, mouseLean: false, cam: [0.1, 2.5, 9.6], look: [0.1, 1.55, 0.4] },
  sit: { trayY: 0.08, trayZ: 1.55, tilt: 0, scale: 0.56, sx: 0.5, sy: 0.9, sz: 0.55, face: 1.4, float: 0, pitch: 0.1,
    rootLean: 0.6, mouseLean: true, cam: [0.05, 5.4, 9.5], look: [0.05, 1.12, 0.75] },
};
let poseId = 'tray';
let ST = { ...POSES.tray };
let standCfg = null;
let lift = 0; // tinggi melayang saat ini (axolotl)
const LEAN_PIVOT_Y = 0.3;
function shoulderOf(side) {
  const x = screenX(side) * ST.sx, y = ST.sy + lift - LEAN_PIVOT_Y;
  const a = cur.lean * (1 + ST.rootLean), c = Math.cos(a), s = Math.sin(a);
  return new THREE.Vector3(x * c - y * s, LEAN_PIVOT_Y + x * s + y * c, ST.sz + Math.sin(cur.bodyPitch) * y);
}
function keyTarget(code) {
  const k = keys[code] || keys.KeyF;
  return trayIn.localToWorld(new THREE.Vector3(k.x, KB.top + 0.16, k.z + 0.02));
}
function mouseGrip() {
  return trayIn.localToWorld(mouseGroup.position.clone().add(MOUSE_GRIP));
}
/** Terapkan cara berdiri karakter: posisi & kemiringan nampan. */
function applyStand(cfg, pose) {
  if (cfg !== undefined) standCfg = cfg;
  if (pose) poseId = POSES[pose] ? pose : 'tray';
  ST = { ...POSES[poseId], ...(standCfg?.[poseId] || {}) };
  camera.position.set(...ST.cam);
  camera.lookAt(...ST.look);
  tray.position.set(0, ST.trayY, ST.trayZ);
  tray.rotation.x = ST.tilt;
  tray.scale.setScalar(Math.min(ST.scale, FIT_W / deskW));
  tray.updateMatrixWorld(true);
}
buildDesk('pastel60', 'office', 'wood');
function makeArm(side, template, prev) {
  const arm = new THREE.Mesh(new THREE.BufferGeometry(), M.limb);
  arm.castShadow = true;
  const outline = new THREE.Mesh(arm.geometry, outlineMat(0.02));
  arm.add(outline);
  scene.add(arm);
  const paw = template.clone();
  paw.scale.setScalar(0.8);
  paw.rotation.z = Math.PI; // telapak (bantalan/ujung jari) menghadap ke bawah ke tuts; terlihat saat melambai
  const solid = [arm];
  paw.traverse((o) => { if (o.isMesh && ![...outlineCache.values()].includes(o.material)) solid.push(o); });
  scene.add(paw);
  if (DESK_ONLY) arm.visible = paw.visible = false;
  const start = side === 'left' ? keyTarget('KeyF') : mouseGrip();
  const p = { side, arm, outline, paw, solid, pos: start.clone(), target: start.clone(), down: false, last: -1e9, onKb: side === 'left', rot: 0 };
  if (prev) for (const k of ['pos', 'target']) p[k].copy(prev[k]);
  if (prev) Object.assign(p, { down: prev.down, last: prev.last, onKb: prev.onKb, rot: prev.rot });
  return p;
}

// ---------- Muat karakter (bisa diganti saat berjalan) ----------
const SIDES = [['L', -1], ['R', 1]];
const loader = new GLTFLoader();
const glbCache = new Map();
let charId = null, loadingId = null;
/** Simpan bentuk asli garis senyum (Mouth_*) supaya bisa dilengkungkan saat bicara. */
function prepSmile(l) {
  l.geometry = l.geometry.clone(); // Mouth_0/Mouth_1 bisa berbagi geometri
  l.geometry.computeBoundingBox();
  const bb = l.geometry.boundingBox;
  l.userData.smile = {
    base: l.geometry.attributes.position.array.slice(),
    cx: (bb.min.x + bb.max.x) / 2, hw: Math.max(1e-6, (bb.max.x - bb.min.x) / 2), h: bb.max.y - bb.min.y,
    ox: l.position.x, key: '',
  };
}
/** Lebar total semua garis mulut (koordinat kepala), untuk miring & melebar sebagai satu mulut. */
function smileSpan() {
  let w = 1e-6;
  for (const l of mouthLines) { const sm = l.userData.smile; if (sm) w = Math.max(w, Math.abs(sm.ox + sm.cx) + sm.hw); }
  return w;
}
/**
 * Ubah bentuk garis senyum. shape = { drop, widen, tilt }:
 *   drop  > 0 lengkung makin dalam (mulut "a"/"o"), < 0 lebih datar ("m"), relatif tinggi garis;
 *   widen > 1 melebar ("i"/"e"), < 1 menyempit ("o"/"u");
 *   tilt  miring/senyum sebelah (ujung kanan naik, kiri turun, atau sebaliknya).
 */
function bendSmile(l, shape, span) {
  const sm = l.userData.smile;
  if (!sm) return;
  const key = `${shape.drop.toFixed(3)}|${shape.widen.toFixed(3)}|${shape.tilt.toFixed(3)}`;
  if (key === sm.key) return;
  sm.key = key;
  const pos = l.geometry.attributes.position, a = pos.array, b = sm.base;
  const drop = sm.h * 0.75 * shape.drop;
  const tiltH = Math.max(sm.h, span * 0.25) * 0.35 * shape.tilt;
  for (let i = 0; i < a.length; i += 3) {
    const u = THREE.MathUtils.clamp((b[i] - sm.cx) / sm.hw, -1, 1); // posisi di garis ini (-1..1)
    const gx = sm.ox + b[i]; // posisi di seluruh mulut
    a[i] = gx * shape.widen - sm.ox;
    a[i + 1] = b[i + 1] - drop * (1 - u * u) + tiltH * (gx / span);
  }
  pos.needsUpdate = true;
  l.geometry.computeBoundingSphere();
}
// ---- Bicara ala anime (kuchipaku / 口パク) ----
// Aturan animasi terbatas anime: hanya beberapa gambar mulut (tutup / setengah / buka), berganti "on threes"
// (24 fps ÷ 3 = 8 gambar per detik) dan DILOMPATKAN tanpa transisi halus. Besar mulut mengikuti keras suara,
// gambar yang sama tidak diulang dua kali berturut-turut, dan di akhir kalimat mulut tetap terbuka
// 2–3 frame (~100 ms) sebelum menutup.
// Tiap gambar: open = bukaan mulut (shape key "Open", 0 = pakai garis senyum), w = lebar mulut terbuka,
// smile = bentuk garis senyum saat tertutup.
const KP_TICK = 1000 / 8; // satu gambar = 3 frame @24fps
const KP_HOLD = 110;      // tahan mulut terbuka setelah suara habis (2–3 frame)
const SMILE_REST = { drop: 0, widen: 1, tilt: 0 };
const KP_REST = { open: 0, w: 1, smile: SMILE_REST };
const KP_CLOSED = [ // mulut tertutup di sela suku kata (m / b / p, senyum)
  KP_REST,
  { open: 0, w: 1, smile: { drop: -0.3, widen: 0.95, tilt: 0 } },  // rapat & datar
  { open: 0, w: 1, smile: { drop: 0.35, widen: 1.05, tilt: 0.3 } }, // senyum sebelah
  { open: 0, w: 1, smile: { drop: 0.35, widen: 1.05, tilt: -0.3 } },
];
const KP_HALF = [ // setengah terbuka
  { open: 0.32, w: 1.4, smile: SMILE_REST },  // i / e: celah lebar & tipis
  { open: 0.42, w: 0.62, smile: SMILE_REST }, // u: kecil & sempit
  { open: 0.45, w: 1.0, smile: SMILE_REST },  // setengah biasa
];
const KP_OPEN = [ // terbuka lebar
  { open: 0.95, w: 1.25, smile: SMILE_REST }, // a: lebar & dalam
  { open: 0.8, w: 1, round: { rx: 0.42, ry: 0.62 }, smile: SMILE_REST }, // o: oval tegak
  { open: 0.7, w: 1.12, smile: SMILE_REST },  // e terbuka
];
const VISEMES = [...KP_OPEN, ...KP_HALF, ...KP_CLOSED]; // untuk demo &vis=
// Lip-sync: bentuk mulut per vokal yang terdeteksi dari mikrofon (formant F1/F2, dihitung di Rust).
// [pelan, keras]: suara pelan memakai bukaan lebih kecil dari vokal yang sama.
const VOWEL_SHAPES = {
  a: [{ open: 0.55, w: 1.15 }, { open: 0.95, w: 1.25 }], // "a": lebar & dalam
  i: [{ open: 0.22, w: 1.35 }, { open: 0.3, w: 1.45 }],  // "i": celah tipis memanjang (gigi)
  u: [{ open: 0.3, w: 1, round: { rx: 0.2, ry: 0.22 } }, { open: 0.4, w: 1, round: { rx: 0.25, ry: 0.27 } }], // "u": bulat kecil, dimonyongkan
  e: [{ open: 0.42, w: 1.15 }, { open: 0.65, w: 1.2 }],  // "e": setengah, lebar
  o: [{ open: 0.55, w: 1, round: { rx: 0.34, ry: 0.48 } }, { open: 0.8, w: 1, round: { rx: 0.42, ry: 0.62 } }], // "o": oval tegak
  s: [{ open: 0.16, w: 1.25 }, { open: 0.2, w: 1.3 }],   // desis s/sy/f/h: hampir rapat, gigi
  n: [{ open: 0.3, w: 0.95 }, { open: 0.42, w: 1.0 }],   // bersuara tak jelas (m/n/l, transisi)
};
for (const v of Object.values(VOWEL_SHAPES)) for (const s of v) s.smile = SMILE_REST;
const VOWEL_TICK = 1000 / 12; // lip-sync: "on twos" (12 gambar/detik) supaya cukup cepat mengikuti suku kata
const kp = { shape: KP_REST, next: 0, lastVoice: -1e9, vowel: '-', vowelAt: -1e9 };
const pickOther = (list, prev) => {
  const opts = list.filter((s) => s !== prev);
  return opts[Math.floor(Math.random() * opts.length)];
};
/** Gambar mulut bicara saat ini. goal = volume mentah 0..1 (sudah dikurangi derau). */
function updateTalkShape(goal, now) {
  if (goal > 0.12) kp.lastVoice = now;
  if (now < kp.next) return kp.shape; // tahan gambar sampai tick berikutnya (tanpa interpolasi)
  const lipSync = now - kp.vowelAt < 300; // ada data vokal dari mikrofon
  kp.next = now + (lipSync ? VOWEL_TICK : KP_TICK);
  const prev = kp.shape;
  if (now - kp.lastVoice > KP_HOLD) kp.shape = KP_REST; // jeda / akhir kalimat
  else if (goal < 0.12) kp.shape = prev; // baru saja diam: tahan 2–3 frame dulu
  else if (lipSync) {
    const v = VOWEL_SHAPES[kp.vowel];
    kp.shape = v ? v[goal > 0.45 ? 1 : 0] : pickOther(KP_CLOSED, prev); // '-' = konsonan/jeda: mulut tertutup
  }
  else if (goal > 0.55) kp.shape = pickOther(KP_OPEN, prev);
  else if (goal > 0.3) kp.shape = KP_OPEN.includes(prev) ? pickOther(KP_HALF, prev) : pickOther(KP_OPEN, prev);
  else kp.shape = KP_HALF.includes(prev) ? pickOther(KP_CLOSED, prev) : pickOther(KP_HALF, prev); // pelan: setengah ↔ tutup
  return kp.shape;
}

/**
 * Mulut bulat untuk "u" & "o": oval (tepi gelap, rongga, lidah) di permukaan wajah, di bawah garis mulut.
 * Bentuk D dari model (shape key "Open") selalu bertepi atas lurus, jadi kalau dipersempit jadi seperti
 * baji, bukan bulat. Ukuran (hw) & letak diambil dari mesh MouthOpen supaya pas untuk tiap karakter.
 */
let roundMouth = null;
const mouthExtras = []; // material klon (gigi) yang dilepas saat ganti karakter
function buildRoundMouth() {
  if (roundMouth) {
    roundMouth.g.removeFromParent();
    roundMouth.geos.forEach((g) => g.dispose());
    roundMouth.mats.forEach((m) => m.dispose());
    roundMouth = null;
  }
  const byName = (n) => mouthParts.find((o) => o.name === n);
  const cav = byName('MouthOpen'), rim = byName('MouthRim'), tongue = byName('MouthTongue');
  if (!cav || !rim) return;
  const pos = cav.geometry.attributes.position;
  cav.geometry.computeBoundingBox();
  const bb = cav.geometry.boundingBox, cx = (bb.min.x + bb.max.x) / 2, hw = (bb.max.x - bb.min.x) / 2;
  let z = -Infinity; // permukaan wajah di tengah mulut
  for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getX(i) - cx) < hw * 0.3) z = Math.max(z, pos.getZ(i));
  const g = new THREE.Group(); // satuan lokal: 1 = jari-jari oval (diskalakan per bentuk)
  g.position.set(cav.position.x + cx, 0, cav.position.z + z + 0.012);
  g.quaternion.copy(cav.quaternion);
  const disc = new THREE.CircleGeometry(1, 40);
  const tongueGeo = new THREE.CircleGeometry(1, 28, Math.PI, Math.PI); // setengah bawah
  const add = (geo, mat, s, y, zOff, order) => {
    const o = new THREE.Mesh(geo, mat);
    o.scale.set(s[0], s[1], 1);
    o.position.set(0, y, zOff);
    o.renderOrder = order;
    o.castShadow = false;
    g.add(o);
  };
  add(disc, rim.material, [1.18, 1.14], 0, 0, 3);                // tepi gelap
  add(disc, cav.material, [1, 1], 0, 0.002, 4);                  // rongga
  if (tongue) add(tongueGeo, tongue.material, [0.62, 0.5], -0.42, 0.004, 5); // lidah di dasar
  // Wajah melengkung: bagian atas oval bisa tenggelam ke dalam kepala, jadi digambar di atas wajah
  // (tanpa uji kedalaman, urutan lewat renderOrder). Material sendiri supaya mulut lain tidak terpengaruh.
  for (const o of g.children) {
    const base = o.material;
    o.material = base.clone();
    o.material.color = base.color; // warna tetap ikut skin
    Object.assign(o.material, { depthTest: false, depthWrite: false });
    o.renderOrder += 20;
  }
  g.visible = false;
  cav.parent.add(g);
  // Mulut kecil (hamster/bunny) diberi ukuran minimum supaya "u"/"o" tetap terbaca
  roundMouth = { g, wide: hw > 0.2, hw: Math.max(hw, 0.16), top: cav.position.y + bb.max.y, geos: [disc, tongueGeo], mats: g.children.map((o) => o.material) };
}


// ---------- Aksesori karakter (topi, kacamata, pita, ...) ----------
// Posisi diukur otomatis dari model tiap karakter saat dimuat (puncak kepala, mata, lebar kepala), lalu
// aksesori ditempel ke tulang kepala sehingga ikut menoleh/mengangguk. Koordinat dunia saat pose diam:
// depan = +z, atas = +y. Override per karakter: CHARS[id].acc = { hatZ, hatScale }.
let accAnchor = null, accGroup = null, accId = 'none';
/** Gaya rambut manusia: objek HairX_<gaya>_*; 'default' = bawaan gender. Topi/helm menyembunyikan jambul & cepol. */
function refreshHair() {
  const s = state.settings || {};
  let style = s.hair || 'default';
  if (style === 'default') style = charId === 'human_f' ? 'long' : 'none';
  const hat = ['helmet', 'party', 'crown'].includes(accId);
  model?.traverse((o) => {
    if (o.name.startsWith('HairTuft_')) o.visible = !hat;
    else if (o.name.startsWith('HairX_')) o.visible = o.name.startsWith(`HairX_${style}_`) && !(hat && style === 'bun');
  });
}
let nvgRig = null, nvgBuilt = null; // engsel NVG helm (animasi naik/turun), tipe NVG yang sedang terpasang
// Salinan statis (pose diam, koordinat dunia) dari mesh ber-rig untuk raycast cepat: raycast ke SkinnedMesh
// menghitung skinning tiap titik untuk SETIAP sinar (sangat lambat). yMin: buang segitiga di bawah ketinggian ini.
const proxyCache = new WeakMap();
function proxyOf(o, yMin = -Infinity) {
  if (!o.isSkinnedMesh && !o.morphTargetInfluences) return o;
  const key = `${yMin}`;
  let byY = proxyCache.get(o);
  if (!byY) proxyCache.set(o, (byY = new Map()));
  if (byY.has(key)) return byY.get(key);
  const src = o.geometry, n = src.attributes.position.count, v = new THREE.Vector3();
  const pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { o.getVertexPosition(i, v); v.applyMatrix4(o.matrixWorld); pos.set([v.x, v.y, v.z], i * 3); }
  const idx = src.index ? src.index.array : Array.from({ length: n }, (_, i) => i);
  const keep = [];
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    if (Math.max(pos[a * 3 + 1], pos[b * 3 + 1], pos[c * 3 + 1]) >= yMin) keep.push(a, b, c);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(keep);
  g.computeBoundingSphere(); g.computeBoundingBox();
  const proxy = new THREE.Mesh(g);
  proxy.name = o.name;
  byY.set(key, proxy);
  return proxy;
}
function measureAccAnchor(m, headBone) {
  const heads = [];
  m.traverse((o) => { if (o.isMesh && (o.name === 'Body' || o.name === 'Head' || o.name === 'Hair')) heads.push(o); }); // rambut ikut: helm duduk di atas rambut
  const eyeObjs = SIDES.map(([s]) => m.getObjectByName(`EyeOpen_${s}`)).filter(Boolean);
  if (!heads.length || eyeObjs.length < 2) return null;
  const eyeL = eyeObjs[0].getWorldPosition(new THREE.Vector3()), eyeR = eyeObjs[1].getWorldPosition(new THREE.Vector3());
  const eb = new THREE.Box3().setFromObject(eyeObjs[1]);
  const eyeRad = Math.max(eb.max.x - eb.min.x, eb.max.y - eb.min.y) / 2;
  const eyeMid = eyeL.clone().add(eyeR).multiplyScalar(0.5);
  for (let i = 0; i < heads.length; i++) heads[i] = proxyOf(heads[i], eyeMid.y - 0.9);
  const cfg = (charCfg && charCfg.acc) || {};
  const rc = new THREE.Raycaster();
  const hitOf = (from, dir) => { rc.set(from, dir); return rc.intersectObjects(heads, false)[0] || null; };
  const cast = (from, dir) => hitOf(from, dir)?.point || null;
  // Puncak kepala: titik tertinggi di garis tengah (di belakang mata), kecuali di-override hatZ
  let topHit = null;
  const zs = cfg.hatZ != null ? [eyeMid.z + cfg.hatZ] : Array.from({ length: 14 }, (_, i) => eyeMid.z + 0.1 - i * 0.06);
  for (const z of zs) {
    const h = hitOf(new THREE.Vector3(0, 10, z), new THREE.Vector3(0, -1, 0));
    if (h && h.point.y < eyeMid.y + 2 && (!topHit || h.point.y > topHit.point.y + 0.005)) topHit = h;
  }
  const top = topHit ? topHit.point.clone() : new THREE.Vector3(0, eyeMid.y + 0.5, eyeMid.z - 0.12);
  // Arah "atas" permukaan di puncak (normal), dipakai supaya topi duduk menempel mengikuti lengkung kepala
  const topUp = topHit?.face ? topHit.face.normal.clone().transformDirection(topHit.object.matrixWorld) : new THREE.Vector3(0, 1, 0);
  if (topUp.y < 0.5) topUp.set(0, 1, 0);
  // Lebar kepala diukur di bidang puncak (tempat bando headphone lewat), setinggi mata
  const phoneZ = cfg.phoneZ != null ? eyeMid.z + cfg.phoneZ : top.z;
  const side = cast(new THREE.Vector3(10, eyeMid.y - 0.05, phoneZ), new THREE.Vector3(-1, 0, 0))
    || cast(new THREE.Vector3(10, top.y - 0.1, phoneZ), new THREE.Vector3(-1, 0, 0));
  const halfW = side ? side.x : 0.8;
  // Matriks tulang kepala SAAT pengukuran: aksesori disimpan relatif ke tulang ini, jadi pose apa pun
  // saat aksesori diganti (condong, napas, menoleh) tidak menggeser posisinya.
  const toBone = headBone.matrixWorld.clone().invert();
  // Pita di pangkal telinga kanan (hamster/kucing/kelinci) / pangkal insang (axolotl): sudut dalam-bawah-depan
  // kotak telinga. Tanpa telinga (kadal): di atas kepala di belakang mata kanan.
  const ear = m.getObjectByName('Ear_R');
  let bowPt;
  if (ear) {
    // Telinga menancap ke dalam kepala: tembak ke bawah ke permukaan kepala tepat di depan-dalam pangkal telinga
    const b = new THREE.Box3().setFromObject(ear), ec = b.getCenter(new THREE.Vector3());
    const x = Math.min(ec.x * 0.8, halfW * 0.8);
    bowPt = cast(new THREE.Vector3(x, 10, Math.min(b.max.z, ec.z + 0.12)), new THREE.Vector3(0, -1, 0))
      || cast(new THREE.Vector3(x, 10, eyeMid.z - 0.1), new THREE.Vector3(0, -1, 0)) || top.clone();
    bowPt.y += 0.02;
  } else if (m.getObjectByName('Hair')) {
    // Manusia: jepit pita di rambut, sisi atas kepala kanan
    bowPt = cast(new THREE.Vector3(halfW * 0.5, 10, eyeMid.z - 0.12), new THREE.Vector3(0, -1, 0)) || top.clone();
    bowPt.y += 0.02;
  } else {
    // Tanpa telinga (kadal): di sisi kepala, di bawah-belakang mata kanan, menghadap ke samping
    bowPt = cast(new THREE.Vector3(10, eyeMid.y - eyeRad * 1.1, eyeMid.z + 0.02), new THREE.Vector3(-1, 0, 0)) || top.clone();
    bowPt.x += 0.02;
  }
  // Helm: elipsoid yang membungkus tempurung kepala. Tepi depan (high-cut) tepat di atas mata;
  // mata menonjol (kadal) tetap di luar karena pusat helm digeser ke belakang lewat cfg.helmZ.
  // Mata menonjol di atas kepala (kadal): bola mata ikut dibungkus helm, tepi di atas pupil -> mengintip dari bawah helm
  const helmHeads = cfg.helmEyes ? heads.concat(SIDES.map(([s]) => m.getObjectByName(`EyeOpen_${s}`)).filter(Boolean)) : heads;
  const castH = (from, dir) => { rc.set(from, dir); return rc.intersectObjects(helmHeads, true)[0]?.point || null; };
  // tepi depan tepat di atas mata (tidak menutupi mata)
  const hy = cfg.helmY != null ? eyeMid.y + cfg.helmY : eyeMid.y + eyeRad * 1.0;
  const front = castH(new THREE.Vector3(cfg.helmEyes ? eyeR.x : 0, hy + 0.04, 10), new THREE.Vector3(0, 0, -1));
  const back = castH(new THREE.Vector3(0, hy + 0.04, -10), new THREE.Vector3(0, 0, 1));
  const autoTop = (() => {
    const z0 = front ? front.z : eyeMid.z + 0.1, z1 = back ? back.z : eyeMid.z - 1;
    let best = null;
    for (let i = 0; i <= 20; i++) { const z = z0 + (z1 - z0) * (i / 20); const h = castH(new THREE.Vector3(0, 10, z), new THREE.Vector3(0, -1, 0)); if (h && h.y < eyeMid.y + 2 && (!best || h.y > best.y)) best = h; }
    return best || top;
  })();
  const hz = front && back ? (front.z + back.z) / 2 + (cfg.helmZ ?? 0) : autoTop.z;
  const hSide = castH(new THREE.Vector3(10, hy + 0.02, hz), new THREE.Vector3(-1, 0, 0));
  const helm = {
    c: new THREE.Vector3(0, hy, hz),
    rx: (hSide ? hSide.x : halfW) * 1.07 + 0.02,
    ry: Math.max(autoTop.y - hy, 0.2) * 1.07 + 0.03,
    rz: (front && back ? (front.z - back.z) / 2 : halfW) * 1.07 + 0.02,
    heads: helmHeads,
    // Telinga di atas/samping kepala (hamster, kucing, kelinci, insang axolotl): helm diberi lubang supaya mencuat
    ears: SIDES.map(([s]) => m.getObjectByName(`Ear_${s}`)).filter(Boolean).map((o) => {
      const b = new THREE.Box3().setFromObject(o);
      const size = b.getSize(new THREE.Vector3());
      const c = b.getCenter(new THREE.Vector3());
      return { c, r: Math.max(0.1, Math.min(size.x, size.z) * 0.5) };
    }),
  };
  if (cfg.helmEyes) { // kubah menaungi kedua bola mata; tepi tepat di atas pupil
    helm.c.set(0, eyeMid.y + eyeRad * 0.2, eyeMid.z - 0.06);
    helm.rx = Math.abs(eyeR.x) + eyeRad * 0.95 + 0.03;
    helm.ry = eyeRad * 1.25 + 0.06;
    helm.rz = eyeRad * 1.15 + 0.06;
    helm.smooth = true;
  }
  return { headBone, toBone, top, topUp, bowPt, bowSide: !ear && !m.getObjectByName('Hair'), phoneZ, helm, eyeL, eyeR, eyeRad, eyeMid, halfW, hatScale: cfg.hatScale ?? 1 };
}
const ACC_MAT = {
  party: () => toon(0xff7fb0), stripe: () => toon(0xfff3a8), pom: () => toon(0xffffff),
  gold: () => toon(0xffc93c), gem: () => toon(0xe8476b), gem2: () => toon(0x5bc0eb),
  frame: () => toon(0x2b2b30), lens: () => basic(0xbfe6ff, { transparent: true, opacity: 0.25, depthWrite: false }),
  bow: () => toon(0xff5d8f), phone: () => toon(0x3a3d4a), cushion: () => toon(0xffb3c7),
  // Taktis: coyote tan + aksen hitam/OD
  tan: () => camoMat(0), tanDark: () => camoMat(1), velcro: () => camoMat(2),
  black: () => toon(0x26272b), od: () => toon(0x5d6247), lensG: () => toon(0x3fa36b), strap: () => camoMat(3),
};
// Kamuflase helm & vest: [dasar, gelap, velcro, tali]; pola = noda acak di atas dasar
const CAMO = {
  coyote: { c: [0xb39b74, 0x8f7a58, 0x9c8763, 0x7d6a4c] },
  ranger: { c: [0x5f654c, 0x4a4f3b, 0x555a43, 0x41452f] },
  black: { c: [0x34363c, 0x26282d, 0x2e3035, 0x222327] },
  multicam: { c: [0xb7a47e, 0x8f7a58, 0x9c8763, 0x7d6a4c], blots: ['#7b6a45', '#5e6b44', '#a88f62', '#4b3f2c', '#cfc2a0'] },
  woodland: { c: [0x6b7350, 0x4a4f3b, 0x555a43, 0x41452f], blots: ['#3e4a2c', '#6b5236', '#232320', '#859060'] },
};
let camoId = 'coyote';
const camoTex = {};
function camoMat(i) {
  const cm = CAMO[camoId] || CAMO.coyote;
  if (i > 0 || !cm.blots) return toon(cm.c[i]);
  if (!camoTex[camoId]) {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const g = c.getContext('2d');
    g.fillStyle = '#' + cm.c[0].toString(16).padStart(6, '0');
    g.fillRect(0, 0, 256, 256);
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (const col of cm.blots) for (let n = 0; n < 9; n++) { // noda membulat, dibungkus di tepi supaya bisa diulang
      g.fillStyle = col;
      const x = rnd() * 256, y = rnd() * 256, r = 14 + rnd() * 26;
      for (const dx of [-256, 0, 256]) for (const dy of [-256, 0, 256]) {
        g.beginPath();
        for (let k = 0; k < 9; k++) { const a = (k / 9) * Math.PI * 2, rr = r * (0.6 + rnd() * 0.6); g.lineTo(x + dx + Math.cos(a) * rr * 1.4, y + dy + Math.sin(a) * rr); }
        g.fill();
      }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    camoTex[camoId] = tex;
  }
  return toon(0xffffff, { map: camoTex[camoId] });
}
/** Bidang teks (name tape / sablon) menghadap +z. */
function textPlane(text, w, h, color = '#2b2620') {
  const { tex, aspect } = textTexture(text, color, 72);
  const ww = Math.min(w, h * aspect * 0.9);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(ww, ww / aspect), basic(0xffffff, { map: tex, transparent: true, depthWrite: false }));
  return m;
}
/** Kotak sedikit membulat (pouch, rail, dll). */
function rbox(w, h, d, mat, r = 0.25) {
  const g = new THREE.BoxGeometry(w, h, d, 3, 3, 3);
  const pos = g.attributes.position, v = new THREE.Vector3(), half = new THREE.Vector3(w / 2, h / 2, d / 2);
  const rr = Math.min(w, h, d) * r;
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const inner = v.clone().clamp(half.clone().negate().addScalar(rr), half.clone().subScalar(rr));
    const dir = v.clone().sub(inner);
    if (dir.lengthSq() > 1e-9) v.copy(inner).add(dir.setLength(Math.min(dir.length(), rr)));
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return new THREE.Mesh(g, mat);
}
/** Letakkan topi di puncak kepala, miring mengikuti permukaan + kemiringan gaya `roll`. */
function seatHat(A, g, roll, sink) {
  const up = new THREE.Vector3(0, 1, 0).lerp(A.topUp, 0.6).normalize();
  g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), up).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), roll));
  g.position.copy(A.top).addScaledVector(up, -sink);
}
const ACCESSORIES = {
  none: null,
  // Topi pesta kerucut bergaris + pompom, sedikit miring
  party(A, g) {
    const k = A.hatScale, h = 0.62 * k, r = 0.22 * k;
    const cone = new THREE.Mesh(new THREE.ConeGeometry(r, h, 32, 1, true), ACC_MAT.party());
    cone.material.side = THREE.DoubleSide;
    cone.position.y = h / 2;
    g.add(addOutline(cone, 0.012));
    for (const f of [0.22, 0.5, 0.75]) {
      const band = new THREE.Mesh(new THREE.TorusGeometry(r * (1 - f) + 0.004, 0.022 * k, 8, 32), ACC_MAT.stripe());
      band.rotation.x = Math.PI / 2;
      band.position.y = h * f;
      g.add(band);
    }
    const pom = new THREE.Mesh(new THREE.SphereGeometry(0.07 * k, 16, 12), ACC_MAT.pom());
    pom.position.y = h + 0.03;
    g.add(addOutline(pom, 0.01));
    seatHat(A, g, -0.22, 0.04);
  },
  // Mahkota emas dengan lima ujung & permata
  crown(A, g) {
    const k = A.hatScale, r = 0.24 * k, h = 0.13 * k;
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 0.92, h, 32, 1, true), ACC_MAT.gold());
    ring.material.side = THREE.DoubleSide;
    ring.position.y = h / 2;
    g.add(addOutline(ring, 0.01));
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + Math.PI / 2;
      const spike = new THREE.Mesh(new THREE.ConeGeometry(0.055 * k, 0.13 * k, 12), ACC_MAT.gold());
      spike.position.set(Math.cos(a) * r * 0.97, h + 0.055 * k, Math.sin(a) * r * 0.97);
      g.add(spike);
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.022 * k, 10, 8), ACC_MAT.gold());
      ball.position.copy(spike.position).add(new THREE.Vector3(0, 0.07 * k, 0));
      g.add(ball);
    }
    for (const [x, mat] of [[0, ACC_MAT.gem()], [-0.11, ACC_MAT.gem2()], [0.11, ACC_MAT.gem2()]]) {
      const gem = new THREE.Mesh(new THREE.SphereGeometry(0.03 * k, 12, 10), mat);
      gem.position.set(x * k, h / 2, Math.sqrt(Math.max(0, r * r - (x * k) ** 2)) + 0.01);
      g.add(gem);
    }
    seatHat(A, g, 0.06, 0.035);
  },
  // Pita besar di sisi atas kepala
  bow(A, g) {
    const k = A.hatScale * (A.bowSide ? 0.85 : 1);
    const mat = ACC_MAT.bow();
    for (const sx of [-1, 1]) {
      const loop = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), mat);
      loop.scale.set(0.13 * k, 0.09 * k, 0.05 * k);
      loop.position.x = sx * 0.12 * k;
      loop.rotation.z = sx * 0.35;
      g.add(addOutline(loop, 0.012));
    }
    const knot = new THREE.Mesh(new THREE.SphereGeometry(0.055 * k, 14, 10), mat);
    g.add(addOutline(knot, 0.012));
    g.position.copy(A.bowPt).add(new THREE.Vector3(0, 0, A.bowSide ? 0 : 0.03));
    g.rotation.set(0, A.bowSide ? 0.7 : 0, -0.35); // di sisi kepala: hadap ke samping-depan
  },
  // Kacamata bundar di depan mata
  glasses(A, g) {
    const R = Math.min(A.eyeRad * 1.3, A.eyeL.distanceTo(A.eyeR) * 0.47), fmat = ACC_MAT.frame(); // lensa tidak saling tumpuk
    const fwd = new THREE.Vector3(0, 0, A.eyeRad * 0.9 + 0.04);
    for (const e of [A.eyeL, A.eyeR]) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(R, 0.018, 8, 40), fmat);
      ring.position.copy(e).add(fwd);
      g.add(ring);
      const lens = new THREE.Mesh(new THREE.CircleGeometry(R, 32), ACC_MAT.lens());
      lens.position.copy(ring.position);
      lens.renderOrder = 30;
      g.add(lens);
    }
    const a = A.eyeL.clone().add(fwd).add(new THREE.Vector3(R, 0, 0)), b = A.eyeR.clone().add(fwd).add(new THREE.Vector3(-R, 0, 0));
    if (b.x > a.x) {
      const bridge = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, b.x - a.x, 8), fmat);
      bridge.rotation.z = Math.PI / 2;
      bridge.position.copy(a).add(b).multiplyScalar(0.5).add(new THREE.Vector3(0, 0.02, 0));
      g.add(bridge);
    }
  },
  // Helm taktis high-cut lengkap. Tempurung DIBENTUK DARI KEPALA KARAKTER: dari pusat kepala ditembakkan sinar
  // ke segala arah, tempurung = permukaan kepala + jarak tetap. Telinga/insang (objek terpisah) tetap mencuat.
  // Detail: tepi karet, rail samping, shroud + mount NVG, NVG binokular terangkat, panel velcro,
  // pouch pemberat, headset + mic boom, lampu, strobo, tali dagu.
  helmet(A, g) {
    const { c, rx, ry, rz, heads } = A.helm;
    const tan = ACC_MAT.tan(), black = ACC_MAT.black(), velcro = ACC_MAT.velcro(), od = ACC_MAT.od();
    const S = Math.min(1.2, (rx + rz) / 2 / 0.75); // skala detail relatif kepala hamster
    const OFF = 0.15 * Math.max(0.7, S), CUT = 0.42; const D = 0.7 * S; // helm besar ala chibi; D = skala detail const D = 0.7 * S; // D: skala detail (NVG, rail) // jarak tempurung dari kulit; tinggi potongan samping
    const rc = new THREE.Raycaster();
    // Tepi helm yang DIPAKAI (bukan ditaruh): depan setinggi alis, samping turun sampai pangkal telinga dengan
    // lekukan high-cut kecil, belakang turun jauh ke tengkuk. v < 0 = di bawah bidang pusat helm.
    const vMin = (u) => {
      const side = Math.abs(Math.sin(u)), back = Math.max(0, -Math.cos(u));
      const notch = 0.1 * Math.exp(-(((Math.abs(((u + Math.PI) % (Math.PI * 2)) - Math.PI) - 1.5) / 0.3) ** 2)); // lekukan di atas telinga
      return -0.12 * side * side - 0.5 * Math.pow(back, 1.3) + notch;
    };
    // Titik tempurung (lokal terhadap c) untuk sudut keliling u (0 = depan, +x kanan) & elevasi v (0..1)
    // Peta radial kepala: tiap titik mesh kepala dipetakan ke arah (u, el) dari pusat helm, simpan jarak TERLUAR
    // per sel. Sama dengan menembak sinar dari luar ke pusat, tapi cukup satu kali lewat semua titik (cepat).
    const BU = 72, BE = 40, EL0 = -Math.PI / 2 * 0.75, EL1 = Math.PI / 2;
    const radial = new Float32Array(BU * BE).fill(-1);
    if (!A.helm.smooth) {
      const v = new THREE.Vector3();
      for (const h of heads) h.traverse((o) => {
        if (!o.isMesh) return;
        const pos = o.geometry.attributes.position, mw = o.matrixWorld;
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i).applyMatrix4(mw).sub(c);
          const qx = v.x / rx, qy = v.y / ry, qz = v.z / rz;
          const el = Math.atan2(qy, Math.hypot(qx, qz));
          if (el < EL0) continue;
          const u = Math.atan2(qx, qz);
          const bu = Math.floor(((u + Math.PI) / (Math.PI * 2)) * BU) % BU, be = Math.min(BE - 1, Math.floor(((el - EL0) / (EL1 - EL0)) * BE));
          const r = v.length(), k = be * BU + bu;
          if (r > radial[k]) radial[k] = r;
        }
      });
      // isi sel kosong dari tetangga (beberapa putaran)
      for (let pass = 0; pass < 4; pass++) for (let be = 0; be < BE; be++) for (let bu = 0; bu < BU; bu++) {
        const k = be * BU + bu;
        if (radial[k] >= 0) continue;
        let sum = 0, n = 0;
        for (const [du, de] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const e2 = be + de; if (e2 < 0 || e2 >= BE) continue;
          const r2 = radial[e2 * BU + ((bu + du + BU) % BU)]; if (r2 >= 0) { sum += r2; n++; }
        }
        if (n) radial[k] = sum / n;
      }
    }
    const surf = (u, v, out = 0) => {
      const el = v * Math.PI / 2;
      const dir = new THREE.Vector3(Math.sin(u) * Math.cos(el) * rx, Math.sin(el) * ry, Math.cos(u) * Math.cos(el) * rz);
      const ell = dir.length();
      dir.normalize();
      let r = ell;
      if (!A.helm.smooth) {
        const bu = Math.floor(((((u + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) / (Math.PI * 2) * BU) % BU;
        const be = THREE.MathUtils.clamp(Math.floor(((el - EL0) / (EL1 - EL0)) * BE), 0, BE - 1);
        const rr = radial[be * BU + bu];
        if (rr > 0) r = rr;
      }
      return { p: dir.clone().multiplyScalar(r + OFF + out), n: dir };
    };
    // Tempurung: grid (u, v) yang dibentuk ulang mengikuti kepala, lalu dihaluskan sedikit
    const NU = 56, NV = 18, verts = [], idx = [];
    for (let j = 0; j <= NV; j++) for (let i = 0; i <= NU; i++) {
      const u = (i / NU) * Math.PI * 2, vm = vMin(u), v = vm + (1 - vm) * (j / NV);
      verts.push(surf(u, v).p);
    }
    const at = (i, j) => j * (NU + 1) + i;
    for (let pass = 0; pass < 2; pass++) { // haluskan benjolan (jambul, pipi) supaya tempurung mulus
      const nv = verts.map((p) => p.clone());
      for (let j = 1; j < NV; j++) for (let i = 0; i <= NU; i++) {
        const l = verts[at((i + NU - 1) % NU, j)], r = verts[at((i + 1) % NU, j)], d = verts[at(i, j - 1)], u2 = verts[at(i, j + 1)];
        nv[at(i, j)] = verts[at(i, j)].clone().multiplyScalar(0.4).add(l.clone().add(r).add(d).add(u2).multiplyScalar(0.15));
      }
      for (let j = 0; j <= NV; j++) nv[at(NU, j)] = nv[at(0, j)].clone();
      verts.splice(0, verts.length, ...nv);
    }
    const top = verts.slice(NV * (NU + 1)).reduce((a, p) => a.add(p), new THREE.Vector3()).multiplyScalar(1 / (NU + 1));
    for (let i = 0; i <= NU; i++) verts[at(i, NV)] = top.clone();
    // Lubang telinga: buang segitiga yang dekat pangkal telinga (diukur dari arah pusat helm)
    const holes = (A.helm.ears || []).map((e) => {
      const d = e.c.clone().sub(c);
      return { dir: d.clone().normalize(), ang: Math.atan2(e.r * 1.15, d.length()) };
    });
    const inHole = (...ids) => {
      const m = ids.reduce((a, id) => a.add(verts[id]), new THREE.Vector3()).normalize();
      return holes.some((h) => m.angleTo(h.dir) < h.ang);
    };
    for (let j = 0; j < NV; j++) for (let i = 0; i < NU; i++) {
      if (!inHole(at(i, j), at(i + 1, j), at(i, j + 1))) idx.push(at(i, j), at(i + 1, j), at(i, j + 1));
      if (!inHole(at(i + 1, j), at(i + 1, j + 1), at(i, j + 1))) idx.push(at(i + 1, j), at(i + 1, j + 1), at(i, j + 1));
    }
    const sg = new THREE.BufferGeometry().setFromPoints(verts);
    const uvs = [];
    for (let j = 0; j <= NV; j++) for (let i = 0; i <= NU; i++) uvs.push((i / NU) * 4, (j / NV) * 1.5);
    sg.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    sg.setIndex(idx);
    sg.computeVertexNormals();
    const shell = new THREE.Mesh(sg, tan);
    shell.material.side = THREE.DoubleSide;
    g.add(addOutline(shell, 0.014));
    // Titik pada tempurung (ikut penghalusan): interpolasi dari grid
    const onShell = (u, v, out = 0) => {
      const i = Math.round((((u % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) / (Math.PI * 2) * NU);
      const vm = vMin(u), j = Math.round(THREE.MathUtils.clamp((v - vm) / (1 - vm), 0, 1) * NV);
      const el = v * Math.PI / 2, p = verts[at(i, j)];
      const n = new THREE.Vector3(Math.sin(u) * Math.cos(el) * rx, Math.sin(el) * ry, Math.cos(u) * Math.cos(el) * rz).normalize();
      return { p: p.clone().addScaledVector(n, out), n };
    };
    const stick = (obj, u, v, out) => {
      const { p, n } = onShell(u, v, out);
      obj.position.copy(p);
      obj.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
      g.add(obj);
      return obj;
    };
    // Tepi karet hitam
    const rimPts = [];
    for (let i = 0; i < NU; i++) rimPts.push(verts[at(i, 0)].clone());
    g.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(rimPts, true), 112, 0.02 * S, 8, true), black));
    // Panel velcro atas + belakang-samping
    stick(rbox(0.32 * S, 0.2 * S, 0.012, velcro, 0.45), 0, 0.72, -0.002); // rata dengan kubah, tidak mencuat
    stick(rbox(0.3 * S, 0.2 * S, 0.02, velcro, 0.4), Math.PI * 0.78, 0.5, 0.01);
    stick(rbox(0.3 * S, 0.2 * S, 0.02, velcro, 0.4), -Math.PI * 0.78, 0.5, 0.01);
    // Rail samping mengikuti lengkung tempurung, di atas potongan high-cut
    for (const sx of [-1, 1]) {
      const pts = [];
      for (let i = 0; i <= 12; i++) { const u = sx * (0.6 + i * 0.13); pts.push(onShell(u, vMin(u) + 0.14, 0.03).p); }
      g.add(addOutline(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 32, 0.022 * S, 6), black), 0.006));
    }
    // Lampu di rail kanan (menghadap depan), strobo di rail kiri
    {
      const { p } = onShell(1.0, vMin(1.0) + 0.14, 0.09 * D);
      const torch = new THREE.Mesh(new THREE.CylinderGeometry(0.045 * D, 0.05 * D, 0.22 * D, 14), black);
      torch.rotation.x = Math.PI / 2;
      torch.position.copy(p);
      g.add(addOutline(torch, 0.008));
      const lens = new THREE.Mesh(new THREE.CircleGeometry(0.04 * D, 14), basic(0xfff4c2));
      lens.position.copy(p).add(new THREE.Vector3(0, 0, 0.11 * D + 0.003));
      g.add(lens);
      stick(rbox(0.11 * D, 0.09 * D, 0.07 * D, od, 0.3), -1.75, vMin(-1.75) + 0.22, 0.05);
    }
    // Shroud NVG (depan, tepat di atas tepi) + mount berengsel + NVG pilihan (binokular/monokular/4 tabung).
    // NVG dibangun dalam posisi TURUN: tiap tabung tepat di depan mata karakter (jarak & ukuran ikut mata),
    // lalu diputar pada engsel mount untuk posisi NAIK. Animasi naik/turun di loop (nvgRig).
    stick(rbox(0.3 * D, 0.17 * D, 0.035, black, 0.35), 0, 0.12, 0.015);
    const nvgType = A.nvg?.type || 'bino';
    if (nvgType !== 'none') {
      const m0 = onShell(0, 0.13, 0.06 * D);
      const mount = rbox(0.18 * D, 0.13 * D, 0.11 * D, black, 0.3);
      mount.position.copy(m0.p);
      g.add(addOutline(mount, 0.008));
      const H = m0.p.clone().add(new THREE.Vector3(0, -0.02 * D, 0.07 * D)); // engsel
      const pivot = new THREE.Group();
      pivot.position.copy(H);
      g.add(pivot);
      const put = (obj, worldLocal) => { obj.position.copy(worldLocal).sub(H); pivot.add(obj); return obj; };
      const eL = A.eyeL.clone().sub(c), eR = A.eyeR.clone().sub(c);
      const tr = THREE.MathUtils.clamp(A.eyeRad * 0.78, 0.055, 0.14); // jari-jari tabung ~ besar mata
      const L = Math.max(0.2, tr * 2.6); // panjang tabung
      const zEye = Math.max(eL.z, eR.z) + A.eyeRad * 0.9 + 0.05; // okuler sedikit di depan mata
      const tubeAt = (x, y, r, yaw = 0) => {
        const tg = new THREE.Group();
        const body = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 1.08, L, 20), black);
        body.rotation.x = Math.PI / 2;
        body.position.z = L / 2;
        tg.add(addOutline(body, 0.008));
        const ring = new THREE.Mesh(new THREE.TorusGeometry(r * 1.02, r * 0.14, 8, 24), ACC_MAT.od()); // cincin fokus
        ring.position.z = L * 0.78;
        tg.add(ring);
        const lens = new THREE.Mesh(new THREE.CircleGeometry(r * 0.82, 24), ACC_MAT.lensG()); // lensa objektif
        lens.position.z = L + 0.004;
        tg.add(lens);
        const glint = new THREE.Mesh(new THREE.CircleGeometry(r * 0.22, 12), basic(0xd8ffe4));
        glint.position.set(r * 0.3, r * 0.3, L + 0.006);
        tg.add(glint);
        const cup = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.95, r * 0.85, r * 0.6, 20, 1, true), ACC_MAT.od()); // karet okuler
        cup.material.side = THREE.DoubleSide;
        cup.rotation.x = Math.PI / 2;
        cup.position.z = -r * 0.25;
        tg.add(cup);
        tg.rotation.y = yaw;
        return put(tg, new THREE.Vector3(x, y, zEye));
      };
      const eyeY = (eL.y + eR.y) / 2;
      let xs;
      if (nvgType === 'mono') { tubeAt(eR.x, eR.y, tr); xs = [eR.x]; }
      else if (nvgType === 'quad') { // 2 tabung depan + 2 tabung samping menyerong keluar (panoramik)
        tubeAt(eL.x, eL.y, tr * 0.9); tubeAt(eR.x, eR.y, tr * 0.9);
        const out = Math.abs(eR.x - eL.x) * 0.5 + tr * 1.7;
        tubeAt(-out, eyeY + tr * 0.1, tr * 0.8, -0.4); tubeAt(out, eyeY + tr * 0.1, tr * 0.8, 0.4);
        xs = [-out, eL.x, eR.x, out];
      } else { tubeAt(eL.x, eL.y, tr); tubeAt(eR.x, eR.y, tr); xs = [eL.x, eR.x]; }
      // Jembatan di atas tabung + lengan ke engsel
      const x0 = Math.min(...xs), x1 = Math.max(...xs);
      const bridgeP = new THREE.Vector3((x0 + x1) / 2, eyeY + tr * 1.05, zEye + L * 0.35);
      put(addOutline(rbox(x1 - x0 + tr * 1.2, tr * 0.7, L * 0.5, black, 0.35), 0.008), bridgeP);
      const armTop = new THREE.Vector3(0, -0.01, 0.02);
      const armBot = bridgeP.clone().sub(H).add(new THREE.Vector3(-(x0 + x1) / 2, tr * 0.3, -L * 0.1));
      const arm = rbox(0.09 * D, Math.max(0.05, armTop.distanceTo(armBot)), 0.06 * D, black, 0.3);
      arm.position.copy(armTop).add(armBot).multiplyScalar(0.5);
      arm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), armTop.clone().sub(armBot).normalize());
      pivot.add(arm);
      const lever = rbox(0.05 * D, 0.1 * D, 0.03 * D, black, 0.3);
      lever.position.set(0.1 * D, -0.03 * D, 0.03 * D);
      pivot.add(lever);
      // Posisi naik: putar ke atas pada engsel sampai tabung menghadap ke atas, rapat di depan helm
      const down = !!A.nvg?.down;
      nvgRig = { pivot, upAng: -1.7, k: down ? 1 : 0, target: down ? 1 : 0 };
      pivot.rotation.x = down ? 0 : nvgRig.upAng;
    }
    // Pouch pemberat di belakang + baterai NVG di atasnya, kabel melintas di atas helm ke mount
    stick(rbox(0.36 * S, 0.24 * S, 0.11 * S, od, 0.3), Math.PI, 0.3, 0.06 * S);
    stick(rbox(0.22 * D, 0.12 * D, 0.08 * D, black, 0.35), Math.PI, 0.55, 0.045 * D);
    {
      const pts = [];
      for (let i = 0; i <= 14; i++) { const t = i / 14; pts.push(onShell(t < 0.5 ? Math.PI : 0.0001, t < 0.5 ? 0.55 + t * 0.9 : 1 - (t - 0.5) * 1.7, 0.035).p); }
      g.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 40, 0.011, 6), black));
    }
    // Tali bungee menyilang di atas kubah
    for (const sx of [-1, 1]) {
      const pts = [];
      for (let i = 0; i <= 16; i++) { const t = i / 16; pts.push(onShell(sx * (0.5 + t * 2.1), 0.35 + Math.sin(t * Math.PI) * 0.5, 0.02).p); }
      g.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 48, 0.012 * S, 6), ACC_MAT.strap()));
    }
    // Patch IR (kotak gelap mengilap) di atas-belakang + name tape di belakang
    stick(rbox(0.1 * S, 0.1 * S, 0.012, basic(0x3a3f46), 0.3), Math.PI * 0.9, 0.82, 0.004);
    stick(rbox(0.3 * S, 0.07 * S, 0.012, ACC_MAT.tanDark(), 0.3), Math.PI, 0.16, 0.006);
    if (state.settings?.patchText) stick(textPlane(state.settings.patchText.toUpperCase(), 0.28 * S, 0.06 * S, '#f1ead8'), Math.PI, 0.16, 0.014);
    // Sekrup shroud
    for (const [u, v] of [[-0.09, 0.08], [0.09, 0.08], [0, 0.2]]) stick(new THREE.Mesh(new THREE.SphereGeometry(0.014 * S, 8, 6), ACC_MAT.tanDark()), u, v, 0.03);
    // Headset komunikasi: cup di bawah potongan samping (di posisi telinga manusia), mic boom kanan
    for (const sx of [-1, 1]) {
      const u = sx * Math.PI / 2, base = onShell(u, vMin(u), 0).p;
      const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.16 * S, 0.16 * S, 0.11 * S, 24), od);
      cup.rotation.z = Math.PI / 2;
      cup.position.set(base.x + sx * 0.02, base.y - 0.13 * S, base.z * 0.5);
      g.add(addOutline(cup, 0.01));
      // tali dagu: dari depan cup menyerong ke bawah
      const strap = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.32 * S, 0.06 * S), ACC_MAT.strap());
      strap.position.set(cup.position.x - sx * 0.03, cup.position.y - 0.22 * S, cup.position.z + 0.12 * S);
      strap.rotation.set(-0.25, 0, sx * 0.2);
      g.add(strap);
      // adaptor rail -> cup headset (lengan hitam pendek)
      const arm = rbox(0.05 * S, 0.16 * S, 0.05 * S, black, 0.3);
      arm.position.set(cup.position.x, cup.position.y + 0.12 * S, cup.position.z - 0.03);
      g.add(arm);
      // gesper di ujung tali dagu
      const buckle = rbox(0.06 * S, 0.05 * S, 0.035, black, 0.3);
      buckle.position.set(strap.position.x + sx * -0.02, strap.position.y - 0.16 * S, strap.position.z + 0.05 * S);
      g.add(buckle);
      if (sx > 0) {
        const p0 = cup.position.clone().add(new THREE.Vector3(0.04, -0.03, 0.06 * S));
        const pts = [p0, p0.clone().add(new THREE.Vector3(0.0, -0.12 * S, 0.22 * S)), p0.clone().add(new THREE.Vector3(-0.22 * S, -0.2 * S, 0.42 * S))];
        g.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 16, 0.017, 6), black));
        const mic = new THREE.Mesh(new THREE.SphereGeometry(0.042 * S, 12, 10), black);
        mic.position.copy(pts[2]);
        g.add(mic);
      }
    }
    g.position.copy(c);
  },
  // Headphone: bando melengkung di atas kepala + dua bantalan di samping
  headphones(A, g) {
    const c = new THREE.Vector3(0, Math.min(A.eyeMid.y - 0.05, A.top.y - 0.1), A.phoneZ); // bando lewat puncak, bukan dahi
    // Bando melewati atas kepala DAN atas mata (mata kadal menonjol di atas kepala)
    const rx = Math.max(A.halfW, Math.abs(A.eyeR.x) + A.eyeRad) + 0.04;
    const ry = Math.max(Math.max(A.top.y, A.eyeMid.y + A.eyeRad) - c.y + 0.06, rx * 0.8);
    const pts = [];
    for (let i = 0; i <= 24; i++) { const a = (i / 24) * Math.PI; pts.push(new THREE.Vector3(Math.cos(a) * rx, Math.sin(a) * ry, 0)); }
    const band = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 40, 0.035, 8), ACC_MAT.phone());
    g.add(addOutline(band, 0.01));
    for (const sx of [-1, 1]) {
      const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.09, 24), ACC_MAT.phone());
      cup.rotation.z = Math.PI / 2;
      cup.position.set(sx * (rx + 0.02), 0, 0);
      g.add(addOutline(cup, 0.01));
      const pad = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.03, 20), ACC_MAT.cushion());
      pad.rotation.z = Math.PI / 2;
      pad.position.set(sx * (rx - 0.035), 0, 0);
      g.add(pad);
    }
    g.position.copy(c);
  },
};
// ---------- Pakaian badan (plate carrier), ditempel ke tulang badan ----------
let bodyAnchor = null, outfitGroup = null, outfitId = 'none';
function measureBodyAnchor(m, bodyBone) {
  const body = m.getObjectByName('Body');
  const mouth = m.getObjectByName('MouthOpen') || m.getObjectByName('MouthRim');
  if (!body || !mouth) return null;
  const rc = new THREE.Raycaster();
  const bodyP = [proxyOf(body), ...['Belly', 'Pants'].map((n) => m.getObjectByName(n)).filter(Boolean).map((o) => proxyOf(o))];
  const cast = (o, d) => { rc.set(o, d); return rc.intersectObjects(bodyP, false)[0] || null; };
  const chin = new THREE.Box3().setFromObject(mouth).min.y; // origin objek mulut di (0,0,0) -> pakai kotak geometrinya
  const cfg = (charCfg && charCfg.acc) || {};
  // Anatomi: plate carrier menggantung dari bahu (tempat lengan menempel), tidak menutupi dagu,
  // lebarnya selebar jarak antar bahu tapi tidak melebihi badan.
  const shoulderY = ROOT_Y + ST.sy + lift;
  const yTop = Math.min(chin - 0.07, shoulderY + 0.1) + (cfg.plateDy ?? 0);
  const widthAt = (y) => { const h = cast(new THREE.Vector3(10, y, 0), new THREE.Vector3(-1, 0, 0)); return h ? h.point.x : 0.6; };
  const halfW = Math.min(widthAt(yTop - 0.1), widthAt(yTop - 0.3));
  return { bone: bodyBone, toBone: bodyBone.matrixWorld.clone().invert(), cast, yTop, halfW, shoulderX: ST.sx, scale: cfg.plateScale ?? 1 };
}
/** Kain membungkus badan: grid (sudut keliling a, tinggi y) -> sinar dari luar menuju sumbu badan. */
function wrapCloth(B, { a0, a1, yT, yB, off, mat, nx = 24, ny = 12 }) {
  const pg = new THREE.PlaneGeometry(1, 1, nx, ny), pp = pg.attributes.position;
  const lastR = new Array(nx + 1).fill(0.3);
  for (let row = 0; row <= ny; row++) for (let col = 0; col <= nx; col++) {
    const i = row * (nx + 1) + col;
    const u = pp.getX(i) + 0.5, v = pp.getY(i) + 0.5;
    const a = a0 + (a1 - a0) * u, y = yB + v * (yT - yB);
    const dir = new THREE.Vector3(Math.sin(a), 0, Math.cos(a));
    const hit = B.cast(new THREE.Vector3(0, y, 0).addScaledVector(dir, 10), dir.clone().negate());
    const r = hit ? Math.hypot(hit.point.x, hit.point.z) : lastR[col];
    lastR[col] = r;
    pp.setXYZ(i, dir.x * (r + off), y, dir.z * (r + off));
  }
  pg.computeVertexNormals();
  const m = new THREE.Mesh(pg, mat);
  m.material.side = THREE.DoubleSide;
  return m;
}
/** Ujung bawah torso (di garis tengah depan), dibatasi supaya tidak menembus lantai/nampan. */
function torsoBottom(B, x = 0.2) {
  for (let y = B.yTop; y > B.yTop - 1.3; y -= 0.02) if (!B.cast(new THREE.Vector3(x, y, 10), new THREE.Vector3(0, 0, -1))) return y + 0.03;
  return B.yTop - 1.3;
}
/** Warna lengan manusia saat memakai pakaian (lengan ikut warna kain). */
const OUTFIT_SLEEVE = { hoodie: 0x8fa6c9, jacket: 0x3b4a3a, tee: 0xf2efe8 };
function clothBase(B, color, back = true) {
  const yT = B.yTop + 0.05, yB = torsoBottom(B);
  return { yT, yB, mat: toon(color), a: back ? Math.PI : 2.2 };
}
const OUTFITS = {
  none: null,
  // Hoodie: kain membungkus badan, tudung terlipat di belakang leher, kantong kanguru, tali serut
  hoodie(B, g) {
    const { yT, yB, mat } = clothBase(B, OUTFIT_SLEEVE.hoodie);
    g.add(addOutline(wrapCloth(B, { a0: -Math.PI, a1: Math.PI, yT, yB, off: 0.035, mat }), 0.012));
    const rib = toon(0x7b91b3);
    g.add(wrapCloth(B, { a0: -Math.PI, a1: Math.PI, yT: yB + 0.07, yB, off: 0.045, mat: rib, ny: 2 })); // karet bawah
    g.add(addOutline(wrapCloth(B, { a0: -0.55, a1: 0.55, yT: yB + (yT - yB) * 0.45, yB: yB + 0.09, off: 0.05, mat: toon(0x8299bd), ny: 6, nx: 10 }), 0.008));
    // Tudung: gulungan tebal di belakang leher
    const hb = B.cast(new THREE.Vector3(0, yT - 0.02, -10), new THREE.Vector3(0, 0, 1));
    const hood = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 18), mat);
    hood.scale.set(B.halfW * 0.75, 0.2, 0.2);
    hood.position.set(0, yT + 0.02, (hb ? hb.point.z : -0.3) - 0.08);
    g.add(addOutline(hood, 0.012));
    // Tali serut
    const front = B.cast(new THREE.Vector3(0, yT - 0.06, 10), new THREE.Vector3(0, 0, -1));
    const fz = (front ? front.point.z : 0.4) + 0.05;
    for (const sx of [-1, 1]) {
      const p0 = new THREE.Vector3(sx * 0.1, yT - 0.04, fz);
      g.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([p0, p0.clone().add(new THREE.Vector3(sx * 0.01, -0.14, 0.02)), p0.clone().add(new THREE.Vector3(0, -0.26, 0.01))]), 12, 0.012, 6), toon(0xf4f1ea)));
      const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.05, 8), ACC_MAT.black());
      tip.position.copy(p0).add(new THREE.Vector3(0, -0.29, 0.01));
      g.add(tip);
    }
  },
  // Jaket bomber: dua panel depan terbuka (kaos terlihat), kerah, ritsleting, karet pinggang
  jacket(B, g) {
    const { yT, yB, mat } = clothBase(B, OUTFIT_SLEEVE.jacket);
    for (const sx of [-1, 1]) {
      const a0 = sx > 0 ? 0.22 : -Math.PI, a1 = sx > 0 ? Math.PI : -0.22;
      g.add(addOutline(wrapCloth(B, { a0, a1, yT, yB, off: 0.04, mat }), 0.012));
      // ritsleting di tepi depan
      const pts = [];
      for (let i = 0; i <= 8; i++) {
        const y = yB + (yT - yB) * (i / 8), d = new THREE.Vector3(Math.sin(sx * 0.22), 0, Math.cos(0.22));
        const h = B.cast(new THREE.Vector3(0, y, 0).addScaledVector(d, 10), d.clone().negate());
        if (h) pts.push(new THREE.Vector3(0, y, 0).addScaledVector(d, Math.hypot(h.point.x, h.point.z) + 0.05));
      }
      if (pts.length > 2) g.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.012, 6), toon(0xb8a46a)));
      // kerah terlipat
      const collar = rbox(0.2, 0.12, 0.04, toon(0x2f3b2e), 0.4);
      const d = new THREE.Vector3(Math.sin(sx * 0.45), 0, Math.cos(0.45));
      const h = B.cast(new THREE.Vector3(0, yT - 0.03, 0).addScaledVector(d, 10), d.clone().negate());
      collar.position.copy(h ? h.point : new THREE.Vector3(sx * 0.2, yT, 0.3)).addScaledVector(d, 0.07);
      collar.lookAt(collar.position.clone().add(d));
      collar.rotateZ(sx * 0.5);
      g.add(addOutline(collar, 0.008));
    }
    g.add(wrapCloth(B, { a0: -Math.PI, a1: Math.PI, yT: yB + 0.07, yB, off: 0.05, mat: toon(0x8a3b2c), ny: 2 })); // karet pinggang
  },
  // Kaos bersablon: tulisan dari pengaturan (Pakaian > Ubah teks)
  tee(B, g) {
    const { yT, yB, mat } = clothBase(B, OUTFIT_SLEEVE.tee);
    g.add(addOutline(wrapCloth(B, { a0: -Math.PI, a1: Math.PI, yT, yB, off: 0.03, mat }), 0.01));
    const text = (state.settings?.shirtText || 'MOCHI').toUpperCase();
    const { tex, aspect } = textTexture(text, '#e2566b', 88);
    const ph = Math.min((yT - yB) * 0.3, 0.9 / aspect);
    const span = Math.min(1.1, ph * aspect / Math.max(0.3, B.halfW)); // sudut yang dibutuhkan tulisan
    const print = wrapCloth(B, { a0: -span / 2, a1: span / 2, yT: (yT + yB) / 2 + ph * 0.6, yB: (yT + yB) / 2 - ph * 0.4, off: 0.036, mat: basic(0xffffff, { map: tex, transparent: true, depthWrite: false }), nx: 12, ny: 4 });
    g.add(print);
  },
  // Syal rajut melingkar di leher + ujung menjuntai di depan
  scarf(B, g) {
    const y = B.yTop + 0.02, knit = toon(0xd9534f), stripe = toon(0xf4f1ea);
    const ring = [];
    for (let i = 0; i < 28; i++) {
      const a = (i / 28) * Math.PI * 2, d = new THREE.Vector3(Math.sin(a), 0, Math.cos(a));
      const h = B.cast(new THREE.Vector3(0, y, 0).addScaledVector(d, 10), d.clone().negate());
      ring.push(new THREE.Vector3(0, y, 0).addScaledVector(d, (h ? Math.hypot(h.point.x, h.point.z) : 0.4) + 0.06));
    }
    g.add(addOutline(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ring, true), 96, 0.085, 12, true), knit), 0.012));
    const p0 = ring[2].clone();
    const tail = [p0, p0.clone().add(new THREE.Vector3(0.03, -0.2, 0.06)), p0.clone().add(new THREE.Vector3(0.02, -0.45, 0.06))];
    const t = rbox(0.17, 0.42, 0.05, knit, 0.4);
    t.position.copy(tail[1]).add(new THREE.Vector3(0, -0.05, 0.02));
    t.rotation.set(-0.15, 0, 0.12);
    g.add(addOutline(t, 0.01));
    for (const dy of [-0.08, 0.04]) {
      const st = new THREE.Mesh(new THREE.BoxGeometry(0.172, 0.04, 0.052), stripe);
      st.position.set(0, dy - 0.1, 0);
      t.add(st);
    }
    for (let i = -2; i <= 2; i++) { // rumbai
      const f = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.07, 5), knit);
      f.position.set(i * 0.035, -0.24, 0);
      t.add(f);
    }
  },
  // Plate carrier: panel depan menempel lengkung dada, tali bahu, cummerbund, tiga pouch magasin,
  // pouch admin, panel velcro, pegangan tarik.
  carrier(B, g) {
    const w = Math.min(B.halfW * 0.8, B.shoulderX * 0.95, 0.62) * B.scale, k = w / 0.5, off = 0.045;
    // Panjang pelat dibatasi ujung bawah torso (badan pendek seperti axolotl): pindai ke bawah di garis tengah
    let bottom = B.yTop - w * 1.15;
    for (let y = B.yTop; y > B.yTop - w * 1.15; y -= 0.02) {
      if (!B.cast(new THREE.Vector3(w * 0.6, y, 10), new THREE.Vector3(0, 0, -1))) { bottom = y + 0.04; break; }
    }
    const h = Math.max(B.yTop - bottom, w * 0.6);
    const tan = ACC_MAT.tan(), velcro = ACC_MAT.velcro(), od = ACC_MAT.od(), black = ACC_MAT.black();
    const yT = B.yTop, yB = yT - h;
    // Sinar dari depan; kalau meleset di tepi badan, geser ke dalam sampai kena (panel membungkus sisi badan)
    const hitFront = (x, y) => {
      for (let i = 0; i < 8; i++, x *= 0.88) { const h = B.cast(new THREE.Vector3(x, y, 10), new THREE.Vector3(0, 0, -1)); if (h) return h; }
      return null;
    };
    // Panel depan: grid sinar dari depan -> permukaan dada, digeser keluar sepanjang normal
    const nx = 14, ny = 14, pg = new THREE.PlaneGeometry(1, 1, nx, ny), pp = pg.attributes.position;
    const nrm = new THREE.Vector3();
    for (let i = 0; i < pp.count; i++) {
      const u = pp.getX(i), v = pp.getY(i) + 0.5;
      const topRound = v > 0.85 ? 1 - Math.pow((v - 0.85) / 0.15, 2) * 0.25 : 1; // sudut atas membulat
      const x = u * 2 * w * topRound, y = yB + v * h;
      const hit = hitFront(x, y);
      if (hit) { nrm.copy(hit.face.normal).transformDirection(hit.object.matrixWorld); pp.setXYZ(i, hit.point.x + nrm.x * off, hit.point.y + nrm.y * off, hit.point.z + nrm.z * off); }
      else pp.setXYZ(i, x, y, 0.5);
    }
    pg.computeVertexNormals();
    const panel = new THREE.Mesh(pg, tan);
    panel.material.side = THREE.DoubleSide;
    g.add(addOutline(panel, 0.012));
    // Titik di atas panel (u: -1..1, v: 0..1) + normal, untuk menempel pouch
    const at = (u, v, out = 0) => {
      const hit = hitFront(u * w, yB + v * h);
      if (!hit) return { p: new THREE.Vector3(u * w, yB + v * h, 0.6), n: new THREE.Vector3(0, 0, 1) };
      const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
      return { p: hit.point.clone().addScaledVector(n, off + out), n };
    };
    const stick = (obj, u, v, depth) => {
      const { p, n } = at(u, v, depth / 2);
      obj.position.copy(p);
      obj.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
      g.add(obj);
      return obj;
    };
    // Tiga pouch magasin di bawah + magasin mencuat
    for (const u of [-0.6, 0, 0.6]) {
      const d = 0.07 * k;
      addOutline(stick(rbox(0.25 * w, 0.36 * h, d, od, 0.25), u, 0.24, d), 0.01);
      const mag = rbox(0.16 * w, 0.12 * h, d * 0.6, black, 0.2);
      const { p, n } = at(u, 0.45, d * 0.5);
      mag.position.copy(p); mag.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
      g.add(mag);
      const flap = rbox(0.26 * w, 0.07 * h, d * 1.05, od, 0.3);
      const f = at(u, 0.4, d * 0.55);
      flap.position.copy(f.p); flap.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), f.n);
      g.add(flap);
    }
    // Pinggiran jahitan (binding) mengelilingi panel
    {
      const edge = [];
      const N = 40;
      const perim = (t) => { // keliling persegi (u, v) searah jarum jam
        const q = t * 4, f = q % 1;
        return q < 1 ? [-1 + 2 * f, 1] : q < 2 ? [1, 1 - f] : q < 3 ? [1 - 2 * f, 0] : [-1, f];
      };
      for (let i = 0; i < N; i++) { const [u, v] = perim(i / N); edge.push(at(u * 0.98, Math.min(0.99, Math.max(0.01, v)), 0.006).p); }
      g.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(edge, true), 120, 0.014 * k, 6, true), ACC_MAT.tanDark()));
    }
    // Webbing MOLLE: baris-baris strip di setengah bawah panel (di balik pouch)
    for (const v of [0.08, 0.2, 0.32, 0.44]) {
      for (let i = -3; i <= 3; i++) stick(rbox(0.22 * w, 0.045 * h, 0.012, ACC_MAT.tanDark(), 0.3), i * 0.28, v, 0.006);
    }
    // Panel velcro (tempat patch) + patch bendera generik + name tape + pouch admin kecil
    stick(rbox(0.7 * w, 0.18 * h, 0.012, velcro, 0.4), 0, 0.8, 0.012);
    stick(rbox(0.22 * w, 0.075 * h, 0.014, basic(0xd9483b), 0.2), -0.42, 0.835, 0.02);
    stick(rbox(0.22 * w, 0.075 * h, 0.014, basic(0xf4f1ea), 0.2), -0.42, 0.765, 0.02);
    stick(rbox(0.36 * w, 0.1 * h, 0.014, ACC_MAT.tanDark(), 0.3), 0.3, 0.8, 0.02);
    if (state.settings?.patchText) stick(textPlane(state.settings.patchText.toUpperCase(), 0.34 * w, 0.085 * h, '#f1ead8'), 0.3, 0.8, 0.04);
    addOutline(stick(rbox(0.5 * w, 0.2 * h, 0.05 * k, od, 0.3), 0, 0.59, 0.05 * k), 0.008);
    // Tourniquet: silinder hitam dengan tab merah, terikat di panel atas kanan
    {
      const { p, n } = at(0.72, 0.62, 0.035 * k);
      const tq = new THREE.Group();
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.03 * k, 0.03 * k, 0.24 * k, 12), black);
      tq.add(addOutline(body, 0.006));
      const tab = rbox(0.05 * k, 0.04 * k, 0.03 * k, basic(0xd9483b), 0.3);
      tab.position.y = 0.13 * k;
      tq.add(tab);
      tq.position.copy(p);
      tq.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.3));
      g.add(tq);
    }
    // Tali bahu: dari sudut atas panel naik mengikuti permukaan badan ke belakang
    for (const sx of [-1, 1]) {
      const pts = [];
      for (let i = 0; i <= 3; i++) { // pendek: naik sedikit lalu menghilang ke arah bahu/lengan
        const y = yT - 0.02 + i * 0.05;
        const hit = hitFront(sx * w * (0.7 + i * 0.08), y);
        if (!hit) break;
        const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
        pts.push(hit.point.clone().addScaledVector(n, off * 0.8));
      }
      if (pts.length >= 2) {
        const strap = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 16, 0.035 * k, 6), tan);
        g.add(addOutline(strap, 0.008));
      }
    }
    // Cummerbund: pita melingkar di sisi badan setinggi pouch
    const band = [];
    const yc = yB + h * 0.3;
    const axis = new THREE.Vector3(0, yc, 0);
    for (let i = 0; i <= 40; i++) {
      const a = -Math.PI * 0.5 + (i / 40) * Math.PI * 2;
      const dir = new THREE.Vector3(Math.sin(a), 0, Math.cos(a));
      const hit = B.cast(axis.clone().addScaledVector(dir, 10), dir.clone().negate());
      if (hit) band.push(hit.point.clone().addScaledVector(dir, off * 0.7));
    }
    if (band.length > 8) {
      // pita lebar = tabung pipih (diskalakan tinggi) mengikuti keliling badan
      const cb = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(band, true), 80, 0.03, 8, true), tan);
      cb.position.y = yc; cb.scale.set(1, 4 * k, 1); cb.geometry.translate(0, -yc, 0);
      g.add(cb);
    }
    // Bantalan bahu di atas tali
    for (const sx of [-1, 1]) {
      const hit = hitFront(sx * w * 0.86, yT + 0.1);
      if (hit) {
        const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
        const pad = rbox(0.13 * k, 0.16 * k, 0.05 * k, tan, 0.45);
        pad.position.copy(hit.point).addScaledVector(n, off + 0.02);
        pad.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
        g.add(addOutline(pad, 0.008));
      }
    }
    // Pouch di cummerbund (sisi badan): radio + antena di satu sisi, IFAK (palang merah) di sisi lain
    for (const sx of [-1, 1]) {
      const dir = new THREE.Vector3(sx, 0, 0.35).normalize();
      const hit = B.cast(new THREE.Vector3(0, yc, 0).addScaledVector(dir, 10), dir.clone().negate());
      if (!hit) continue;
      const pouch = rbox(0.16 * k, 0.24 * k, 0.11 * k, od, 0.3);
      pouch.position.copy(hit.point).addScaledVector(dir, off + 0.07 * k);
      pouch.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
      g.add(addOutline(pouch, 0.008));
      if (sx > 0) { // radio + antena melengkung ke atas
        const top = pouch.position.clone().add(new THREE.Vector3(0, 0.13 * k, 0));
        const knob = new THREE.Mesh(new THREE.CylinderGeometry(0.018 * k, 0.018 * k, 0.05 * k, 8), black);
        knob.position.copy(top);
        g.add(knob);
        const pts = [top, top.clone().add(new THREE.Vector3(0.02, 0.2 * k, -0.04)), top.clone().add(new THREE.Vector3(-0.02, 0.42 * k, -0.12))];
        g.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 16, 0.009 * k + 0.003, 6), black));
      } else { // IFAK: palang merah
        for (const [bw, bh] of [[0.08, 0.025], [0.025, 0.08]]) {
          const bar = new THREE.Mesh(new THREE.BoxGeometry(bw * k, bh * k, 0.01), basic(0xd9483b));
          bar.position.copy(pouch.position).addScaledVector(dir, 0.055 * k + 0.006);
          bar.quaternion.copy(pouch.quaternion);
          g.add(bar);
        }
      }
      // gesper cummerbund di tepi panel
      const clip = rbox(0.05 * k, 0.07 * k, 0.025 * k, black, 0.3);
      clip.position.copy(at(sx * 1.0, 0.28, 0.02).p);
      g.add(clip);
    }
    // Pegangan tarik di atas panel (drag handle)
    const handleP = at(0, 0.93, 0.02);
    const handle = new THREE.Mesh(new THREE.TorusGeometry(0.07 * k, 0.018, 6, 16, Math.PI), black);
    handle.position.copy(handleP.p);
    g.add(handle);
  },
};
function setOutfit(id) {
  outfitId = OUTFITS[id] ? id : 'none';
  if (outfitGroup) {
    outfitGroup.removeFromParent();
    const shared = new Set(outlineCache.values());
    outfitGroup.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); if (!shared.has(o.material)) o.material.dispose(); } });
    outfitGroup = null;
  }
  const build = OUTFITS[outfitId];
  if (!build || !bodyAnchor) return;
  const B = atRestPose(() => measureBodyAnchor(model, bodyAnchor.bone)) || bodyAnchor; // ukur di pose diam
  const inner = new THREE.Group();
  atRestPose(() => build(B, inner));
  outfitGroup = new THREE.Group();
  outfitGroup.matrixAutoUpdate = false;
  outfitGroup.matrix.copy(B.toBone);
  outfitGroup.add(inner);
  bodyAnchor.bone.add(outfitGroup);
}
/** Jalankan fn dengan karakter di pose diam (tulang kepala/badan rest, tanpa condong, napas, atau putaran),
 *  supaya pengukuran berbasis sinar konsisten dengan arah depan karakter; pose dikembalikan sesudahnya. */
function atRestPose(fn) {
  const saved = { rz: root.rotation.z, rot: charG.rotation.clone(), sc: charG.scale.clone(),
    hq: headRig?.bone.quaternion.clone(), bq: bodyRig?.bone.quaternion.clone() };
  root.rotation.z = 0; charG.rotation.set(0, 0, 0); charG.scale.set(1, 1, 1);
  if (headRig) headRig.bone.quaternion.copy(headRig.base);
  if (bodyRig) bodyRig.bone.quaternion.copy(bodyRig.base);
  scene.updateMatrixWorld(true);
  try { return fn(); } finally {
    root.rotation.z = saved.rz; charG.rotation.copy(saved.rot); charG.scale.copy(saved.sc);
    if (headRig) headRig.bone.quaternion.copy(saved.hq);
    if (bodyRig) bodyRig.bone.quaternion.copy(saved.bq);
    scene.updateMatrixWorld(true);
  }
}
function disposeAcc() {
  nvgRig = null;
  if (!accGroup) return;
  accGroup.removeFromParent();
  const shared = new Set(outlineCache.values()); // garis tepi dipakai bersama, jangan dilepas
  accGroup.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); if (!shared.has(o.material)) o.material.dispose(); } });
  accGroup = null;
}
/** Pasang aksesori `id` pada karakter sekarang (null/none = lepas). */
function setAccessory(id) {
  accId = ACCESSORIES[id] ? id : 'none';
  disposeAcc();
  // Jambul rambut (manusia) disembunyikan saat memakai helm/topi supaya tidak menembus
  refreshHair();
  const build = ACCESSORIES[accId];
  if (!build || !accAnchor) return;
  if (accId === 'helmet') { // dibentuk dari mesh kepala -> ukur ulang di pose diam
    const live = atRestPose(() => measureAccAnchor(model, accAnchor.headBone));
    nvgBuilt = state.settings?.nvg || 'bino';
    if (live) live.nvg = { type: nvgBuilt, down: !!state.settings?.nvgDown };
    if (live) { const inner = new THREE.Group(); atRestPose(() => build(live, inner)); return mountAcc(inner, live.toBone); }
  }
  // Bangun di koordinat dunia saat pose diam, lalu tempel ke tulang kepala (attach mempertahankan posisi dunia)
  const inner = new THREE.Group(); // dibangun dalam koordinat dunia saat pengukuran
  build(accAnchor, inner);
  mountAcc(inner, accAnchor.toBone);
}
function mountAcc(inner, toBone) {
  inner.traverse((o) => { if (o.isMesh) o.castShadow = false; });
  accGroup = new THREE.Group(); // dunia-saat-ukur -> ruang lokal tulang kepala
  accGroup.matrixAutoUpdate = false;
  accGroup.matrix.copy(toBone);
  accGroup.add(inner);
  accAnchor.headBone.add(accGroup);
}

let model, puffMeshes = [], headRig, bodyRig, eyes, brows, ears, mouthParts, mouthLines, nose, tail, charCfg;
let paws = null;
let charTop = 2.4;

async function loadCharacter(id) {
  if (!CHARS[id]) id = 'hamster';
  if (id === charId || id === loadingId) return;
  loadingId = id;
  if (!glbCache.has(id)) glbCache.set(id, loader.loadAsync(`models/${id}.glb`));
  let gltf;
  try { gltf = await glbCache.get(id); } catch (err) { glbCache.delete(id); loadingId = null; console.error(err); return; }
  if (loadingId !== id) return; // sudah diganti lagi selama memuat

  // Klon supaya bisa dipakai ulang dari cache (SkinnedMesh butuh klon yang mempertahankan skeleton).
  const m = cloneSkinned(gltf.scene);
  const pawTemplate = m.getObjectByName('Paw');
  pawTemplate.removeFromParent();
  pawTemplate.position.set(0, 0, 0);

  // Lepas karakter lama
  if (model) charG.remove(model);
  for (const l of mouthLines || []) l.geometry.dispose(); // klon dari prepSmile
  for (const mp of mouthParts || []) mp.material.dispose(); // klon dua sisi
  for (const m of mouthExtras.splice(0)) m.dispose();
  if (paws) for (const p of Object.values(paws)) { scene.remove(p.arm, p.paw); p.arm.geometry.dispose(); }
  charSolids = [];
  morphPairs = [];

  dressModel(m);
  dressModel(pawTemplate);
  charSolids = charSolids.filter((o) => !pawTemplate.getObjectById(o.id));
  charG.add(m);
  // Hitung rest pose tanpa rotasi root/napas sementara
  const keepRot = root.rotation.z, keepScale = charG.scale.clone();
  root.rotation.z = 0; charG.scale.set(1, 1, 1);
  scene.updateMatrixWorld(true);

  const part = (name) => m.getObjectByName(name);
  model = m;
  charId = id;
  loadingId = null;
  charCfg = CHARS[id];
  // Badan + lapisan pola warna (Belly) sama-sama punya shape key CheekPuff
  puffMeshes = []; m.traverse((o) => { if (o.isMesh && o.morphTargetDictionary?.CheekPuff !== undefined && !o.material.side) puffMeshes.push(o); });
  headRig = boneDriver(part('head'));
  bodyRig = boneDriver(part('body'));
  eyes = SIDES.map(([s, side]) => {
    const open = part(`EyeOpen_${s}`);
    // Mata bola (kadal, axolotl): bola putih tetap, pupil yang melirik & berkedip
    const pupil = part(`Pupil_${s}`);
    const p = pupil && { obj: pupil, base: pupil.position.clone(), scale: pupil.scale.clone(), reach: pupil.position.length() * 0.32 };
    return { side, open, pupil: p, closed: part(`EyeClosed_${s}`), happy: part(`EyeHappy_${s}`), base: open.position.clone(), scale: open.scale.clone() };
  });
  brows = SIDES.map(([s, side]) => {
    const brow = part(`Brow_${s}`);
    return { side, brow, pos: brow.position.clone(), quat: brow.quaternion.clone() };
  });
  ears = SIDES.map(([s, side]) => ({ side, ear: part(`Ear_${s}`) })).filter((e) => e.ear)
    .map((e) => ({ ...e, base: e.ear.quaternion.clone(), t: 1 }));
  // Mulut terbuka (tepi, rongga, lidah) dibuka lewat shape key "Open"; garis mulut tertutup disembunyikan saat terbuka.
  mouthParts = ['MouthRim', 'MouthOpen', 'MouthTongue'].map(part).filter((o) => o?.morphTargetInfluences);
  for (const mp of mouthParts) { // permukaan mulut di model hasil ekspor menghadap ke dalam → gambar dua sisi
    const base = mp.material;
    mp.material = base.clone();
    mp.material.color = base.color; // warna tetap ikut skin (objek Color dipakai bersama)
    mp.material.side = THREE.DoubleSide;
    // Lapisan warna wajah/perut (Belly) menempel sedikit di atas mulut, jadi mulut tertutup & warnanya nyaru.
    // Mulut digambar sesudah badan tanpa uji kedalaman (urutan: tepi -> rongga -> lidah).
    Object.assign(mp.material, { depthTest: false, depthWrite: false });
    mp.renderOrder = 20 + ['MouthRim', 'MouthOpen', 'MouthTongue'].indexOf(mp.name);
  }
  m.traverse((o) => { // gigi kelinci tetap di depan mulut terbuka
    if (o.isMesh && o.name.startsWith('Tooth_')) {
      const base = o.material;
      o.material = base.clone();
      o.material.color = base.color;
      o.material.depthTest = false;
      o.renderOrder = 26;
      mouthExtras.push(o.material);
    }
  });
  mouthLines = [];
  m.traverse((o) => { if (o.isMesh && o.name.startsWith('Mouth_')) mouthLines.push(o); });
  for (const l of mouthLines) prepSmile(l);
  buildRoundMouth();
  accGroup = null; // aksesori lama ikut terlepas bersama model lama
  scene.updateMatrixWorld(true);
  accAnchor = measureAccAnchor(m, part('head'));
  outfitGroup = null;
  bodyAnchor = measureBodyAnchor(m, part('body'));
  nose = part('Nose');
  tail = part('Tail') ? boneDriver(part('Tail')) : null;

  applyStand(charCfg.stand);
  const box = new THREE.Box3().setFromObject(m);
  charTop = box.max.y;
  const prev = paws;
  paws = { left: makeArm('left', pawTemplate, prev?.left), right: makeArm('right', pawTemplate, prev?.right) };
  for (const p of Object.values(paws)) charSolids.push(...p.solid);
  root.rotation.z = keepRot; charG.scale.copy(keepScale);
  if (state.settings) applySkin(id, state.settings.skin);
  refreshHair();
  setAccessory(state.settings?.accessory || accId);
  setOutfit(state.settings?.outfit || outfitId);
}
const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3());
function placeArm(p, pawPos) {
  const s = shoulderOf(p.side);
  const end = pawPos.clone().add(new THREE.Vector3(0, 0.02, -0.1));
  const side = screenX(p.side);
  const up = THREE.MathUtils.clamp((end.y - s.y) * 0.25, 0, 0.3); // lengan terangkat: siku keluar ke samping
  curve.v0.copy(s);
  curve.v2.copy(end);
  curve.v1.copy(s).lerp(end, 0.5).add(new THREE.Vector3(side * (0.14 + up), 0.28 - up * 0.6, -0.02));
  const geo = new THREE.TubeGeometry(curve, 18, charCfg?.arm || 0.13, 10, false);
  p.arm.geometry.dispose();
  p.arm.geometry = geo;
  p.outline.geometry = geo;
  p.paw.position.copy(pawPos);
}

// ---------- Teks melayang: Zzz, floating keys, keringat ----------
const texCache = new Map();
function textTexture(text, fill, size = 88) {
  const key = `${text}|${fill}|${size}`;
  if (texCache.has(key)) return texCache.get(key);
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  const font = `900 ${size}px "Segoe UI", "Arial Rounded MT Bold", system-ui, sans-serif`;
  g.font = font;
  c.width = Math.max(Math.ceil(g.measureText(text).width) + 40, 128);
  c.height = 128;
  g.font = font;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineJoin = 'round';
  g.lineWidth = 16;
  g.strokeStyle = '#3a2a1e';
  g.strokeText(text, c.width / 2, 68);
  g.fillStyle = fill;
  g.fillText(text, c.width / 2, 68);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const entry = { tex: t, aspect: c.width / c.height };
  texCache.set(key, entry);
  return entry;
}

const zs = [];
function spawnZ() {
  const { tex } = textTexture('z', '#ffffff', 80);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  scene.add(s);
  zs.push({ s, t: 0 });
}

const floats = [];
const CRIT = new Set(['↵', '⌫', '␣']);
const FLOAT_COLORS = ['#ffffff', '#fff3b0', '#c8f0ff', '#ffd6e8'];
function spawnFloat(label, from) {
  if (!label || state.settings.floatKeys === false) return;
  const crit = CRIT.has(label) || label.length > 1;
  const color = crit ? '#ffb02e' : FLOAT_COLORS[Math.floor(Math.random() * FLOAT_COLORS.length)];
  const { tex, aspect } = textTexture(label, color, crit ? 80 : 92);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }));
  s.renderOrder = 10;
  scene.add(s);
  floats.push({ s, t: 0, from: from.clone(), vx: (Math.random() - 0.5) * 0.7, base: crit ? 0.42 : 0.34, aspect });
  if (floats.length > 28) killFloat(0);
}
function spawnHeart(from) {
  const { tex, aspect } = textTexture('♥', '#ff6f9c', 92);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }));
  s.renderOrder = 10;
  scene.add(s);
  floats.push({ s, t: 0, from: from.clone(), vx: (Math.random() - 0.5) * 0.5, base: 0.3, aspect });
  if (floats.length > 28) killFloat(0);
}
function killFloat(i) {
  scene.remove(floats[i].s);
  floats[i].s.material.dispose();
  floats.splice(i, 1);
}

// Tetes keringat saat mengetik sangat cepat
const sweat = (() => {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 96;
  const g = c.getContext('2d');
  g.beginPath();
  g.moveTo(32, 6);
  g.bezierCurveTo(40, 30, 56, 48, 56, 66);
  g.arc(32, 66, 24, 0, Math.PI);
  g.bezierCurveTo(8, 48, 24, 30, 32, 6);
  g.fillStyle = '#9fd8ff';
  g.fill();
  g.lineWidth = 6;
  g.strokeStyle = '#3a2a1e';
  g.stroke();
  g.beginPath();
  g.arc(24, 64, 7, 0, Math.PI * 2);
  g.fillStyle = '#ffffff';
  g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, depthTest: false, opacity: 0 }));
  s.renderOrder = 9;
  s.scale.set(0.16, 0.24, 1);
  scene.add(s);
  return { s, t: 0 };
})();

// Gelembung ingus saat tidur
const bubble = new THREE.Mesh(sphere, basic(0xbfe6ff, { transparent: true, opacity: 0.55, depthWrite: false }));
const bubbleShine = new THREE.Mesh(sphere, basic(0xffffff, { transparent: true, opacity: 0.9 }));
bubbleShine.scale.setScalar(0.22);
bubbleShine.position.set(-0.35, 0.35, 0.75);
bubble.add(bubbleShine);
bubble.visible = false;
scene.add(bubble);

// ---------- State ----------
const state = {
  sleeping: false, pat: false, wakeT: 1, blinkT: 0, nextBlink: 2, nextTwitch: 3,
  look: new THREE.Vector2(), lookTarget: new THREE.Vector2(),
  lastActivity: performance.now(), lastKey: -1e9, lastSide: 0, zTimer: 0, wheelSpin: 0,
  startle: 0, nod: 0, hop: 1, oops: 0, keyTimes: [], focus: 0,
  action: null, actionT: 0, nextAction: 4, cursorInside: false, lastWave: -1e9,
  hover: { region: null, since: 0, k: 0, heartT: 0 }, // kursor di atas karakter: 'head' | 'body'
  settings: { eyesFollow: true, floatKeys: true },
};
const IDLE_MS = 25000;
const PAW_RETURN_MS = 1400;
const held = new Set(); // tombol yang sedang ditahan: auto-repeat tidak memunculkan floating key baru

/** Aktivitas pengguna. Gerak mouse tidak membatalkan aksi "melambai". */
function activity(kind = 'input') {
  state.lastActivity = performance.now();
  if (state.action && !((kind === 'move' || kind === 'voice') && state.action.name === 'wave')) state.action = null;
  if (state.sleeping) {
    state.sleeping = false;
    state.wakeT = 0;
    state.startle = 1;
  }
}

const SPECIAL_CODE = {
  '↵': 'Enter', '⌫': 'Backspace', '⇥': 'Tab', Caps: 'CapsLock', Esc: 'Escape', Del: 'Delete', '⊞': 'MetaLeft',
  '↑': 'ArrowUp', '↓': 'ArrowDown', '←': 'ArrowLeft', '→': 'ArrowRight',
};
function codeFor(code, label, side) {
  if (code || !label) return code;
  const lr = side === 'left' ? 'Left' : 'Right';
  if (label === '⇧') return `Shift${lr}`;
  if (label === 'Ctrl') return `Control${lr}`;
  if (label === 'Alt') return `Alt${lr}`;
  if (/^F\d{1,2}$/.test(label)) return label;
  return SPECIAL_CODE[label] || null;
}
function pressKey(side, code, down, label) {
  if (!paws) return;
  reactToKey(code, down);
  code = codeFor(code, label, side);
  const p = paws[side];
  const now = performance.now();
  p.last = now;
  p.down = down;
  if (side === 'right') p.onKb = true;
  const target = keys[code] ? code : side === 'left' ? 'KeyD' : 'KeyK';
  if (down) p.target.copy(keyTarget(target));

  const id = code || label || side;
  if (down && !held.has(id)) {
    held.add(id);
    spawnFloat(label, keys[code] ? keyTarget(code) : p.target);
    state.keyTimes.push(now);
    state.lastKey = now;
    state.lastSide = screenX(side);
    state.nod = 1;
    if (label === '↵') state.hop = 0;
    if (label === '⌫') state.oops = 1;
  } else if (!down) held.delete(id);

  if (!keys[code]) return; // mode privasi / tombol di luar keyboard mini
  keys[code].down = down;
  if (down) keys[code].lit = 1;
}

function mouseMoved() {
  if (!paws) return;
  if (performance.now() - paws.right.last > 500) paws.right.onKb = false;
}
function mouseButton(b, down) {
  if (!btn[b] || !paws) return;
  if (down) btn[b].lit = 1;
  btn[b].down = down;
  paws.right.onKb = false;
  paws.right.down = down;
}

// ---------- Ikut bicara: volume mikrofon -> mulut ----------
// Lantai derau (noise floor) diikuti otomatis: turun cepat saat sunyi, naik sangat pelan,
// jadi kipas/AC tidak dianggap bicara. talkGoal 0..1 = seberapa keras di atas derau.
const voice = { noise: 0.01, goal: 0, talk: 0 };
function voiceLevel(payload) {
  // payload dari Rust: [rms, kode vokal 'a'|'i'|'u'|'e'|'o'|'s'|'n'|'-'] (versi lama: angka saja)
  const [v, vowel] = Array.isArray(payload) ? payload : [payload, null];
  if (vowel) { kp.vowel = vowel; kp.vowelAt = performance.now(); }
  // naik sangat pelan (~1 menit) & dibatasi, supaya bicara lama tidak dianggap derau
  voice.noise = Math.min(0.02, voice.noise + (v - voice.noise) * (v < voice.noise ? 0.25 : 0.0005));
  // suara bicara biasa di mikrofon hanya ~0.01–0.05 RMS: kurva akar supaya suara pelan pun membuka mulut
  voice.goal = Math.sqrt(THREE.MathUtils.clamp((v - voice.noise * 1.4 - 0.002) / 0.03, 0, 1));
  if (voice.goal > 0.35) activity('voice');
}

// ---------- Aksi spontan saat idle ----------
const smooth = (x) => x * x * (3 - 2 * x);
/** 0 -> 1 -> 0 sepanjang t (0..1): naik sampai a, tahan, turun mulai b. */
const bell = (t, a, b) => (t < a ? smooth(t / a) : t > b ? smooth((1 - t) / (1 - b)) : 1);
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const ACTIONS = {
  // Menguap sambil peregangan: mulut terbuka lebar, mata terpejam, kedua lengan naik.
  yawn: { dur: 3.4, run(t, o) {
    const k = bell(t, 0.3, 0.7);
    o.mouthOpen = k;
    if (k > 0.4) o.eyes = 'closed';
    o.headPitch = -0.22 * k;
    o.browY = 0.6 * k;
    o.puff = 0;
    o.pawL = { pos: V(-ST.sx - 0.45, ST.sy + lift + 0.35 + 0.9 * k, 0.1), w: k };
    o.pawR = { pos: V(ST.sx + 0.45, ST.sy + lift + 0.35 + 0.9 * k, 0.1), w: k };
    o.pawRot = -1.2 * k;
  } },
  // Cuci muka: kedua kaki menggosok pipi berputar-putar.
  groom: { dur: 3.2, run(t, o) {
    const k = bell(t, 0.15, 0.85);
    const a = t * 22;
    o.pawL = { pos: V(-0.55 + Math.cos(a) * 0.06, ST.face + lift - 0.05 + Math.sin(a) * 0.06, 0.78), w: k };
    o.pawR = { pos: V(0.55 - Math.cos(a) * 0.06, ST.face + lift - 0.05 + Math.sin(a) * 0.06, 0.78), w: k };
    o.pawRot = -1.4 * k;
    if (k > 0.5) o.eyes = 'happy';
    o.headPitch = 0.08 * k;
    o.headRoll = Math.sin(a * 0.5) * 0.05 * k;
    o.puff = 0.35 * k;
  } },
  // Menoleh ke kiri-kanan, penasaran.
  lookAround: { dur: 3.6, run(t, o) {
    const k = bell(t, 0.1, 0.9);
    const s = Math.sin(t * Math.PI * 2);
    o.headYaw = s * 0.45 * k;
    o.headRoll = -s * 0.06 * k;
    o.look = new THREE.Vector2(s * k, 0.15 * k);
    o.browY = 0.25 * k;
  } },
  // Melamun: menatap ke atas, kepala miring, senyum kecil.
  daydream: { dur: 4.5, run(t, o) {
    const k = bell(t, 0.2, 0.8);
    o.look = new THREE.Vector2(0.45 * k, 0.9 * k);
    o.headPitch = -0.14 * k;
    o.headRoll = 0.12 * k;
    o.browY = 0.35 * k;
    o.puff = 0.2 * k;
  } },
  // Melambai saat kursor mendekat.
  wave: { dur: 2.4, run(t, o) {
    const k = bell(t, 0.15, 0.85);
    o.pawR = { pos: V(ST.sx + 0.55 + Math.sin(t * 24) * 0.13 * k, ST.face + lift + 0.35, 0.45), w: k };
    o.pawRotR = -1.4 * k;
    o.eyes = 'happy';
    o.browY = 0.45 * k;
    o.headRoll = -0.1 * k;
    o.headYaw = 0.12 * k;
    o.puff = 0.3 * k;
  } },
};
/** Sudut condong badan ke arah mouse: tergantung seberapa jauh mouse dari tengah badan. */
const mouseWorld = new THREE.Vector3();
function mouseLean() {
  mouseGroup.getWorldPosition(mouseWorld);
  return THREE.MathUtils.clamp(-mouseWorld.x * 0.2, -0.32, 0.32);
}
// Reaksi aktivitas PC & interaksi
Object.assign(ACTIONS, {
  // Ctrl+S: dua anggukan mantap, mata ^^
  saved: { dur: 1.1, run(t, o) {
    const k = bell(t, 0.1, 0.8);
    o.eyes = 'happy';
    o.headPitch += Math.abs(Math.sin(t * Math.PI * 4)) * 0.12 * k;
    o.puff = Math.max(o.puff, 0.35 * k);
    o.browY += 0.3 * k;
  } },
  // Backspace beruntun: alis turun menukik, pipi menggembung, menggeleng kecil
  frustrated: { dur: 1.6, run(t, o) {
    const k = bell(t, 0.12, 0.8);
    o.browTilt = 1.1 * k;
    o.browY -= 0.15 * k;
    o.puff = Math.max(o.puff, 0.7 * k);
    o.headYaw += Math.sin(t * 30) * 0.12 * k;
    o.mouthOpen = Math.max(o.mouthOpen, 0.12 * k);
  } },
  // Menunggu build: melirik ke atas, kepala miring, mengetuk-ngetuk
  waiting: { dur: 3.6, run(t, o) {
    const k = bell(t, 0.1, 0.9);
    o.look = new THREE.Vector2(Math.sin(t * 5) * 0.4 * k, 0.8 * k);
    o.headRoll += 0.12 * k;
    o.headPitch -= 0.08 * k;
    o.browY += 0.25 * k;
    o.headPitch += Math.max(0, Math.sin(t * 40)) * 0.03 * k;
  } },
  // Alt+Tab: melirik ke samping sebentar
  glance: { dur: 0.9, run(t, o) {
    const k = bell(t, 0.2, 0.7);
    o.look = new THREE.Vector2(0.9 * k, 0.1 * k);
    o.headYaw += 0.25 * k;
  } },
  // Makan camilan: kaki ke mulut, pipi mengunyah, mata ^^
  eat: { dur: 3.0, run(t, o) {
    const k = bell(t, 0.12, 0.85);
    o.eyes = 'happy';
    o.puff = Math.max(o.puff, (0.55 + 0.35 * Math.abs(Math.sin(t * 22))) * k);
    o.mouthOpen = Math.max(o.mouthOpen, 0.15 * Math.max(0, Math.sin(t * 22)) * k);
    o.headPitch += 0.08 * k;
    o.pawL = { pos: V(-0.25, ST.face + lift - 0.1, 0.8), w: k };
    o.pawR = { pos: V(0.25, ST.face + lift - 0.1, 0.8), w: k };
    o.pawRot = -1.3 * k;
  } },
});
const IDLE_ACTIONS = ['yawn', 'groom', 'lookAround', 'daydream', 'lookAround'];

// ---------- Ekspresi (hotkey Ctrl+Alt+1..6), BRB, camilan, pengingat istirahat ----------
const EXPRS = [null, 'happy', 'angry', 'sad', 'shock', 'sleep', 'love'];
function setExpr(n) {
  const e = EXPRS[n] ?? null;
  state.expr = state.expr === e ? null : e; // tekan lagi = kembali normal
  state.exprHeart = 0;
}
/** Teks/emoji melayang (pesan Mochi), tidak ikut pengaturan floating keys. */
function spawnText(text, color = '#ffffff', size = 64, from = null) {
  const { tex, aspect } = textTexture(text, color, size);
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }));
  sp.renderOrder = 10;
  scene.add(sp);
  floats.push({ s: sp, t: 0, from: (from || new THREE.Vector3(0, charTop - 0.25, 0.6)).clone(), vx: 0, base: Math.min(0.34, 2.3 / aspect), aspect, slow: true });
  if (floats.length > 28) killFloat(0);
}
// Papan BRB melayang di atas kepala
const brbSign = (() => {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#fff8ec'; g.strokeStyle = '#3b2a20'; g.lineWidth = 14;
  g.beginPath(); g.roundRect(14, 14, 484, 228, 48); g.fill(); g.stroke();
  g.fillStyle = '#3b2a20'; g.textAlign = 'center';
  g.font = 'bold 120px system-ui, sans-serif'; g.fillText('BRB', 256, 140);
  g.font = 'bold 44px system-ui, sans-serif'; g.fillText('sebentar ya~ zZ', 256, 208);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }));
  sp.renderOrder = 11;
  sp.scale.set(1.1, 0.55, 1);
  sp.visible = false;
  scene.add(sp);
  return sp;
})();
// Camilan: kue terbang ke mulut lalu dimakan
let snack = null;
function feed() {
  if (snack || state.sleeping && state.settings?.brb) return;
  const { tex, aspect } = textTexture('🍪', '#ffffff', 96);
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }));
  sp.renderOrder = 12;
  sp.scale.set(0.34 * aspect, 0.34, 1);
  scene.add(sp);
  state.sleeping = false; activity();
  snack = { sp, t: 0 };
}
function stepSnack(dt) {
  if (!snack) return;
  snack.t += dt / 0.7;
  const mouth = (mouthParts[0] || headRig.bone).getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, -0.05, 0.25));
  const from = mouth.clone().add(new THREE.Vector3(0.9, 1.1, 0.3));
  const k = Math.min(1, snack.t);
  snack.sp.position.lerpVectors(from, mouth, smooth(k)).add(new THREE.Vector3(0, Math.sin(k * Math.PI) * 0.35, 0));
  snack.sp.material.rotation = k * 6;
  if (k >= 1) {
    scene.remove(snack.sp); snack.sp.material.dispose();
    snack = null;
    startAction('eat');
    setTimeout(() => { for (let i = 0; i < 3; i++) setTimeout(() => spawnHeart(new THREE.Vector3((Math.random() - 0.5) * 0.6, ST.face + lift + 0.5, 0.8)), i * 250); }, 2200);
  }
}
const BREAK_MIN = Number(params.get('breakmin')) || 50, DRINK_MIN = Number(params.get('drinkmin')) || 30;
const breakState = { active: 0, sinceDrink: 0 };
function stepBreak(dt, now) {
  if (state.settings?.breakRemind === false || state.settings?.brb) return;
  const idle = now - state.lastActivity;
  if (idle > 5 * 60000) { breakState.active = 0; breakState.sinceDrink = 0; return; } // sudah istirahat
  if (idle > 60000) return; // tidak sedang aktif
  breakState.active += dt; breakState.sinceDrink += dt;
  if (breakState.active >= BREAK_MIN * 60) {
    breakState.active = 0; breakState.sinceDrink = 0;
    state.sleeping = false;
    startAction('yawn');
    spawnText('Istirahat dulu yuk ☕', '#ffe9b8', 56);
  } else if (breakState.sinceDrink >= DRINK_MIN * 60) {
    breakState.sinceDrink = 0;
    startAction('wave');
    spawnText('Jangan lupa minum 💧', '#c8ecff', 56);
  }
}
// ---------- Reaksi stream (webhook): donasi, follow, sub, chat ----------
const confetti = [];
function burstConfetti(n = 60) {
  const cols = [0xff6f9c, 0xffd166, 0x6fd3ff, 0x8be28b, 0xc9a0ff, 0xffffff];
  for (let i = 0; i < n; i++) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(0.06, 0.035), basic(cols[i % cols.length], { side: THREE.DoubleSide, transparent: true }));
    m.position.set((Math.random() - 0.5) * 0.4, charTop + 0.1, 0.5);
    scene.add(m);
    confetti.push({ m, v: new THREE.Vector3((Math.random() - 0.5) * 3, 2.2 + Math.random() * 2, (Math.random() - 0.3) * 1.2), w: new THREE.Vector3(Math.random() * 9, Math.random() * 9, 0), t: 0 });
  }
}
function stepConfetti(dt) {
  for (let i = confetti.length - 1; i >= 0; i--) {
    const c = confetti[i];
    c.t += dt;
    c.v.y -= 4.5 * dt;
    c.v.multiplyScalar(1 - 1.2 * dt);
    c.m.position.addScaledVector(c.v, dt);
    c.m.rotation.x += c.w.x * dt; c.m.rotation.y += c.w.y * dt;
    c.m.material.opacity = Math.min(1, 3.2 - c.t);
    if (c.t > 3.2) { scene.remove(c.m); c.m.geometry.dispose(); c.m.material.dispose(); confetti.splice(i, 1); }
  }
}
function react(c) {
  const user = c.user || 'Seseorang';
  state.sleeping = false; activity();
  if (c.kind === 'chat') {
    if (c.msg) spawnText(`${c.user ? c.user + ': ' : ''}${c.msg}`.slice(0, 40), '#ffffff', 40);
    state.nod = 1;
    return;
  }
  state.hop = 0;
  if (c.kind === 'follow') {
    startAction('wave');
    spawnText(`Makasih follow, ${user}!`, '#ffd6e6', 46);
    for (let i = 0; i < 4; i++) setTimeout(() => spawnHeart(new THREE.Vector3((Math.random() - 0.5) * 0.7, ST.face + lift + 0.4, 0.8)), i * 220);
  } else if (c.kind === 'sub') {
    burstConfetti(50);
    spawnText(`${user} subscribe! 🎉`, '#ffe9b8', 50);
    const prev = state.expr;
    state.expr = 'love';
    setTimeout(() => { if (state.expr === 'love') state.expr = prev; }, 4000);
  } else { // donasi
    burstConfetti(80);
    startAction('saved');
    spawnText(`${user}${c.amount ? ' · ' + c.amount : ''} 💖`, '#ffe9b8', 52);
    if (c.msg) setTimeout(() => spawnText(c.msg.slice(0, 40), '#ffffff', 38), 900);
  }
}

// ---------- Ekspor: PNG transparan resolusi tinggi & model 3D (.glb) ----------
async function saveExport(data, ext) {
  if (!TAURI) { const a = document.createElement('a'); a.href = typeof data === 'string' ? data : URL.createObjectURL(new Blob([data])); a.download = `mochi.${ext}`; a.click(); return; }
  if (typeof data !== 'string') { // ArrayBuffer -> base64
    const b = new Uint8Array(data); let bin = '';
    for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
    data = btoa(bin);
  }
  try { await invoke('save_export', { data, ext }); spawnText(ext === 'png' ? '📸 Tersimpan!' : '📦 Tersimpan!', '#bff5c8', 48); }
  catch (e) { spawnText('Gagal menyimpan', '#ffb3b3', 44); }
}
function snapshot() {
  const pr = renderer.getPixelRatio();
  const hideFx = [...floats.map((f) => f.s), brbSign].filter((o) => o.visible);
  hideFx.forEach((o) => (o.visible = false));
  renderer.setPixelRatio(4);
  renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
  renderer.render(scene, camera);
  const url = canvas.toDataURL('image/png');
  renderer.setPixelRatio(pr);
  renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
  hideFx.forEach((o) => (o.visible = true));
  saveExport(url, 'png');
}
async function exportGlb() {
  const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
  const outl = new Set([outlineScaled, ...outlineCache.values()]);
  const hidden = [];
  for (const root of [charG, tray]) root.traverse((o) => { if (o.isMesh && outl.has(o.material) && o.visible) { o.visible = false; hidden.push(o); } });
  try {
    const glb = await new GLTFExporter().parseAsync([charG, tray], { binary: true, onlyVisible: true });
    await saveExport(glb, 'glb');
  } finally { hidden.forEach((o) => (o.visible = true)); }
}

// Pola tombol: modifier yang sedang ditekan + deret Backspace
const mods = new Set();
const bsTimes = [];
function reactToKey(code, down) {
  const MOD = { ControlLeft: 'ctrl', ControlRight: 'ctrl', ShiftLeft: 'shift', ShiftRight: 'shift', AltLeft: 'alt', AltRight: 'alt', MetaLeft: 'meta', MetaRight: 'meta' };
  if (MOD[code]) { if (down) mods.add(MOD[code]); else mods.delete(MOD[code]); return; }
  if (!down || state.sleeping) return;
  const now = performance.now();
  const free = !state.action || ['glance', 'saved'].includes(state.action.name);
  if (mods.has('ctrl') && mods.has('alt')) return; // hotkey Mochi
  if (mods.has('ctrl') && code === 'KeyS') { startAction('saved'); spawnText('✓ Tersimpan', '#bff5c8', 52); return; }
  if (code === 'F5' || (mods.has('ctrl') && mods.has('shift') && code === 'KeyB')) { startAction('waiting'); spawnText('⏳', '#ffffff', 80); return; }
  if (mods.has('alt') && code === 'Tab' && free) { startAction('glance'); return; }
  if (code === 'Backspace') {
    bsTimes.push(now);
    while (bsTimes.length && now - bsTimes[0] > 2500) bsTimes.shift();
    if (bsTimes.length >= 7 && (!state.action || state.action.name !== 'frustrated')) { bsTimes.length = 0; startAction('frustrated'); spawnText('💢', '#ffffff', 72); }
  }
}
function startAction(name) {
  state.action = { name, ...ACTIONS[name] };
  state.actionT = 0;
}

// ---------- Loop animasi ----------
const clock = new THREE.Clock();
const tmp = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();
const prevMouse = mouseGroup.position.clone();
const X_AXIS = new THREE.Vector3(1, 0, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const LIT = new THREE.Color(0xffc94d);
const cur = { headYaw: 0, headPitch: 0, headRoll: 0, lean: 0, bodyPitch: 0, browY: 0, browTilt: 0, mouthOpen: 0, puff: 0, eyeScale: 1 };
const RATES = { headYaw: 7, headPitch: 7, headRoll: 6, lean: 5, bodyPitch: 4, browY: 10, browTilt: 9, mouthOpen: 18, puff: 6, eyeScale: 12 };

// Loop dijaga: satu error di satu frame tidak boleh menghentikan animasi selamanya.
let lastFrameError = '';
// Batas FPS adaptif (hemat CPU/GPU): layar 120/144 Hz tidak perlu digambar penuh untuk maskot desktop.
// Aktif (mengetik, mouse, bicara, aksi) = 60 fps, diam = 30 fps, tidur = 15 fps.
const FPS_ACTIVE = 60, FPS_IDLE = 30, FPS_SLEEP = 15;
let lastDraw = 0;
function targetFps(now) {
  if (state.sleeping && !state.pat) return FPS_SLEEP;
  const busy = now - state.lastActivity < 4000 || state.action || state.pat || state.startle > 0.01
    || voice.talk > 0.02 || floats.length > 0 || state.hover.k > 0.01;
  return busy ? FPS_ACTIVE : FPS_IDLE;
}
function frame(now) {
  requestAnimationFrame(frame);
  if (now - lastDraw < 1000 / targetFps(now) - 2) return; // -2 ms: toleransi jitter vsync
  lastDraw = now;
  try { step(); } catch (err) {
    const msg = `${err?.message} ${err?.stack?.split(/\n/)[1]?.trim() || ''}`;
    if (msg !== lastFrameError) { lastFrameError = msg; console.error(err); invoke('ui_log', { msg: `frame: ${msg}` }); }
  }
}

function step() {
  const dt = Math.min(clock.getDelta(), 0.1); // 0.1: frame mode tidur (15 fps) tetap berjalan normal
  const t = clock.elapsedTime;
  const now = performance.now();
  const ease = (rate) => 1 - Math.exp(-dt * rate);
  const idleFor = now - state.lastActivity;

  if (!state.sleeping && idleFor > IDLE_MS) { state.sleeping = true; state.action = null; }

  // Kecepatan mengetik (tombol/detik, jendela 2 detik) -> tingkat fokus
  while (state.keyTimes.length && now - state.keyTimes[0] > 2000) state.keyTimes.shift();
  const rate = state.keyTimes.length / 2;
  state.focus += (THREE.MathUtils.clamp((rate - 2) / 5, 0, 1) - state.focus) * ease(3);
  const typing = now - state.lastKey < 1200;

  // Aksi spontan saat diam (tidak saat tidur/dielus)
  if (!state.action && !state.sleeping && !state.pat && idleFor > 5000) {
    state.nextAction -= dt;
    if (state.nextAction <= 0) {
      startAction(IDLE_ACTIONS[Math.floor(Math.random() * IDLE_ACTIONS.length)]);
      state.nextAction = 5 + Math.random() * 5;
    }
  }

  // ---- Ekspresi dasar dari keadaan ----
  if (!FREEZE) state.startle = Math.max(0, state.startle - dt / 0.9);
  state.nod = Math.max(0, state.nod - dt * 7);
  state.oops = Math.max(0, state.oops - dt / 0.9);
  const o = {
    eyes: state.sleeping ? 'closed' : state.pat ? 'happy' : 'open',
    headYaw: state.look.x * 0.22,
    headPitch: -state.look.y * 0.1 + (typing ? 0.06 + state.focus * 0.08 : 0) + state.nod * 0.035 + (state.sleeping ? 0.16 : 0),
    headRoll: state.pat ? Math.sin(t * 5) * 0.06 : 0,
    lean: typing ? -state.lastSide * 0.05 : paws.right.onKb ? 0 : ST.mouseLean ? mouseLean() : idleFor < 1500 ? 0.03 : 0,
    bodyPitch: ST.pitch + (state.sleeping ? 0.06 : typing ? 0.04 : 0),
    browY: state.startle * 1.0 + (state.pat ? 0.35 : 0) - state.focus * 0.15 + state.oops * 0.3,
    browTilt: state.focus * 0.9 - state.oops * 0.8,
    mouthOpen: state.startle * 0.7 + state.oops * 0.35 + (state.focus > 0.6 ? 0.15 : 0),
    puff: state.focus * 0.3 + (state.pat ? 0.5 : 0) + (state.sleeping ? (0.5 + 0.5 * Math.sin(t * 1.4)) * 0.45 : 0),
    eyeScale: 1 + state.startle * 0.28 - state.focus * 0.08,
    look: null, pawL: null, pawR: null, pawRot: 0, pawRotR: null,
  };
  // ---- Reaksi hover ----
  // Kepala: malu-malu senang (mata ^^, pipi merona & mengembung, kepala miring mendekat ke kursor);
  //         lama di-hover -> mendengkur senang & muncul hati. Badan: geli (goyang-goyang, cekikikan).
  //         Saat tidur: hanya tersenyum & merona, tidak terbangun.
  const hv = state.hover;
  const hoverOn = hv.region && !state.pat && !(state.action && state.action.name === 'yawn');
  hv.k += ((hoverOn ? 1 : 0) - hv.k) * ease(hoverOn ? 6 : 4);
  if (hv.k > 0.01) {
    const k = hv.k, held = (now - hv.since) / 1000;
    if (state.sleeping) {
      o.puff += 0.35 * k;
    } else if (hv.region === 'body' || (!hoverOn && hv.last === 'body')) {
      o.eyes = 'happy';
      o.lean += Math.sin(t * 17) * 0.05 * k;
      o.headRoll += Math.sin(t * 13) * 0.06 * k;
      o.mouthOpen = Math.max(o.mouthOpen, (0.3 + 0.15 * Math.abs(Math.sin(t * 11))) * k); // cekikikan
      o.browY += 0.35 * k;
      o.puff += 0.25 * k;
    } else {
      const side = Math.sign(state.lookTarget.x) || 1;
      if (held > 0.25) o.eyes = 'happy';
      o.headRoll += (0.13 * side + (held > 1.8 ? Math.sin(t * 5) * 0.035 : 0)) * k; // miring ke kursor, lalu mendengkur
      o.headPitch -= 0.06 * k;
      o.browY += 0.3 * k;
      o.puff += 0.45 * k;
      if (held > 1.8 && hoverOn) {
        hv.heartT -= dt;
        if (hv.heartT <= 0) {
          hv.heartT = 1.1 + Math.random() * 0.6;
          spawnHeart(tmp.set((Math.random() - 0.5) * 0.5, ST.face + lift + 0.5, 0.8));
        }
      }
    }
    if (hoverOn) hv.last = hv.region;
  }
  // Bicara: garis senyum melengkung lebih dalam mengikuti volume (naik cepat, turun sedikit lebih pelan),
  // kepala ikut mengangguk kecil. Mulut bulat tidak dipakai untuk bicara.
  voice.talk += (voice.goal - voice.talk) * ease(voice.goal > voice.talk ? 30 : 6); // tutup pelan di sela suku kata
  if (!state.settings?.talk) voice.goal = 0;
  if (voice.talk > 0.02 && !state.sleeping) {
    o.headPitch += Math.sin(t * 8.5) * 0.035 * voice.talk - 0.03 * voice.talk;
    o.headRoll += Math.sin(t * 3.1) * 0.04 * voice.talk;
    o.browY += voice.talk * 0.25;
    o.puff += voice.talk * 0.15;
  }
  if (state.action) {
    state.actionT += dt / state.action.dur;
    if (state.actionT >= 1) state.action = null;
    else state.action.run(state.actionT, o);
  }
  // Dua Mochi: saat kursor diam, sesekali saling melirik (kadang melambai)
  if (state.peer && !state.sleeping && now - (state.lastMoveAt || 0) > 3000 && state.settings?.eyesFollow !== false) {
    const prev = state.peerClock || 0;
    state.peerClock = prev + dt;
    const ph = state.peerClock % (BUDDY ? 8.5 : 10);
    if (ph < 2.4) {
      const dx = state.peer.x - window.innerWidth / 2, dy = state.peer.y - window.innerHeight * 0.4, d = Math.hypot(dx, dy) || 1;
      state.lookTarget.set(dx / d, -(dy / d) * 0.6);
      o.headYaw += Math.sign(dx) * 0.18 * Math.min(1, ph * 3, (2.4 - ph) * 3);
      if (ph < dt * 1.5 && !state.action && Math.random() < 0.3) startAction('wave');
      state.peerGlance = true;
    } else if (state.peerGlance) { state.peerGlance = false; if (state.lastPtr) look(state.lastPtr.x, state.lastPtr.y); }
  } else state.peerClock = 0;
  // Ekspresi tetap (hotkey) & mode BRB menimpa ekspresi dasar
  const brb = !!state.settings?.brb;
  const ex = brb ? 'sleep' : state.expr;
  if (ex === 'happy') { o.eyes = 'happy'; o.puff = Math.max(o.puff, 0.45); o.browY += 0.3; }
  else if (ex === 'angry' || ex === 'sad') {
    if (ex === 'angry') { o.browTilt = 1.15; o.browY -= 0.2; o.puff = Math.max(o.puff, 0.7); o.headPitch += 0.06; }
    else { o.browTilt = -0.9; o.browY += 0.15; o.eyeScale *= 0.9; o.headPitch += 0.12; o.look = new THREE.Vector2(0, -0.6); }
    state.exprHeart = (state.exprHeart || 0) - dt; // simbol berkala: 💢 marah, 💧 sedih
    if (state.exprHeart <= 0) {
      state.exprHeart = 1.6;
      spawnText(ex === 'angry' ? '💢' : '💧', '#ffffff', 64, new THREE.Vector3(ex === 'angry' ? 0.45 : 0.3, ST.face + lift + (ex === 'angry' ? 0.55 : 0.2), 0.8));
    }
  }
  else if (ex === 'shock') { state.startle = Math.max(state.startle, 0.85); }
  else if (ex === 'sleep') { o.eyes = 'closed'; o.headPitch += 0.16; o.puff = Math.max(o.puff, (0.5 + 0.5 * Math.sin(t * 1.4)) * 0.45); }
  else if (ex === 'love') {
    o.eyes = 'happy'; o.puff = Math.max(o.puff, 0.5); o.headRoll += Math.sin(t * 2.5) * 0.08;
    state.exprHeart = (state.exprHeart || 0) - dt;
    if (state.exprHeart <= 0) { state.exprHeart = 0.7; spawnHeart(new THREE.Vector3((Math.random() - 0.5) * 0.7, ST.face + lift + 0.45, 0.8)); }
  }
  brbSign.visible = brb;
  if (brb) brbSign.position.set(0, charTop + 0.22 + Math.sin(t * 1.6) * 0.04, 0.3);
  stepSnack(dt);
  stepConfetti(dt);
  stepBreak(dt, now);
  if (TEST_MOUTH != null) o.mouthOpen = TEST_MOUTH; // demo: &mouth=0..1
  for (const k of Object.keys(cur)) cur[k] += (o[k] - cur[k]) * ease(RATES[k]);

  // ---- Rig: badan condong, kepala menoleh/angguk/miring ----
  driveBone(bodyRig, cur.bodyPitch, 0, cur.lean);
  driveBone(headRig, cur.headPitch, cur.headYaw, cur.headRoll);
  for (const pm of puffMeshes) pm.morphTargetInfluences[pm.morphTargetDictionary.CheekPuff] = THREE.MathUtils.clamp(cur.puff, 0, 1);
  for (const [m, line] of morphPairs) {
    for (let i = 0; i < m.morphTargetInfluences.length; i++) line.morphTargetInfluences[i] = m.morphTargetInfluences[i];
  }

  // Napas, goyang saat dielus, geleng saat bangun, lompat kecil saat Enter
  const breath = state.sleeping ? Math.sin(t * 1.4) * 0.03 : Math.sin(t * 2.2) * 0.012;
  charG.scale.set(1 + breath * 0.6, 1 - breath, 1 + breath * 0.6);
  let rotZ = 0;
  if (state.wakeT < 1) {
    state.wakeT = Math.min(1, state.wakeT + dt / 0.55);
    rotZ += Math.sin(state.wakeT * Math.PI * 4) * 0.09 * (1 - state.wakeT);
  }
  rotZ += cur.lean * ST.rootLean; // posisi duduk: seluruh badan ikut condong
  root.rotation.z += (rotZ - root.rotation.z) * ease(18);
  state.hop = Math.min(1, state.hop + dt / 0.35);
  lift = ST.float ? ST.float + Math.sin(t * 1.5) * 0.07 : 0;
  root.position.y = ROOT_Y + lift + Math.sin(state.hop * Math.PI) * 0.12;

  // ---- Mata & alis & mulut ----
  state.blinkT -= dt;
  if (state.blinkT < -state.nextBlink) {
    state.blinkT = 0.13;
    state.nextBlink = Math.random() < 0.2 ? 0.25 : 2.5 + Math.random() * 4; // kadang kedip dua kali
  }
  const blink = state.blinkT > 0 ? 0.12 : 1;
  state.look.lerp(o.look || state.lookTarget, ease(o.look ? 6 : 12));
  const headInv = headRig.bone.getWorldQuaternion(tmpQ).invert();
  const lookOffset = tmp.set(state.look.x * 0.07, state.look.y * 0.06, 0).applyQuaternion(headInv);
  for (const e of eyes) {
    e.closed.visible = o.eyes === 'closed';
    e.happy.visible = o.eyes === 'happy';
    if (e.pupil) {
      const p = e.pupil;
      e.open.visible = true;
      p.obj.visible = o.eyes === 'open';
      p.obj.position.set(p.base.x + state.look.x * p.reach, p.base.y + state.look.y * p.reach * 0.8, p.base.z);
      p.obj.scale.x = p.scale.x * cur.eyeScale;
      p.obj.scale.y += (p.scale.y * cur.eyeScale * blink - p.obj.scale.y) * ease(40);
      continue;
    }
    e.open.visible = o.eyes === 'open';
    e.open.position.copy(e.base).add(lookOffset);
    e.open.scale.x = e.scale.x * cur.eyeScale;
    e.open.scale.z = e.scale.z;
    e.open.scale.y += (e.scale.y * cur.eyeScale * blink - e.open.scale.y) * ease(40);
  }
  const browUp = tmp.set(0, cur.browY * 0.07, 0).applyQuaternion(headInv);
  const browShow = charCfg.restBrows || Math.abs(cur.browY) > 0.15 || Math.abs(cur.browTilt) > 0.15;
  for (const b of brows) {
    b.brow.visible = browShow;
    b.brow.position.copy(b.pos).add(browUp);
    b.brow.quaternion.copy(b.quat).multiply(tmpQ.setFromAxisAngle(Z_AXIS, b.side * cur.browTilt * 0.4));
  }
  // Gambar mulut bicara (dilompatkan, tidak dihaluskan) digabung dengan mulut ekspresi (menguap, kaget, dll.)
  const talking = state.sleeping ? 0 : THREE.MathUtils.clamp(voice.talk, 0, 1);
  const frame = TEST_SMILE != null // demo: &smile=1&vis=0..9 atau &smile=1&vowel=a|i|u|e|o|s|n
    ? (VOWEL_SHAPES[params.get('vowel')]?.[1] ?? VISEMES[Number(params.get('vis') ?? 0) % VISEMES.length])
    : updateTalkShape(state.sleeping || !talking ? 0 : voice.goal, now);
  const expr = THREE.MathUtils.clamp(cur.mouthOpen, 0, 1);
  const talkOpen = expr < frame.open; // bentuk bicara lebih besar dari ekspresi → pakai bentuk bicara
  const mo = talkOpen ? frame.open : expr;
  // Mulut yang sudah selebar wajah (kadal, axolotl) tidak boleh dilebarkan lagi: bisa keluar dari moncong
  const mw = talkOpen ? (roundMouth?.wide ? Math.min(frame.w, 1.03) : frame.w) : 1;
  const open = mo > 0.06;
  const round = talkOpen && frame.round && roundMouth; // "u"/"o": mulut bulat, bukan bentuk D
  for (const mp of mouthParts) {
    mp.visible = open && !round;
    mp.morphTargetInfluences[0] = mo;
    mp.scale.x = mw;
  }
  if (roundMouth) {
    roundMouth.g.visible = !!round;
    if (round) {
      const { g, hw, top } = roundMouth, rx = frame.round.rx * hw, ry = frame.round.ry * hw;
      g.scale.set(rx, ry, 1);
      g.position.y = top - ry - hw * 0.04; // menggantung tepat di bawah garis mulut
    }
  }
  const span = smileSpan();
  for (const l of mouthLines) {
    l.visible = !open;
    if (l.visible) bendSmile(l, frame.smile, span);
  }
  const blush = state.pat || (state.hover.region === 'head' && state.hover.k > 0.5);
  M.cheek.opacity += ((blush ? 0.85 : 0.45 + cur.puff * 0.3) - M.cheek.opacity) * ease(8);

  // ---- Telinga: kedut sesekali, tegak saat kaget, layu saat tidur ----
  state.nextTwitch -= dt;
  if (state.nextTwitch <= 0 && !state.sleeping) {
    if (ears.length) ears[Math.floor(Math.random() * ears.length)].t = 0; // kadal tidak punya telinga
    state.nextTwitch = 3 + Math.random() * 6;
  }
  for (const e of ears) {
    if (state.pat && e.t >= 1 && Math.random() < dt * 1.5) e.t = 0;
    e.t = Math.min(1, e.t + dt / 0.45);
    e.droop = (e.droop || 0) + ((state.sleeping ? 0.35 : -state.startle * 0.25) - (e.droop || 0)) * ease(4);
    let a = Math.sin(e.t * Math.PI * 3) * 0.28 * (1 - e.t) + e.droop;
    if (charCfg.earSway) a += Math.sin(t * 2.2 + e.side) * charCfg.earSway * (state.sleeping ? 0.4 : 1);
    if (charCfg.earAxis === 'z') e.ear.quaternion.copy(e.base).multiply(tmpQ.setFromAxisAngle(Z_AXIS, -e.side * a));
    else e.ear.quaternion.copy(e.base).multiply(tmpQ.setFromAxisAngle(X_AXIS, a));
  }

  // ---- Ekor: bergoyang pelan, cepat saat senang, hampir diam saat tidur ----
  if (tail) {
    const wag = charCfg.tailWag || 0.12;
    const speed = state.pat ? 9 : state.sleeping ? 1 : 2.4 + state.focus * 3;
    const amp = state.pat ? wag * 2.2 : state.sleeping ? wag * 0.3 : wag;
    state.tailPhase = (state.tailPhase || 0) + dt * speed;
    driveBone(tail, 0, Math.sin(state.tailPhase) * amp, Math.sin(state.tailPhase * 0.5) * amp * 0.3);
  }

  // ---- NVG helm: berputar naik/turun pada engsel ----
  if (nvgRig && Math.abs(nvgRig.target - nvgRig.k) > 1e-3) {
    nvgRig.k += (nvgRig.target - nvgRig.k) * ease(5);
    nvgRig.pivot.rotation.x = nvgRig.upAng * (1 - smooth(THREE.MathUtils.clamp(nvgRig.k, 0, 1)));
  }

  // ---- Mouse mini mengikuti kursor ----
  prevMouse.copy(mouseGroup.position);
  mouseGroup.position.lerp(mouseTarget, ease(16));
  const vx = (mouseGroup.position.x - prevMouse.x) / Math.max(dt, 1e-3);
  mouseGroup.rotation.y += (THREE.MathUtils.clamp(-vx * 0.12, -0.35, 0.35) - mouseGroup.rotation.y) * ease(10);
  wheel.rotation.x += state.wheelSpin * dt * 30;
  state.wheelSpin *= Math.exp(-dt * 8);

  // ---- Kaki ----
  for (const p of Object.values(paws)) {
    const onMouse = p.side === 'right' && (!p.onKb || now - p.last > PAW_RETURN_MS);
    if (onMouse) { p.onKb = false; p.target.copy(mouseGrip()); }
    if (p.side === 'left' && now - p.last > PAW_RETURN_MS * 1.5) p.target.copy(keyTarget('KeyF'));
    const onRight = screenX(p.side) > 0; // aksi idle ditulis per sisi layar
    const override = onRight ? o.pawR : o.pawL;
    const goal = override ? tmp.copy(p.target).lerp(override.pos, override.w) : p.target;
    p.pos.lerp(goal, ease(override ? 14 : onMouse ? 30 : 24));
    const travel = p.pos.distanceTo(goal);
    const pos = p.pos.clone();
    pos.y += (travel > 0.12 && !override ? Math.min(0.28, travel * 0.6) : 0) - (p.down ? 0.06 : 0);
    placeArm(p, pos);
    const rotGoal = onRight && o.pawRotR != null ? o.pawRotR : o.pawRot;
    p.rot += (rotGoal - p.rot) * ease(10);
    p.paw.rotation.x = p.rot + (override ? 0 : ST.tilt);
    p.paw.scale.y += ((p.down ? 0.64 : 0.8) - p.paw.scale.y) * ease(30);
  }

  // ---- Tombol menyala & turun ----
  for (const k of Object.values(keys)) {
    if (!k.down) k.lit = Math.max(0, k.lit - dt * 3.5);
    k.mat.color.setHex(k.base).lerp(LIT, k.lit);
    const y = k.y0 - (k.down ? k.travel : 0);
    k.mesh.position.y += (y - k.mesh.position.y) * ease(40);
  }
  for (const b of Object.values(btn)) {
    if (!b.down) b.lit = Math.max(0, b.lit - dt * 4);
    b.mat.opacity = b.lit;
  }

  // ---- Tidur: Zzz + gelembung ingus yang mengembang-mengempis lalu pecah ----
  if (state.sleeping) {
    state.zTimer -= dt;
    if (state.zTimer <= 0) { spawnZ(); state.zTimer = 1.6; }
  }
  for (let i = zs.length - 1; i >= 0; i--) {
    const z = zs[i];
    z.t += dt / 2.6;
    z.s.position.set(0.85 + z.t * 0.45 + Math.sin(z.t * 9) * 0.06, charTop + lift - 0.3 + z.t * 0.7, 0.2);
    z.s.scale.setScalar(0.3 + z.t * 0.3);
    z.s.material.opacity = Math.min(1, z.t * 5) * (1 - z.t);
    if (z.t >= 1) { scene.remove(z.s); z.s.material.dispose(); zs.splice(i, 1); }
  }
  const cycle = (t * 1.4) / (Math.PI * 2); // sinkron dengan napas tidur
  const grow = Math.sin(t * 1.4);
  bubble.visible = state.sleeping && grow > 0 && Math.floor(cycle) % 3 !== 2;
  if (bubble.visible) {
    nose.getWorldPosition(bubble.position);
    const r = 0.04 + grow * 0.17;
    bubble.position.add(tmp.set(0.04 + r * 0.6, -0.02, 0.08 + r * 0.7));
    bubble.scale.setScalar(r);
  }

  // ---- Keringat saat mengetik sangat cepat ----
  const sweating = state.focus > 0.8 && typing;
  sweat.t = (sweat.t + dt / 0.9) % 1;
  sweat.s.material.opacity += ((sweating ? 1 - sweat.t * 0.8 : 0) - sweat.s.material.opacity) * ease(10);
  sweat.s.position.set(0.72, charTop + lift - 0.4 - sweat.t * 0.3, 0.6);

  // ---- Floating keys: pop, naik melambat, memudar ----
  for (let i = floats.length - 1; i >= 0; i--) {
    const f = floats[i];
    if (!FREEZE) f.t += dt / (f.slow ? 3.2 : 1.05);
    if (f.t >= 1) { killFloat(i); continue; }
    const rise = 1 - (1 - f.t) ** 3;
    f.s.position.set(f.from.x + f.vx * f.t, f.from.y + 0.2 + rise * (f.slow ? 0.35 : 1.05), f.from.z + 0.1);
    const pop = f.slow ? Math.min(1, 0.5 + f.t * 12) : f.t < 0.1 ? 0.4 + (f.t / 0.1) * 0.85 : 1.25 - Math.min(1, (f.t - 0.1) / 0.15) * 0.25;
    const h = f.base * pop;
    f.s.scale.set(h * f.aspect, h, 1);
    f.s.material.opacity = f.t < 0.65 ? 1 : 1 - (f.t - 0.65) / 0.35;
  }

  renderer.render(scene, camera);
}

// ---------- Hit test (klik-tembus, elus, geser) ----------
const ray = new THREE.Raycaster();
function hitAt(x, y) {
  const ndc = new THREE.Vector2((x / window.innerWidth) * 2 - 1, -(y / window.innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  return ray.intersectObjects(solids.concat(charSolids), false)[0] || null;
}
const isMochi = (o) => { for (let p = o; p; p = p.parent) if (p === model) return true; return false; };
let ignoring = null;
let lastHit = { x: NaN, y: NaN, hit: null };
function hitCached(x, y) {
  if (x !== lastHit.x || y !== lastHit.y) lastHit = { x, y, hit: hitAt(x, y) };
  return lastHit.hit;
}
function updateClickThrough(x, y) {
  if (state.pat) return;
  const ignore = !hitCached(x, y);
  if (ignore !== ignoring) { ignoring = ignore; invoke('set_ignore', { ignore }); }
}
function look(x, y) {
  // Kursor masuk ke area Mochi setelah lama tidak mengetik -> melambai
  const inside = x >= 0 && y >= 0 && x <= window.innerWidth && y <= window.innerHeight;
  const now = performance.now();
  if (inside && !state.cursorInside && !state.sleeping && !state.pat && now - state.lastKey > 3000 && now - state.lastWave > 15000) {
    state.lastWave = now;
    startAction('wave');
  }
  state.cursorInside = inside;
  // Kursor tepat di atas karakter: kepala (dielus pakai kursor) atau badan (geli)
  const hit = inside && model ? hitCached(x, y) : null;
  const region = hit && isMochi(hit.object) ? (hit.point.y > ST.face + lift - 0.12 ? 'head' : 'body') : null;
  if (region !== state.hover.region) {
    state.hover.region = region;
    state.hover.since = now;
    if (region === 'body' && !state.sleeping) state.hop = 0; // kaget geli: lompat kecil
  }
  if (!state.settings.eyesFollow) { state.lookTarget.set(0, 0); return; }
  const dx = x - window.innerWidth / 2, dy = y - window.innerHeight * 0.4;
  const d = Math.hypot(dx, dy) || 1;
  const k = Math.min(1, d / 180);
  state.lookTarget.set((dx / d) * k, -(dy / d) * k);
}

window.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  activity();
  const hit = hitAt(e.clientX, e.clientY);
  if (!hit) return;
  if (isMochi(hit.object) && hit.point.y > ST.face + lift - 0.3) state.pat = true;
  else if (TAURI) TAURI.window.getCurrentWindow().startDragging();
});
window.addEventListener('mouseup', () => { state.pat = false; });
window.addEventListener('contextmenu', (e) => { e.preventDefault(); invoke('show_menu'); });

// ---------- Pengaturan ----------
async function applySettings(s) {
  if (!s) return;
  if (BUDDY) {
    const female = s.buddyCharacter === 'human_f';
    s = { ...s, character: female ? 'human' : s.buddyCharacter || 'cat', gender: female ? 'female' : 'male', skin: s.buddySkin,
      accessory: 'none', outfit: 'none', hair: 'default' };
  }
  state.settings = s;
  canvas.style.opacity = s.opacity ?? 1;
  document.body.classList.toggle('green', !!s.greenScreen);
  if ((s.pose || 'tray') !== poseId) {
    applyStand(undefined, s.pose || 'tray');
    if (paws) {
      paws.left.target.copy(keyTarget('KeyF'));
      paws.right.target.copy(mouseGrip());
    }
  }
  const deskId = `${s.keyboard}|${s.mouse}|${s.tray}`;
  if (deskId !== state.deskId) {
    state.deskId = deskId;
    buildDesk(s.keyboard, s.mouse, s.tray);
    if (paws) {
      paws.left.target.copy(keyTarget('KeyF'));
      paws.right.target.copy(mouseGrip());
    }
  }
  await loadCharacter(modelIdOf(s));
  applySkin(charId, s.skin);
  const gearKey = `${s.camo || 'coyote'}|${s.patchText || ''}`, teeKey = s.shirtText || '';
  const regear = gearKey !== state.gearKey;
  if (regear) { camoId = s.camo || 'coyote'; state.gearKey = gearKey; }
  const accChanged = (s.accessory || 'none') !== accId;
  if ((s.accessory || 'none') !== accId) setAccessory(s.accessory || 'none');
  else if (accId === 'helmet' && (s.nvg || 'bino') !== nvgBuilt && !regear) setAccessory('helmet');
  if (nvgRig) nvgRig.target = s.nvgDown ? 1 : 0;
  if (regear && !accChanged && accId === 'helmet') setAccessory('helmet');
  if ((s.outfit || 'none') !== outfitId || (regear && outfitId === 'carrier') || (teeKey !== state.teeKey && outfitId === 'tee')) setOutfit(s.outfit || 'none');
  state.teeKey = teeKey;
  refreshHair();
}

// ---------- Sambungan ke backend Rust ----------
// Jendela Mochi: lewat event Tauri. Browser Source OBS (?obs=TOKEN): lewat Server-Sent Events dari server lokal
// Mochi (127.0.0.1), isi event sama persis.
const OBS = !TAURI && params.get('obs');
if (OBS) {
  document.documentElement.classList.add('obs');
  const es = new EventSource(`/obs/events?t=${encodeURIComponent(OBS)}`); // tersambung ulang otomatis bila Mochi dibuka lagi
  const on = (name, cb) => es.addEventListener(name, (m) => cb(JSON.parse(m.data)));
  // OBS: latar selalu transparan (green screen tidak perlu); tidak ada klik-tembus
  wireBackend(on, (s) => applySettings({ ...s, greenScreen: false }), false);
} else if (TAURI) {
  await applySettings(await invoke('get_settings'));
  invoke('get_layout').then((l) => l && setLegends(l.legends));
  wireBackend((name, cb) => TAURI.event.listen(name, (e) => cb(e.payload)), applySettings, true);
}
function wireBackend(on, onSettings, clickThrough) {
  on('settings', onSettings);
  // Layout keyboard dari Windows (berganti otomatis saat layout aktif berubah, mis. Win+Space)
  on('layout', (l) => setLegends(l.legends));
  on('voice', voiceLevel);
  on('command', (c) => {
    if (c.name === 'feed') feed();
    else if (c.name === 'react') react(c);
    else if (c.name === 'toast') spawnText(String(c.text || '').slice(0, 40), '#ffffff', 44);
    else if (c.name === 'snapshot') { if (!OBS && !BUDDY) snapshot(); }
    else if (c.name === 'exportGlb') { if (!OBS && !BUDDY) exportGlb(); }
    else if (c.name === 'expr') setExpr(c.value | 0);
  });
  on('input', (e) => {
    if (e.type === 'move') {
      state.peer = e.peer || null;
      if (Math.hypot(e.x - (state.lastPtr?.x ?? e.x), e.y - (state.lastPtr?.y ?? e.y)) > 2) state.lastMoveAt = performance.now();
      state.lastPtr = { x: e.x, y: e.y };
      look(e.x, e.y);
      if (clickThrough) updateClickThrough(e.x, e.y);
      mouseTo(e.nx, e.ny);
      mouseMoved();
      if (!state.sleeping) activity('move');
      return;
    }
    activity();
    if (e.type === 'key') pressKey(e.side, e.code, e.down, e.label);
    else if (e.type === 'button') mouseButton(e.button, e.down);
    else if (e.type === 'wheel') { state.wheelSpin = e.dir || 1; if (paws) paws.right.onKb = false; }
  });
}
if (!TAURI && params.get('nodesk')) tray.visible = false;
if (DESK_ONLY) { charG.visible = false; ground.visible = false; }
if (!TAURI && params.get('expr')) setExpr(Number(params.get('expr')));
if (!TAURI && params.get('feed')) setTimeout(feed, 2500);
if (!TAURI && params.get('react')) setTimeout(() => react({ kind: params.get('react'), user: 'Budi', amount: 'Rp10.000', msg: 'semangat ngodingnya!' }), 2500);
if (!TAURI && params.get('yaw')) charG.rotation.y = Number(params.get('yaw')); // demo: lihat dari samping
if (!TAURI && !OBS && params.get('nvgtoggle')) { // demo: turunkan NVG setelah 3 detik (uji animasi)
  setTimeout(() => { if (nvgRig) nvgRig.target = 1; }, 3000);
}
if (!TAURI && !OBS && params.get('accswap')) { // demo: ganti aksesori di tengah animasi (uji posisi)
  setTimeout(() => setAccessory(params.get('accswap')), 4000);
}
if (!TAURI && !OBS) {
  // Demo web: input lokal di halaman.
  const LEFT = new Set(['Escape', 'Backquote', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Tab', 'KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'CapsLock', 'KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'IntlBackslash', 'ShiftLeft', 'KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'ControlLeft', 'AltLeft', 'MetaLeft', 'Space']);
  const SHOW = { Enter: '↵', Backspace: '⌫', ' ': '␣', Shift: '⇧', Control: 'Ctrl', Tab: '⇥', Escape: 'Esc', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };
  const show = (e) => SHOW[e.key] || (e.key.length === 1 ? e.key.toUpperCase() : e.key);
  const onKey = (down) => (e) => { activity(); pressKey(LEFT.has(e.code) ? 'left' : 'right', e.code, down, show(e)); };
  window.addEventListener('keydown', onKey(true));
  window.addEventListener('keyup', onKey(false));
  window.addEventListener('mousemove', (e) => {
    look(e.clientX, e.clientY);
    mouseTo(e.clientX / window.innerWidth, e.clientY / window.innerHeight);
    mouseMoved();
    activity('move');
  });
  window.addEventListener('mousedown', (e) => mouseButton(e.button === 2 ? 2 : 1, true));
  window.addEventListener('mouseup', (e) => mouseButton(e.button === 2 ? 2 : 1, false));
  window.addEventListener('wheel', (e) => { state.wheelSpin = Math.sign(e.deltaY); });
  await applySettings({
    character: params.get('char') || 'hamster', skin: params.get('skin'), gender: params.get('gender') || 'male', accessory: params.get('acc') || 'none', outfit: params.get('outfit') || 'none', nvg: params.get('nvg') || 'bino', nvgDown: params.get('nvgdown') === '1', brb: params.get('brb') === '1', hair: params.get('hair') || 'default', camo: params.get('camo') || 'coyote', patchText: params.get('patch') || '', shirtText: params.get('shirt') || '', opacity: 1, eyesFollow: true, floatKeys: true,
    keyboard: params.get('kb'), mouse: params.get('mouse'), tray: params.get('tray'), pose: params.get('mode'),
  });
  // Uji ganti karakter saat berjalan: &swap=lizard
  if (params.get('swap')) await applySettings({ ...state.settings, character: params.get('swap'), skin: null });

  // Label keyboard: layout uji (?layout=azerty) atau layout asli dari browser (Chrome: Keyboard API).
  const TEST_LAYOUTS = {
    azerty: { KeyQ: 'A', KeyW: 'Z', KeyA: 'Q', Semicolon: 'M', KeyZ: 'W', KeyM: ',', Comma: ';', Period: ':', Slash: '!' },
    qwertz: { KeyY: 'Z', KeyZ: 'Y', Semicolon: 'Ö', Slash: '-' },
  };
  if (TEST_LAYOUTS[params.get('layout')]) setLegends({ ...QWERTY, ...TEST_LAYOUTS[params.get('layout')] });
  else navigator.keyboard?.getLayoutMap?.().then((map) => {
    const legends = {};
    for (const code of Object.keys(keys)) if (map.get(code)) legends[code] = map.get(code).toUpperCase();
    setLegends({ ...QWERTY, ...legends });
  }).catch(() => {});

  // Pose uji. Aksi idle dibekukan di titik tertentu dengan &at=0..1.
  const pose = params.get('pose');
  const at = Number(params.get('at') ?? 0.5);
  if (pose === 'typing' || pose === 'float' || pose === 'focus') {
    pressKey('left', 'KeyE', true, 'E');
    pressKey('right', 'KeyJ', true, 'J');
    paws.left.last = paws.right.last = 1e12;
    state.lastKey = 1e12;
  }
  if (pose === 'focus') { state.focus = 1; state.keyTimes = Array(20).fill(1e12); }
  if (pose === 'float') {
    ['H', 'A', 'L', '↵', 'O'].forEach((l, i) => { spawnFloat(l, keyTarget(['KeyH', 'KeyA', 'KeyL', 'KeyP', 'KeyO'][i])); floats.at(-1).t = 0.12 + i * 0.13; });
    paws.right.onKb = false;
    paws.right.last = -1e9;
    mouseTo(1, 0);
  }
  if (params.get('talk')) {
    state.settings.talk = true;
    // pola bicara tiruan: suku kata ~5/detik dengan jeda, plus derau ruangan
    const amp = Number(params.get('talk'));
    setInterval(() => {
      const ts = performance.now() / 1000;
      const syl = Math.max(0, Math.sin(ts * 31)) * (Math.sin(ts * 2.3) > -0.4 ? 1 : 0);
      const lvl = 0.004 + amp * syl * (0.7 + 0.3 * Math.random());
      // &vowels=aiueo: tiru data vokal dari Rust (satu vokal per suku kata, '-' saat jeda)
      const seq = params.get('vowels');
      voiceLevel(seq ? [lvl, syl > 0.2 ? seq[Math.floor(ts * 31 / (2 * Math.PI)) % seq.length] : '-'] : lvl);
    }, 33);
  }
  if (pose === 'sleep') { state.sleeping = true; state.lastActivity = -1e12; }
  if (pose === 'pat') state.pat = true;
  if (pose === 'startle') { state.startle = 1; state.lastActivity = 1e12; }
  if (pose in ACTIONS) {
    state.lastActivity = 1e12;
    startAction(pose);
    state.action.dur = 1e9; // bekukan di titik "at"
    state.actionT = at;
  }
}

requestAnimationFrame(frame);
