import { BufferGeometry, CircleGeometry, Color, Float32BufferAttribute, MathUtils, Mesh, MeshLambertMaterial, PlaneGeometry, Vector3 } from 'three';
import type { Material } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createRandom, hash3 } from '../shared/random.js';
import type { HouseKind } from './buildings.js';

/**
 * The village covers a hill. One street climbs it in a spiral of five turns, from `outerRadius` to the plaza, with houses on
 * both sides; a straight road runs from the plaza down to the countryside, lined with cypresses beyond the houses.
 */
export const plazaRadius = 13;
const outerRadius = 150;
const innerRadius = 22;
const turns = 5;
/** Meters the spiral moves toward the center per radian: one turn is about 26 m from the next. */
const pitch = (outerRadius - innerRadius) / (turns * Math.PI * 2);
/** Direction of the road, as an angle around the y axis from +x toward +z. */
const roadAngle = -2.2;
const streetWidth = 4.4;
const roadWidth = 5;
const roadEnd = 560;

/** Height of the ground: the hill of the village, rolling fields around it, hills on the horizon. */
export function groundHeight(x: number, z: number): number {
  const r = Math.hypot(x, z);
  const hill = 26 * (1 - MathUtils.smoothstep(r, 8, 190));
  const rolling = 2 * Math.sin(x * 0.029 + 0.4) * Math.cos(z * 0.025 - 0.9) * MathUtils.smoothstep(r, 60, 220);
  const horizon = MathUtils.smoothstep(r, 300, 640) * (34 + 26 * Math.sin(x * 0.0093 + 0.6) * Math.cos(z * 0.011 - 1.1));
  return hill + rolling + horizon;
}

/** A path on the ground sampled about every meter, with the cumulative length at each point. */
export class Path {
  public readonly total: number;
  private readonly _points: Float32Array;
  private readonly _lengths: Float32Array;

  /** `points` lists x, z pairs. */
  public constructor(points: readonly number[]) {
    const count = points.length / 2;
    this._points = new Float32Array(points);
    this._lengths = new Float32Array(count);
    for (let i = 1; i < count; i++) {
      this._lengths[i] = this._lengths[i - 1] + Math.hypot(points[i * 2] - points[i * 2 - 2], points[i * 2 + 1] - points[i * 2 - 1]);
    }
    this.total = this._lengths[count - 1];
  }

  /** Point at arc length `s`, wrapped around the path, on the ground plane (y = 0), and the unit direction of travel. */
  public sample(s: number, position: Vector3, direction: Vector3): void {
    const lengths = this._lengths;
    const points = this._points;
    const at = ((s % this.total) + this.total) % this.total;
    let low = 0;
    let high = lengths.length - 1;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (lengths[middle] <= at) low = middle;
      else high = middle;
    }
    const t = (at - lengths[low]) / Math.max(lengths[high] - lengths[low], 1e-6);
    const x0 = points[low * 2];
    const z0 = points[low * 2 + 1];
    const dx = points[high * 2] - x0;
    const dz = points[high * 2 + 1] - z0;
    position.set(x0 + dx * t, 0, z0 + dz * t);
    direction.set(dx, 0, dz).normalize();
  }
}

/** The spiral street from the outer end to the plaza. */
function spiralPoints(): number[] {
  const points: number[] = [];
  const end = turns * Math.PI * 2;
  let theta = 0;
  while (true) {
    const radius = outerRadius - pitch * theta;
    points.push(Math.cos(roadAngle + theta) * radius, Math.sin(roadAngle + theta) * radius);
    if (theta >= end) break;
    theta = Math.min(theta + 1 / Math.hypot(radius, pitch), end);
  }
  return points;
}

/** The road from radius `from` to radius `to`. */
function roadPoints(from: number, to: number): number[] {
  const points: number[] = [];
  const steps = Math.ceil(Math.abs(to - from));
  for (let i = 0; i <= steps; i++) {
    const radius = from + ((to - from) * i) / steps;
    points.push(Math.cos(roadAngle) * radius, Math.sin(roadAngle) * radius);
  }
  return points;
}

/** Distance from (x, z) to the road, a ray from the center. */
function roadDistance(x: number, z: number): number {
  const along = x * Math.cos(roadAngle) + z * Math.sin(roadAngle);
  if (along < 0) return Math.hypot(x, z);
  return Math.abs(x * Math.sin(roadAngle) - z * Math.cos(roadAngle));
}

