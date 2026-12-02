import { readFileSync } from 'node:fs';

const COMPONENTS = { 5120: 'i8', 5121: 'u8', 5122: 'i16', 5123: 'u16', 5125: 'u32', 5126: 'f32' };

function inspectGlb(file, buffer) {
  const json = JSON.parse(buffer.subarray(20, 20 + buffer.readUInt32LE(12)).toString());
  const viewBytes = (index) => json.bufferViews[index].byteLength;
  let triangles = 0;
  let vertices = 0;
  console.log(`${file}: ${buffer.length} bytes`);
  console.log(`  extensions: ${(json.extensionsUsed ?? []).join(', ') || 'none'}`);
  console.log(`  nodes ${json.nodes?.length ?? 0}, skins ${json.skins?.length ?? 0}, materials ${json.materials?.length ?? 0}, animations ${json.animations?.length ?? 0}`);
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives) {
      const count = primitive.indices === undefined ? json.accessors[primitive.attributes.POSITION].count : json.accessors[primitive.indices].count;
      const attributes = Object.entries(primitive.attributes).map(([name, index]) => {
        const accessor = json.accessors[index];
        return `${name}:${accessor.type}/${COMPONENTS[accessor.componentType]}${accessor.normalized === true ? 'n' : ''}`;
      });
      triangles += count / 3;
      vertices += json.accessors[primitive.attributes.POSITION].count;
      console.log(`  mesh ${mesh.name ?? '(unnamed)'}: ${count / 3} tris, ${json.accessors[primitive.attributes.POSITION].count} verts, ${attributes.join(' ')}, targets ${primitive.targets?.length ?? 0}`);
    }
  }
  console.log(`  total: ${triangles} tris, ${vertices} verts`);
  for (const image of json.images ?? []) {
    console.log(`  image ${image.name ?? '(unnamed)'}: ${image.mimeType ?? image.uri}, ${image.bufferView === undefined ? 'external' : `${viewBytes(image.bufferView)} bytes`}`);
  }
  for (const material of json.materials ?? []) {
    const maps = ['normalTexture', 'occlusionTexture', 'emissiveTexture'].filter((key) => material[key] !== undefined);
    const pbr = material.pbrMetallicRoughness ?? {};
    if (pbr.baseColorTexture !== undefined) maps.unshift('baseColorTexture');
    if (pbr.metallicRoughnessTexture !== undefined) maps.push('metallicRoughnessTexture');
    console.log(`  material ${material.name ?? '(unnamed)'}: ${maps.join(', ') || 'no maps'}`);
  }
  if (json.animations !== undefined) console.log(`  clips: ${json.animations.map((clip) => clip.name).join(', ')}`);
}

function inspectKtx2(file, buffer) {
  const dfd = buffer.readUInt32LE(48);
  const blockSize = buffer.readUInt16LE(dfd + 10);
  const model = buffer[dfd + 12];
  const transfer = buffer[dfd + 14];
  const scheme = ['none', 'BasisLZ (ETC1S)', 'Zstandard', 'ZLIB'][buffer.readUInt32LE(44)] ?? 'unknown';
  const encoding = model === 163 ? 'ETC1S' : model === 166 ? 'UASTC' : `color model ${model}`;
  console.log(`${file}: ${buffer.length} bytes, ${buffer.readUInt32LE(20)}x${buffer.readUInt32LE(24)}, layers ${buffer.readUInt32LE(32)}, levels ${buffer.readUInt32LE(40)}, `
    + `${encoding}, ${scheme}, ${transfer === 2 ? 'sRGB' : 'linear'}, ${(blockSize - 24) / 16} channel sample(s)`);
}

for (const file of process.argv.slice(2)) {
  const buffer = readFileSync(file);
  if (file.toLowerCase().endsWith('.ktx2')) inspectKtx2(file, buffer);
  else inspectGlb(file, buffer);
}
