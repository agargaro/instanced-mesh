import { BufferGeometry, CanvasTexture, DoubleSide, Float32BufferAttribute, Group, Mesh, MeshBasicMaterial, RepeatWrapping } from 'three';
import type { Texture } from 'three';
import { Random } from '../shared/random.js';
import { terrainHeight } from './terrain.js';
import type { Tornado } from './tornado.js';

/** Height of the funnel (m), its radius at the ground and at the top, and how the radius widens with height (power). */
export const FUNNEL_HEIGHT = 16;
const BOTTOM_RADIUS = 0.9;
const TOP_RADIUS = 6.5;
const WIDENING = 1.7;
/** Sectors around a cone and rings along it. */
const SECTORS = 40;
const RINGS = 24;
/**
 * Layers of the funnel from the inside out: radius relative to the funnel, dust color, opacity, how fast the dust turns (texture
 * turns per second) and climbs (texture heights per second), and how often the texture repeats around and along the cone. Inner
 * layers are darker, denser and faster, so the funnel shows depth as they slide past each other.
 */
const LAYERS = [
  { radius: 0.65, color: 0x6e5f4c, opacity: 0.8, spin: 0.85, climb: 0.45, repeatAround: 2, repeatAlong: 1.5 },
  { radius: 1, color: 0xa3927a, opacity: 0.55, spin: 0.55, climb: 0.3, repeatAround: 3, repeatAlong: 2 },
  { radius: 1.35, color: 0xd2c6b2, opacity: 0.3, spin: 0.3, climb: 0.18, repeatAround: 2, repeatAlong: 1 }
];
/**
 * How far the top leans back per m/s of the tornado (m), the speed beyond which it leans no farther (m/s), how fast the lean follows
 * its velocity (1/s), and how much the axis sways (m).
 */
const LEAN = 0.4;
const MAX_LEAN_SPEED = 14;
const LEAN_RATE = 2;
const SWAY = 0.7;
/** Shares of the height over which a cone fades in from the ground and out toward the top. */
const FADE_IN = 0.05;
const FADE_OUT = 0.4;
/** Radius of the dust swirling on the ground (m), its rings and sectors, and its height above the ground (m). */
const GROUND_RADIUS = 7;
const GROUND_RINGS = 8;
const GROUND_SECTORS = 48;
const GROUND_LIFT = 0.05;
/**
 * Dust on the ground: color, opacity, turns and inflow per second, and how often the texture repeats around and outward; and the
 * shadow under the tornado: color and opacity.
 */
const DUST = { color: 0xb29c7d, opacity: 0.7, spin: 1.1, inflow: 0.35, repeatAround: 3, repeatOut: 1 };
const SHADE = { color: 0x2e2618, opacity: 0.35 };

/** Horizontal offset of the funnel axis at some height from the base of the tornado. */
export interface AxisOffset {
  x: number;
  z: number;
}

/**
 * The visible funnel of a [Tornado], scaled by its size and turning with its spin: three nested cones whose dust, a streaked alpha texture, turns and climbs at different speeds,
 * dust swirling on the ground at its base and a soft shadow under it. Standard materials, so every renderer draws it the same way;
 * each frame the CPU bends the cones and the ground ring (about 3,000 vertices) to follow the tornado and the ground, and scrolls
 * their texture coordinates (node materials ignore the texture offset). The top leans away from where the tornado goes and the axis
 * sways.
 */
export class TornadoFunnel {
  public readonly group = new Group();
  public readonly triangles: number;

  private readonly _tornado: Tornado;
  private readonly _cones: Mesh[] = [];
  private readonly _ground: Mesh;
  /** Scroll of the texture around and along the ground ring (0) and each cone (1 to 3), in repeats. */
  private readonly _scrollAround = new Float64Array(LAYERS.length + 1);
  private readonly _scrollAlong = new Float64Array(LAYERS.length + 1);
  private readonly _cos = new Float32Array(SECTORS + 1);
  private readonly _sin = new Float32Array(SECTORS + 1);
  private readonly _groundCos = new Float32Array(GROUND_SECTORS + 1);
  private readonly _groundSin = new Float32Array(GROUND_SECTORS + 1);
  private readonly _axisX = new Float32Array(RINGS + 1);
  private readonly _axisZ = new Float32Array(RINGS + 1);
  private readonly _axis: AxisOffset = { x: 0, z: 0 };
  private _leanX = 0;
  private _leanZ = 0;
  private _time = 0;