/** Instances of the village, as flat arrays. */
export interface VillagePlan {
  /** Per house kind: x, y, z, rotation around y, scale x, y, z, tint (0 to 1). */
  houses: number[][];
  /** x, y, z, rotation, horizontal scale, vertical scale. */
  cypresses: number[];
  /** x, y, z, rotation. */
  lamps: number[];
  /** Up the spiral to the plaza and down the road to the start: the loop of the lantern procession. */
  procession: Path;
}

const _point = new Vector3();
const _direction = new Vector3();

/**
 * Houses on both sides of the spiral, facing it, with sizes, kinds and tints at random; gaps where the road crosses and a few
 * alleys. Cypresses grow in the back gardens, in the alleys, along the road and in clusters in the fields.
 */
export function planVillage(kinds: readonly HouseKind[]): VillagePlan {
  const random = createRandom(23);
  const spiral = new Path(spiralPoints());
  const plan: VillagePlan = {
    houses: kinds.map(() => []),
    cypresses: [],
    lamps: [],
    procession: new Path([...spiralPoints(), ...roadPoints(innerRadius, outerRadius).slice(2)])
  };

  function addCypress(x: number, z: number, scale = 1): void {
    plan.cypresses.push(x, groundHeight(x, z) - 0.2, z, random() * Math.PI * 2, (0.85 + random() * 0.25) * scale, (0.75 + random() * 0.5) * scale);
  }

  for (const side of [-1, 1]) {
    let s = random() * 4;
    while (s < spiral.total - 6) {
      const kind = Math.floor(random() * kinds.length);
      const scaleX = 0.88 + random() * 0.24;
      const scaleZ = 0.92 + random() * 0.16;
      const width = kinds[kind].width * scaleX;
      const depth = kinds[kind].depth * scaleZ;
      s += width / 2;
      spiral.sample(s, _point, _direction);
      // Outward normal of the street, then the house center beside it.
      const offset = streetWidth / 2 + 0.8 + depth / 2;
      const x = _point.x - _direction.z * offset * side;
      const z = _point.z + _direction.x * offset * side;
      const clear = roadDistance(x, z) > Math.max(width, depth) / 2 + roadWidth / 2 + 1 && Math.hypot(x, z) - depth / 2 > plazaRadius + 2;
      if (clear && random() > 0.05) {
        plan.houses[kind].push(x, groundHeight(x, z), z, Math.atan2(_point.x - x, _point.z - z), scaleX, 0.9 + random() * 0.25, scaleZ, random());
      } else if (clear) {
        addCypress(x, z, 0.9);
      }
      s += width / 2 + 0.2 + random() * 1.4;
    }
  }

  // Back gardens, between a turn and the next one inside it.
  for (let s = 0; s < spiral.total - 160; s += 6 + random() * 10) {
    spiral.sample(s, _point, _direction);
    const offset = streetWidth / 2 + 10.6;
    const x = _point.x + _direction.z * offset;
    const z = _point.z - _direction.x * offset;
    if (random() < 0.6 && roadDistance(x, z) > 6) addCypress(x, z);
  }

  // Lamps on alternate sides of the spiral, at the edge of the street.
  for (let s = 8, i = 0; s < spiral.total; s += 17, i++) {
    spiral.sample(s, _point, _direction);
    const side = i % 2 === 0 ? 1 : -1;
    const x = _point.x - _direction.z * 2 * side;
    const z = _point.z + _direction.x * 2 * side;
    if (roadDistance(x, z) > roadWidth / 2 + 1) plan.lamps.push(x, groundHeight(x, z), z, random() * Math.PI * 2);
  }

  // The avenue of the road, then clusters in the fields.
  for (let radius = outerRadius + 14; radius < roadEnd; radius += 9) {
    for (const side of [-1, 1]) {
      const x = Math.cos(roadAngle) * radius - Math.sin(roadAngle) * 4.4 * side;
      const z = Math.sin(roadAngle) * radius + Math.cos(roadAngle) * 4.4 * side;
      addCypress(x, z);
    }
  }
  for (let cluster = 0; cluster < 90; cluster++) {
    const angle = random() * Math.PI * 2;
    const radius = 175 + Math.pow(random(), 0.7) * 340;
    const cx = Math.cos(angle) * radius;
    const cz = Math.sin(angle) * radius;
    const count = 2 + Math.floor(random() * 8);
    for (let i = 0; i < count; i++) {
      const x = cx + (random() - 0.5) * 22;
      const z = cz + (random() - 0.5) * 22;
      if (roadDistance(x, z) > 7) addCypress(x, z);
    }
  }
  return plan;
}

