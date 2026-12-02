import { BufferGeometry, CanvasTexture, Float32BufferAttribute, Mesh, MeshLambertMaterial, SRGBColorSpace } from 'three';
import { Random } from '../shared/random.js';

/** Grass color and the width of the mowing stripes (m). */
const GRASS = '#5b7a3a';
const STRIPE_WIDTH = 9;
/** The terrain is a disc of this radius (m), with rings that grow wider away from the center, and this many sectors. */
const RADIUS = 1400;
const RINGS = 150;
const SECTORS = 256;
/** Distances (m) over which the hills around the plain rise, and their mean height. */
const HILLS_START = 420;
const HILLS_END = 1100;
const HILLS_HEIGHT = 70;

/**
 * Height of the ground at (`x`, `z`): gentle rolls of a few meters under the flags, rising into hills around the plain that stand
 * against the sky.
 */
export function terrainHeight(x: number, z: number): number {
  const rolling = 3.2 * Math.sin(x * 0.014 + 0.4) * Math.cos(z * 0.011 - 0.3) + 1.8 * Math.sin((x + z) * 0.022 + 1.1) + 0.9 * Math.cos((x - 2 * z) * 0.031);
  const distance = Math.sqrt(x * x + z * z);
  if (distance <= HILLS_START) return rolling;
  const u = Math.min((distance - HILLS_START) / (HILLS_END - HILLS_START), 1);
  const angle = Math.atan2(z, x);
  const ridge = HILLS_HEIGHT * (1 + 0.5 * Math.sin(angle * 3 + 0.5) + 0.3 * Math.sin(angle * 7 + 1.7));
  return rolling + u * u * (3 - 2 * u) * ridge;
}

/**
 * The ground: a disc of rings around the field, fine near the flags and coarse in the hills, with a mowed lawn of `lawnSize`
 * meters painted on a canvas of `resolution` pixels; beyond the lawn the texture clamps to plain grass.
 */
export function createTerrain(lawnSize: number, resolution: number): Mesh {
  const texture = new CanvasTexture(paintLawn(lawnSize, resolution));
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  const ground = new Mesh(createTerrainGeometry(lawnSize), new MeshLambertMaterial({ map: texture }));
  ground.receiveShadow = true;
  return ground;
}

function createTerrainGeometry(lawnSize: number): BufferGeometry {
  const positions: number[] = [0, terrainHeight(0, 0), 0];
  const uvs: number[] = [0.5, 0.5];
  const index: number[] = [];
  for (let ring = 1; ring <= RINGS; ring++) {
    const t = ring / RINGS;
    const radius = RADIUS * t * t;
    for (let s = 0; s < SECTORS; s++) {
      const angle = s / SECTORS * Math.PI * 2;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      positions.push(x, terrainHeight(x, z), z);
      uvs.push(x / lawnSize + 0.5, 0.5 - z / lawnSize);
    }
  }
  for (let s = 0; s < SECTORS; s++) index.push(0, 1 + (s + 1) % SECTORS, 1 + s);
  for (let ring = 1; ring < RINGS; ring++) {
    const inner = 1 + (ring - 1) * SECTORS;
    const outer = inner + SECTORS;
    for (let s = 0; s < SECTORS; s++) {
      const next = (s + 1) % SECTORS;
      index.push(inner + s, inner + next, outer + s, inner + next, outer + next, outer + s);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

/** Stripes along the wind (x) and soft patches, fading at the border into the plain grass the texture clamps to. */
function paintLawn(size: number, resolution: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = resolution;
  canvas.height = resolution;
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('No 2D canvas context for the lawn.');
  const random = new Random(21);
  const pixels = resolution / size;
  context.fillStyle = GRASS;
  context.fillRect(0, 0, resolution, resolution);

  context.fillStyle = 'rgba(214, 232, 170, 0.08)';
  for (let y = 0; y < resolution; y += STRIPE_WIDTH * pixels * 2) context.fillRect(0, y, resolution, STRIPE_WIDTH * pixels);

  for (let i = 0; i < 260; i++) {
    const x = random.range(0, resolution);
    const y = random.range(0, resolution);
    const radius = random.range(6, 32) * pixels;
    const tone = random.next() < 0.5 ? '44, 66, 22' : '150, 160, 72';
    const patch = context.createRadialGradient(x, y, 0, x, y, radius);
    patch.addColorStop(0, `rgba(${tone}, ${random.range(0.06, 0.14).toFixed(3)})`);
    patch.addColorStop(1, `rgba(${tone}, 0)`);
    context.fillStyle = patch;
    context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }

  const half = resolution / 2;
  const border = context.createRadialGradient(half, half, half * 0.8, half, half, half);
  border.addColorStop(0, 'rgba(91, 122, 58, 0)');
  border.addColorStop(1, 'rgba(91, 122, 58, 1)');
  context.fillStyle = border;
  context.fillRect(0, 0, resolution, resolution);
  return canvas;
}
