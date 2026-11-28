// Build Tauri + tanda tangan file pembaruan. Kunci privat updater dibaca dari ~/.tauri/mochi.key (JANGAN di-commit).
// Tanpa kunci, build tetap jalan tapi tanpa file pembaruan (.sig).
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const keyPath = process.env.MOCHI_UPDATER_KEY || join(homedir(), '.tauri', 'mochi.key');
const env = { ...process.env };
const args = ['tauri', 'build'];
if (existsSync(keyPath)) {
  env.TAURI_SIGNING_PRIVATE_KEY = readFileSync(keyPath, 'utf8').trim();
  env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ??= '';
} else {
  console.warn(`[build] kunci updater tidak ada (${keyPath}): build tanpa file pembaruan`);
  args.push('--config', JSON.stringify({ bundle: { createUpdaterArtifacts: false } }));
}
const r = spawnSync('npx', args, { stdio: 'inherit', env, shell: process.platform === 'win32' });
process.exit(r.status ?? 1);