  public constructor(tornado: Tornado) {
    this._tornado = tornado;
    for (let s = 0; s <= SECTORS; s++) {
      this._cos[s] = Math.cos(s / SECTORS * Math.PI * 2);
      this._sin[s] = Math.sin(s / SECTORS * Math.PI * 2);
    }
    for (let s = 0; s <= GROUND_SECTORS; s++) {
      this._groundCos[s] = Math.cos(s / GROUND_SECTORS * Math.PI * 2);
      this._groundSin[s] = Math.sin(s / GROUND_SECTORS * Math.PI * 2);
    }
    const streaks = createStreakTexture();

    this._ground = new Mesh(createGroundGeometry(), createDustMaterial(DUST.color, DUST.opacity, streaks));
    this._ground.renderOrder = 2;
    const shade = new Mesh(createShadeGeometry(this._ground.geometry), createDustMaterial(SHADE.color, SHADE.opacity, null));
    shade.renderOrder = 1;
    this.group.add(shade, this._ground);

    for (let l = 0; l < LAYERS.length; l++) {
      const layer = LAYERS[l];
      const cone = new Mesh(createConeGeometry(), createDustMaterial(layer.color, layer.opacity, streaks));
      cone.renderOrder = 3 + l;
      this._cones.push(cone);
      this.group.add(cone);
    }
    for (let c = 0; c < this.group.children.length; c++) {
      const mesh = this.group.children[c] as Mesh;
      mesh.frustumCulled = false;
    }
    // The cones, and the ground ring drawn twice (the shadow and the dust).
    this.triangles = LAYERS.length * SECTORS * RINGS * 2 + 2 * GROUND_SECTORS * GROUND_RINGS * 2;
  }

  /** Radius of the funnel at its first size at `u` of its height. */
  public radiusAt(u: number): number {
    return BOTTOM_RADIUS + (TOP_RADIUS - BOTTOM_RADIUS) * Math.pow(u, WIDENING);
  }

  /** Offset of the funnel axis at its first size at `u` of its height from the base of the tornado, written to `target`. */
  public axisAt(u: number, target: AxisOffset): AxisOffset {
    const time = this._time;
    const lean = -LEAN * u * u;
    target.x = this._leanX * lean + SWAY * u * Math.sin(time * 1.3 + u * 3);
    target.z = this._leanZ * lean + SWAY * u * Math.cos(time * 1.1 + u * 2.5);
    return target;
  }

  /** Scrolls the dust for `dt` seconds and moves the funnel and the ground ring with the tornado. */
  public update(dt: number): void {
    this._time += dt;
    const tornado = this._tornado;
    const blend = 1 - Math.exp(-LEAN_RATE * dt);
    const speed = Math.hypot(tornado.vx, tornado.vz);
    const clamp = speed > MAX_LEAN_SPEED ? MAX_LEAN_SPEED / speed : 1;
    this._leanX += (tornado.vx * clamp - this._leanX) * blend;
    this._leanZ += (tornado.vz * clamp - this._leanZ) * blend;
    // Texture coordinates scroll against the dust: it turns counterclockwise, seen from above, as the wind, climbs and flows in.
    const spin = tornado.spin * dt;
    const climb = tornado.climb * dt;
    for (let l = 0; l < LAYERS.length; l++) this.scroll(l + 1, -LAYERS[l].spin * spin, -LAYERS[l].climb * climb);
    this.scroll(0, -DUST.spin * spin, DUST.inflow * climb);

    const base = terrainHeight(tornado.x, tornado.z);
    this.group.position.set(tornado.x, base, tornado.z);
    this.group.scale.setScalar(tornado.size);
    const axis = this._axis;
    for (let r = 0; r <= RINGS; r++) {
      this.axisAt(r / RINGS, axis);
      this._axisX[r] = axis.x;
      this._axisZ[r] = axis.z;
    }
    for (let l = 0; l < this._cones.length; l++) this.bendCone(l);
    this.fitGround(base);
  }