/** Fields of a few crops, each a rotated patch, with a darker garden ground in the village. */
const fieldColors = [0x4b5a2b, 0x5d6332, 0x6d6738, 0x3d4c2a, 0x564631].map((hex) => new Color(hex));
const garden = new Color(0x3f5130);

function groundColor(x: number, z: number, color: Color): Color {
  const u = x * 0.83 + z * 0.56;
  const v = -x * 0.56 + z * 0.83;
  const patch = hash3(Math.floor(u / 46), Math.floor(v / 68), 3);
  color.copy(fieldColors[Math.floor(patch * fieldColors.length)]);
  color.lerp(garden, 1 - MathUtils.smoothstep(Math.hypot(x, z), 150, 185));
  return color.multiplyScalar(0.9 + hash3(x, 0, z) * 0.2);
}

/** Smooth ground of `size` × `size` meters, receiving shadows. */
export function createGround(size: number, segments: number): Mesh {
  const geometry = new PlaneGeometry(size, size, segments, segments).rotateX(-Math.PI / 2);
  geometry.deleteAttribute('uv');
  const position = geometry.getAttribute('position');
  const colors = new Float32Array(position.count * 3);
  const color = new Color();
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const z = position.getZ(i);
    position.setY(i, groundHeight(x, z));
    groundColor(x, z, color).toArray(colors, i * 3);
  }
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  const ground = new Mesh(geometry, new MeshLambertMaterial({ vertexColors: true }));
  ground.receiveShadow = true;
  return ground;
}

/** A strip of `width` along a path, just above the ground, in stone colors. */
function ribbon(path: Path, width: number): BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const index: number[] = [];
  const color = new Color();
  const base = new Color(0x8f8170);
  const steps = Math.ceil(path.total / 1.5);
  for (let i = 0; i <= steps; i++) {
    path.sample(Math.min((i / steps) * path.total, path.total - 1e-3), _point, _direction);
    for (const side of [-1, 1]) {
      const x = _point.x - _direction.z * (width / 2) * side;
      const z = _point.z + _direction.x * (width / 2) * side;
      positions.push(x, groundHeight(x, z) + 0.06, z);
      color.copy(base).multiplyScalar(0.85 + hash3(Math.round(x), 0, Math.round(z)) * 0.3).toArray(colors, colors.length);
    }
    if (i > 0) {
      const a = i * 2 - 2;
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

/** The spiral street, the road and the paved plaza. */
export function createStreets(): Mesh {
  const plaza = new CircleGeometry(plazaRadius + 1, 48).rotateX(-Math.PI / 2);
  plaza.deleteAttribute('uv');
  const position = plaza.getAttribute('position');
  const colors = new Float32Array(position.count * 3);
  const color = new Color(0x9a8b78);
  for (let i = 0; i < position.count; i++) {
    position.setY(i, groundHeight(position.getX(i), position.getZ(i)) + 0.07);
    color.toArray(colors, i * 3);
  }
  plaza.setAttribute('color', new Float32BufferAttribute(colors, 3));
  plaza.computeVertexNormals();
  const geometry = mergeGeometries([ribbon(new Path(spiralPoints()), streetWidth), ribbon(new Path(roadPoints(0, roadEnd)), roadWidth), plaza]);
  // Drawn over the ground where they meet.
  const material = new MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
  const streets = new Mesh(geometry, material);
  streets.receiveShadow = true;
  return streets;
}

/** Glowing pools on the ground under the lamps (`plan.lamps`), each a quad tilted to the slope. One additive draw call. */
export function createLightPools(lamps: readonly number[], radius: number, material: Material): Mesh {
  const positions: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  for (let i = 0, l = lamps.length; i < l; i += 4) {
    const x = lamps[i];
    const z = lamps[i + 2];
    const corner = positions.length / 3;
    for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      const px = x + (u * 2 - 1) * radius;
      const pz = z - (v * 2 - 1) * radius;
      positions.push(px, groundHeight(px, pz) + 0.12, pz);
      uvs.push(u, v);
    }
    index.push(corner, corner + 1, corner + 2, corner, corner + 2, corner + 3);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  geometry.setIndex(index);
  const pools = new Mesh(geometry, material);
  pools.renderOrder = 1;
  return pools;
}
