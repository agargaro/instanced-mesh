import {
  BufferGeometry, Color, ConeGeometry, CylinderGeometry, Float32BufferAttribute, IcosahedronGeometry, MathUtils, Mesh, MeshLambertMaterial,
  PlaneGeometry
} from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { createRandom, hash3 } from './random.js';

/** Height of the ground at a point: rolling hills around a central hilltop. */
export function terrainHeight(x: number, z: number): number {
  return 7 * Math.sin(x * 0.0105 + 1.3) * Math.cos(z * 0.0092 - 0.4)
    + 3.2 * Math.sin(x * 0.024 - z * 0.019 + 0.7)
    + 1.4 * Math.cos(x * 0.051 + z * 0.043)
    + 20 * Math.exp(-(x * x + z * z) / 3600);
}

const grass = new Color(0x6f8d3c);
const forestFloor = new Color(0x48652b);
const dryGrass = new Color(0xa39a52);

/** Low-poly ground of `size` × `size` units centered on the origin, flat shaded, receiving shadows. */
export function createTerrain(size: number, cellSize = 10): Mesh {
  const segments = Math.round(size / cellSize);
  const geometry = new PlaneGeometry(size, size, segments, segments);
  geometry.rotateX(-Math.PI / 2);
  geometry.deleteAttribute('uv');

  const position = geometry.getAttribute('position');
  const colors = new Float32Array(position.count * 3);
  const color = new Color();
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const z = position.getZ(i);
    const y = terrainHeight(x, z);
    position.setY(i, y);
    const dry = 0.5 + 0.5 * Math.sin(x * 0.007 - 0.8) * Math.cos(z * 0.0083 + 2.1);
    color.copy(forestFloor).lerp(grass, Math.min(Math.max((y + 6) / 22, 0), 1)).lerp(dryGrass, dry * dry * 0.55);
    color.multiplyScalar(0.92 + hash3(x, y, z) * 0.16).toArray(colors, i * 3);
  }
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();

  const terrain = new Mesh(geometry, new MeshLambertMaterial({ vertexColors: true, flatShading: true }));
  terrain.receiveShadow = true;
  return terrain;
}

const _bottom = new Color();
const _top = new Color();
const _color = new Color();

/** Vertex colors from `bottom` to `top` along the height of the part; faces looking down get `under`. */
function paint(geometry: BufferGeometry, bottom: number, top: number, under = bottom): BufferGeometry {
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  const minY = box === null ? 0 : box.min.y;
  const height = box === null ? 1 : Math.max(box.max.y - minY, 1e-6);
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const colors = new Float32Array(position.count * 3);
  _bottom.setHex(bottom);
  _top.setHex(top);
  for (let i = 0; i < position.count; i++) {
    const y = position.getY(i);
    if (normal.getY(i) < -0.7) _color.setHex(under);
    else _color.copy(_bottom).lerp(_top, (y - minY) / height);
    _color.multiplyScalar(0.94 + hash3(position.getX(i), y, position.getZ(i)) * 0.12).toArray(colors, i * 3);
  }
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  return geometry;
}

/** Moves each vertex away from the vertical axis by a factor in [1 - amount, 1 + amount], the same for equal positions. */
function jitter(geometry: BufferGeometry, amount: number, drop = 0): BufferGeometry {
  const position = geometry.getAttribute('position');
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const y = position.getY(i);
    const z = position.getZ(i);
    const h = hash3(x, y, z);
    const s = 1 + (h * 2 - 1) * amount;
    position.setXYZ(i, x * s, y - h * drop, z * s);
  }
  return geometry;
}

function trunk(height: number, bottomRadius: number, topRadius: number, bottom: number, top: number): BufferGeometry {
  const geometry = new CylinderGeometry(topRadius, bottomRadius, height, 5, 1, true);
  geometry.deleteAttribute('uv');
  geometry.translate(0, height / 2 - 0.3, 0);
  return paint(geometry, bottom, top);
}

/** A round blob: indexed so that jittered vertices stay shared by their faces. */
function blob(radius: number, detail: number, amount: number): BufferGeometry {
  const source = new IcosahedronGeometry(radius, detail);
  source.deleteAttribute('normal');
  source.deleteAttribute('uv');
  const geometry = jitter(mergeVertices(source), amount);
  geometry.computeVertexNormals();
  return geometry;
}

/** Conifer of three stacked cones on a short trunk: 52 triangles, about 6.5 units tall. */
export function createPineGeometry(): BufferGeometry {
  const random = createRandom(11);
  const parts = [trunk(2.4, 0.26, 0.15, 0x3f2c1e, 0x6a4a30)];
  const tiers = [
    [2.15, 3.1, 1.2, 0x1c4a2b, 0x3b7a42],
    [1.65, 2.8, 2.6, 0x21532f, 0x458a48],
    [1.1, 2.5, 3.95, 0x285e33, 0x529b52]
  ];
  for (const [radius, height, base, bottom, top] of tiers) {
    const cone = new ConeGeometry(radius, height, 7, 1, false);
    cone.deleteAttribute('uv');
    cone.rotateY(random() * Math.PI);
    jitter(cone, 0.1, 0.25);
    cone.translate(0, base + height / 2, 0);
    parts.push(paint(cone, bottom, top, 0x14301d));
  }
  return finish(parts);
}