  private scroll(surface: number, around: number, along: number): void {
    this._scrollAround[surface] = (this._scrollAround[surface] + around) % 1;
    this._scrollAlong[surface] = (this._scrollAlong[surface] + along) % 1;
  }

  /** Writes the vertices and texture coordinates of cone `layer` around the bent axis. */
  private bendCone(layer: number): void {
    const style = LAYERS[layer];
    const geometry = this._cones[layer].geometry;
    const positionAttribute = geometry.getAttribute('position');
    const uvAttribute = geometry.getAttribute('uv');
    const positions = positionAttribute.array as Float32Array;
    const uvs = uvAttribute.array as Float32Array;
    const around = this._scrollAround[layer + 1];
    const along = this._scrollAlong[layer + 1];
    let index = 0;
    let uvIndex = 0;
    for (let r = 0; r <= RINGS; r++) {
      const u = r / RINGS;
      const radius = this.radiusAt(u) * style.radius;
      const x = this._axisX[r];
      const y = u * FUNNEL_HEIGHT;
      const z = this._axisZ[r];
      const v = u * style.repeatAlong + along;
      for (let s = 0; s <= SECTORS; s++) {
        positions[index++] = x + radius * this._cos[s];
        positions[index++] = y;
        positions[index++] = z + radius * this._sin[s];
        uvs[uvIndex++] = s / SECTORS * style.repeatAround + around;
        uvs[uvIndex++] = v;
      }
    }
    positionAttribute.needsUpdate = true;
    uvAttribute.needsUpdate = true;
  }

  /** Lays the ground ring on the terrain around the tornado, whose ground is at `base`, and writes its texture coordinates. */
  private fitGround(base: number): void {
    const tornado = this._tornado;
    const size = tornado.size;
    const geometry = this._ground.geometry;
    const positionAttribute = geometry.getAttribute('position');
    const uvAttribute = geometry.getAttribute('uv');
    const positions = positionAttribute.array as Float32Array;
    const uvs = uvAttribute.array as Float32Array;
    const around = this._scrollAround[0];
    const out = this._scrollAlong[0];
    let index = 0;
    let uvIndex = 0;
    for (let r = 0; r <= GROUND_RINGS; r++) {
      const radius = r / GROUND_RINGS * GROUND_RADIUS;
      const v = r / GROUND_RINGS * DUST.repeatOut + out;
      for (let s = 0; s <= GROUND_SECTORS; s++) {
        const x = radius * this._groundCos[s];
        const z = radius * this._groundSin[s];
        positions[index++] = x;
        // The group scales the ring with the tornado: the heights of the ground are divided by its size.
        positions[index++] = (terrainHeight(tornado.x + x * size, tornado.z + z * size) - base + GROUND_LIFT) / size;
        positions[index++] = z;
        uvs[uvIndex++] = s / GROUND_SECTORS * DUST.repeatAround + around;
        uvs[uvIndex++] = v;
      }
    }
    positionAttribute.needsUpdate = true;
    uvAttribute.needsUpdate = true;
  }
}

/** Transparent dust that lets the scene show through it, shaded by vertex colors and, unless `alphaMap` is null, streaked. */
function createDustMaterial(color: number, opacity: number, alphaMap: Texture | null): MeshBasicMaterial {
  return new MeshBasicMaterial({ color, opacity, alphaMap, vertexColors: true, transparent: true, depthWrite: false, side: DoubleSide });
}

/**
 * An open cone of {@link SECTORS} × {@link RINGS} quads, its vertices written each frame. Texture coordinates go around (u) and up
 * (v); vertex colors darken the dust toward the ground, and their alpha fades the cone in at the ground and out toward the top.
 */
function createConeGeometry(): BufferGeometry {
  const positions = new Float32Array((RINGS + 1) * (SECTORS + 1) * 3);
  const uvs: number[] = [];
  const colors: number[] = [];
  for (let r = 0; r <= RINGS; r++) {
    const v = r / RINGS;
    const shade = 0.7 + 0.3 * v;
    const alpha = smoothstep(0, FADE_IN, v) * (1 - smoothstep(1 - FADE_OUT, 1, v));
    for (let s = 0; s <= SECTORS; s++) {
      uvs.push(s / SECTORS, v);
      colors.push(shade, shade, shade, alpha);
    }
  }
  return createGrid(positions, uvs, colors, RINGS, SECTORS);
}

