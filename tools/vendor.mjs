// Salin modul Three.js yang dipakai UI ke ui/vendor (tanpa bundler). Struktur addons dipertahankan
// karena import map memetakan "three/addons/" ke "./vendor/addons/".
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const src = 'node_modules/three';
const files = {
  'build/three.module.min.js': 'three.module.min.js',
  'build/three.core.min.js': 'three.core.min.js',
  'examples/jsm/geometries/RoundedBoxGeometry.js': 'addons/geometries/RoundedBoxGeometry.js',
  'examples/jsm/loaders/GLTFLoader.js': 'addons/loaders/GLTFLoader.js',
  'examples/jsm/exporters/GLTFExporter.js': 'addons/exporters/GLTFExporter.js',
  'examples/jsm/utils/BufferGeometryUtils.js': 'addons/utils/BufferGeometryUtils.js',
  'examples/jsm/utils/SkeletonUtils.js': 'addons/utils/SkeletonUtils.js',
};
for (const [from, to] of Object.entries(files)) {
  mkdirSync(dirname(`ui/vendor/${to}`), { recursive: true });
  copyFileSync(`${src}/${from}`, `ui/vendor/${to}`);
}
console.log('three.js disalin ke ui/vendor');