/** Broadleaf tree with a pale crown, tinted per instance: 130 triangles, about 5.5 units tall. */
export function createBroadleafGeometry(): BufferGeometry {
  const crown = blob(1.8, 1, 0.13);
  crown.scale(1, 0.84, 1);
  crown.translate(0, 3.75, 0);
  const left = blob(1.05, 0, 0.12);
  left.translate(-1.2, 3.25, 0.45);
  const right = blob(0.95, 0, 0.12);
  right.translate(0.9, 3.45, -0.85);
  return finish([
    trunk(2.8, 0.24, 0.13, 0x2e2117, 0x4d3828),
    paint(crown, 0xa9b391, 0xf3f1d8, 0x8d977a),
    paint(left, 0xa9b391, 0xe6e5c8, 0x8d977a),
    paint(right, 0xa9b391, 0xe6e5c8, 0x8d977a)
  ]);
}

function finish(parts: BufferGeometry[]): BufferGeometry {
  const geometry = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  geometry.computeBoundingSphere();
  return geometry;
}

/** Trees of one species, 6 floats each: x, y, z, rotation around y, horizontal scale, vertical scale. */
export interface Species {
  data: Float32Array;
  count: number;
}

export interface Forest {
  pines: Species;
  broadleaves: Species;
  /** Radius of the disk the trees fill. */
  radius: number;
}

/** Ground area of a grid cell: at most one tree per cell. */
const cellArea = 48;
const clearing = 14;

/** Probability of a tree in a cell: groves where it is high, meadows where it is zero. */
function treeChance(x: number, z: number): number {
  const field = 0.6 * Math.sin(x * 0.0093 + 1) * Math.cos(z * 0.0108 - 2) + 0.4 * Math.sin(x * 0.024 - z * 0.019 + 3);
  // Wooded slopes below the hilltop, so the view starts in the forest.
  const slopes = 0.45 * Math.exp(-(x * x + z * z) / 40000);
  return MathUtils.smoothstep(field + slopes, -0.35, 0.35);
}

/**
 * Scatters exactly `count` trees on a jittered grid in a disk around the origin, in groves separated by meadows, with a
 * clearing on the hilltop. Pines and broadleaf trees grow in separate groves.
 */
export function scatterForest(count: number, seed = 1): Forest {
  const random = createRandom(seed);
  const cell = Math.sqrt(cellArea);
  // About half of the cells hold a tree: sample twice the area needed, with a margin.
  const candidateRadius = Math.sqrt((count * cellArea * 2.6) / Math.PI) + clearing;
  const cells = Math.ceil(candidateRadius / cell);
  const xs = new Float32Array(Math.ceil(Math.PI * (cells + 1) * (cells + 1)) + 16);
  const zs = new Float32Array(xs.length);
  const distances = new Float32Array(xs.length);
  let candidates = 0;

  for (let ix = -cells; ix < cells; ix++) {
    for (let iz = -cells; iz < cells; iz++) {
      const x = (ix + 0.5 + (random() - 0.5) * 0.9) * cell;
      const z = (iz + 0.5 + (random() - 0.5) * 0.9) * cell;
      const distance = x * x + z * z;
      if (distance > candidateRadius * candidateRadius || distance < clearing * clearing || random() >= treeChance(x, z)) continue;
      xs[candidates] = x;
      zs[candidates] = z;
      distances[candidates++] = distance;
    }
  }

  // Keep the `count` candidates closest to the center, so the forest is a disk.
  const sorted = distances.slice(0, candidates).sort();
  const limit = sorted[Math.min(count, candidates) - 1];
  const pines = new Float32Array(count * 6);
  const broadleaves = new Float32Array(count * 6);
  let pineCount = 0;
  let broadleafCount = 0;
  let planted = 0;

  for (let i = 0; i < candidates && planted < count; i++) {
    if (distances[i] > limit) continue;
    const x = xs[i];
    const z = zs[i];
    const y = terrainHeight(x, z);
    const grove = Math.sin(x * 0.017 + 0.5) * Math.cos(z * 0.015 - 1.2) + y * 0.025 + (random() - 0.5) * 0.9;
    const isPine = grove > -0.1;
    const target = isPine ? pines : broadleaves;
    const offset = (isPine ? pineCount++ : broadleafCount++) * 6;
    const scale = 0.8 + random() * 0.55;
    target[offset] = x;
    target[offset + 1] = y;
    target[offset + 2] = z;
    target[offset + 3] = random() * Math.PI * 2;
    target[offset + 4] = scale;
    target[offset + 5] = scale * (0.88 + random() * 0.3);
    planted++;
  }

  return {
    pines: { data: pines, count: pineCount },
    broadleaves: { data: broadleaves, count: broadleafCount },
    radius: Math.sqrt(limit)
  };
}
