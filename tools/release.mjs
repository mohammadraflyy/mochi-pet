// Rilis ke GitHub Releases: build bertanda tangan, buat latest.json untuk updater, unggah lewat `gh`.
// Pakai: naikkan "version" di src-tauri/tauri.conf.json (+ Cargo.toml, package.json), lalu `npm run release -- "catatan rilis"`.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32', ...opts });
  if (r.status !== 0) process.exit(r.status ?? 1);
  return r;
};
const conf = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'));
const version = conf.version, tag = `v${version}`;
const endpoint = conf.plugins.updater.endpoints[0];
const repo = endpoint.match(/github\.com\/([^/]+\/[^/]+)\//)[1];
const notes = process.argv[2] || `Mochi ${version}`;

run('npm', ['run', 'build']);
const dir = 'src-tauri/target/release/bundle/nsis';
const exe = `${conf.productName}_${version}_x64-setup.exe`;
if (!existsSync(`${dir}/${exe}.sig`)) { console.error('File .sig tidak ada: kunci updater (~/.tauri/mochi.key) diperlukan'); process.exit(1); }
const latest = {
  version,
  notes,
  pub_date: new Date().toISOString(),
  platforms: {
    'windows-x86_64': {
      signature: readFileSync(`${dir}/${exe}.sig`, 'utf8').trim(),
      url: `https://github.com/${repo}/releases/download/${tag}/${exe}`,
    },
  },
};
writeFileSync(`${dir}/latest.json`, JSON.stringify(latest, null, 2));
run('gh', ['release', 'create', tag, `${dir}/${exe}`, `${dir}/${exe}.sig`, `${dir}/latest.json`, '--repo', repo, '--title', `Mochi ${version}`, '--notes', notes]);
console.log(`Rilis ${tag} terunggah ke https://github.com/${repo}/releases/tag/${tag}`);
