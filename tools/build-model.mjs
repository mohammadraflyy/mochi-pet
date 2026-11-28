// Bangun ulang semua karakter (ui/models/<karakter>.glb) dari script Blender.
//   npm run model                 -> semua karakter
//   npm run model -- gecko bunny  -> karakter tertentu
// Atur variabel BLENDER bila Blender ada di lokasi lain.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

const candidates = [
  process.env.BLENDER,
  'C:/Program Files/Blender Foundation/Blender 4.5/blender.exe',
  '/Applications/Blender.app/Contents/MacOS/Blender',
  'blender',
].filter(Boolean);
const blender = candidates.find((c) => c === 'blender' || existsSync(c));
mkdirSync('ui/models', { recursive: true });
execFileSync(blender, [
  '-b', '--factory-startup', '-P', 'tools/blender/build_mochi.py', '--',
  resolve('ui/models'), resolve('tools/blender'), ...process.argv.slice(2),
], { stdio: 'inherit' });
// Model lama (satu karakter) dari versi sebelumnya
for (const old of ['ui/models/mochi.glb', 'tools/blender/mochi.blend']) if (existsSync(old)) rmSync(old);
