import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';

const separator = process.argv.indexOf('--');
const args = separator === -1 ? process.argv.slice(2) : process.argv.slice(2, separator);
const flags = separator === -1 ? ['-tc'] : process.argv.slice(separator + 1);
const [gltfpack, outDir, ...images] = args;
if (gltfpack === undefined || outDir === undefined || images.length === 0) {
  console.error('Usage: node encode-textures.mjs <gltfpack> <outDir> <image...> [-- <gltfpack texture flags, default -tc>]');
  process.exit(1);
}

const triangle = Buffer.alloc(60);
[0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1].forEach((value, index) => triangle.writeFloatLE(value, index * 4));
const temp = resolve(outDir, '.encode-textures');
mkdirSync(join(temp, 'out'), { recursive: true });
for (const image of images) {
  const name = basename(image, extname(image));
  copyFileSync(image, join(temp, basename(image)));
  const gltf = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    textures: [{ source: 0 }], images: [{ uri: basename(image), name }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' }
    ],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 24 }],
    buffers: [{ byteLength: triangle.length, uri: `data:application/octet-stream;base64,${triangle.toString('base64')}` }]
  };
  writeFileSync(join(temp, `${name}.gltf`), JSON.stringify(gltf));
  execFileSync(gltfpack, ['-i', join(temp, `${name}.gltf`), '-o', join(temp, 'out', `${name}.gltf`), ...flags], { stdio: 'inherit' });
  renameSync(join(temp, 'out', `${name}.ktx2`), join(outDir, `${name}.ktx2`));
  console.log(`${image} -> ${join(outDir, `${name}.ktx2`)}`);
}
rmSync(temp, { recursive: true });