/**
 * A disc of {@link GROUND_RINGS} rings, its vertices written each frame. Texture coordinates go around (u) and out (v), so the streaks
 * of the dust curl into spiral arms; vertex alpha keeps the dust thickest just outside the funnel.
 */
function createGroundGeometry(): BufferGeometry {
  const positions = new Float32Array((GROUND_RINGS + 1) * (GROUND_SECTORS + 1) * 3);
  const uvs: number[] = [];
  const colors: number[] = [];
  for (let r = 0; r <= GROUND_RINGS; r++) {
    const v = r / GROUND_RINGS;
    const alpha = (0.45 + 0.55 * smoothstep(0, 0.3, v)) * (1 - smoothstep(0.35, 1, v));
    for (let s = 0; s <= GROUND_SECTORS; s++) {
      uvs.push(s / GROUND_SECTORS, v);
      colors.push(1, 1, 1, alpha);
    }
  }
  return createGrid(positions, uvs, colors, GROUND_RINGS, GROUND_SECTORS);
}

/** The ground ring of `ground`, its vertices shared, as a soft shadow: dark at the center, clear at the edge. */
function createShadeGeometry(ground: BufferGeometry): BufferGeometry {
  const colors: number[] = [];
  for (let r = 0; r <= GROUND_RINGS; r++) {
    const v = r / GROUND_RINGS;
    const alpha = 1 - smoothstep(0, 1, v);
    for (let s = 0; s <= GROUND_SECTORS; s++) colors.push(1, 1, 1, alpha * alpha);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', ground.getAttribute('position'));
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 4));
  geometry.setIndex(ground.getIndex());
  return geometry;
}

/** A grid of `rows` × `columns` quads with its own vertex rows (the first and last column meet). */
function createGrid(positions: Float32Array, uvs: number[], colors: number[], rows: number, columns: number): BufferGeometry {
  const index: number[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const a = r * (columns + 1) + c;
      const b = a + columns + 1;
      index.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 4));
  geometry.setIndex(index);
  return geometry;
}

/**
 * Dust as an alpha texture that tiles both ways: soft clouds for uneven density, then streaks slanted upward, so on a cone the dust
 * spirals as it turns.
 */
function createStreakTexture(): CanvasTexture {
  const width = 512;
  const height = 256;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('No 2D canvas context.');
  const random = new Random(17);
  context.fillStyle = '#000';
  context.fillRect(0, 0, width, height);

  for (let i = 0; i < 70; i++) {
    const x = random.range(0, width);
    const y = random.range(0, height);
    const radius = random.range(20, 70);
    const gradient = context.createRadialGradient(0, 0, 0, 0, 0, radius);
    gradient.addColorStop(0, `rgba(255, 255, 255, ${random.range(0.1, 0.25).toFixed(3)})`);
    gradient.addColorStop(1, 'rgba(255, 255, 255, 0)');
    context.fillStyle = gradient;
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        context.setTransform(1, 0, 0, 1, x + ox * width, y + oy * height);
        context.fillRect(-radius, -radius, radius * 2, radius * 2);
      }
    }
  }
  context.setTransform(1, 0, 0, 1, 0, 0);

  context.strokeStyle = '#fff';
  context.lineCap = 'round';
  for (let i = 0; i < 420; i++) {
    const x = random.range(0, width);
    const y = random.range(0, height);
    const length = random.range(30, 150);
    const rise = length * random.range(0.12, 0.3);
    context.globalAlpha = random.range(0.06, 0.3);
    context.lineWidth = random.range(1.5, 7);
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        context.beginPath();
        context.moveTo(x + ox * width, y + oy * height);
        context.lineTo(x + ox * width + length, y + oy * height - rise);
        context.stroke();
      }
    }
  }
  const texture = new CanvasTexture(canvas);
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  return texture;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(Math.max((x - edge0) / (edge1 - edge0), 0), 1);
  return t * t * (3 - 2 * t);
}
