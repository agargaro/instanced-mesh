import {
  BackSide, BufferGeometry, CanvasTexture, Color, DoubleSide, Float32BufferAttribute, Fog, HemisphereLight, Mesh, MeshBasicMaterial,
  SphereGeometry, Vector3
} from 'three';
import type { PerspectiveCamera, Scene } from 'three';
import { SunLight } from 'three/addons/lights/SunLight.js';
import { SunLightNode } from 'three/addons/lights/SunLightNode.js';
import { createRandom } from './random.js';

// WebGPURenderer needs the node implementation of the light; WebGLRenderer supports it natively.
SunLight.registerNode(SunLightNode);

/** Sky, sun and fill light of a scene. `horizon` is also the fog color. */
export interface Atmosphere {
  horizon: Color;
  zenith: Color;
  /** Halo around the sun. */
  glow: Color;
  /** Unit direction toward the sun. */
  sunDirection: Vector3;
  sunColor: Color;
  sunIntensity: number;
  /** Hemisphere fill: color from above, from below, intensity. */
  skyLight: Color;
  groundLight: Color;
  fillIntensity: number;
}

/** Late afternoon: low warm sun, hazy horizon. */
export const AFTERNOON: Atmosphere = {
  horizon: new Color(0xcad8e0),
  zenith: new Color(0x3b72c0),
  glow: new Color(0xffd29a),
  sunDirection: new Vector3(0.78, 0.42, 0.46).normalize(),
  sunColor: new Color(0xffdcb0),
  sunIntensity: 3.2,
  skyLight: new Color(0xbcd6ff),
  groundLight: new Color(0x5e5232),
  fillIntensity: 1.5
};

/** Sunset: sun just above the horizon, warm haze, deep blue zenith. */
export const SUNSET: Atmosphere = {
  horizon: new Color(0xff9a5c),
  zenith: new Color(0x23397a),
  glow: new Color(0xffd08a),
  sunDirection: new Vector3(0.55, 0.1, -0.83).normalize(),
  sunColor: new Color(0xffb070),
  sunIntensity: 3.6,
  skyLight: new Color(0x9aa8e8),
  groundLight: new Color(0x6b4a3a),
  fillIntensity: 2
};

/** Neutral daylight for models: light grey haze, white sun, soft fill. */
export const DAYLIGHT: Atmosphere = {
  horizon: new Color(0xd5d9de),
  zenith: new Color(0xa9b7c6),
  glow: new Color(0xffffff),
  sunDirection: new Vector3(0.45, 0.75, 0.5).normalize(),
  sunColor: new Color(0xfff4e6),
  sunIntensity: 2.8,
  skyLight: new Color(0xe3ebf5),
  groundLight: new Color(0x8c857a),
  fillIntensity: 1.4
};

/** Dark studio for abstract scenes: deep blue, a warm key light and a cool fill. */
export const STUDIO: Atmosphere = {
  horizon: new Color(0x1c2c3d),
  zenith: new Color(0x0a1119),
  glow: new Color(0x3b4a5e),
  sunDirection: new Vector3(-30, 40, 25).normalize(),
  sunColor: new Color(0xffe6cc),
  sunIntensity: 3,
  skyLight: new Color(0x9ec9ff),
  groundLight: new Color(0x2a1f2e),
  fillIntensity: 1.4
};

/** Moonlit night: deep blue sky, the moon as the "sun", a faint cool fill. */
export const NIGHT: Atmosphere = {
  horizon: new Color(0x17223f),
  zenith: new Color(0x02040b),
  glow: new Color(0x3c4c78),
  sunDirection: new Vector3(-0.62, 0.36, -0.7).normalize(),
  sunColor: new Color(0x9fb6ff),
  sunIntensity: 1.2,
  skyLight: new Color(0x3b4f8f),
  groundLight: new Color(0x0c0e16),
  fillIntensity: 1.1
};

/** Accent colors shared by the examples; teal is the link color of the panel. */
export const PALETTE = [0x62d6bb, 0x5aa9e6, 0xb48ee0, 0xef6f5e, 0xf2b35b];

/**
 * Adds fog, sun and hemisphere fill. The fog ends at `fogFar`, where the sky takes over. With a `shadowDistance` the sun casts
 * cascaded shadows (`SunLight`, two cascades fitted to the view) up to that distance from the camera.
 */
export function addAtmosphere(scene: Scene, atmosphere: Atmosphere, fogNear: number, fogFar: number, shadowDistance = 0): SunLight {
  scene.fog = new Fog(atmosphere.horizon, fogNear, fogFar);
  const sun = new SunLight(atmosphere.sunColor, atmosphere.sunIntensity);
  sun.position.copy(atmosphere.sunDirection);
  sun.castShadow = shadowDistance > 0;
  sun.shadow.camera.far = shadowDistance;
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.05;
  const fill = new HemisphereLight(atmosphere.skyLight, atmosphere.groundLight, atmosphere.fillIntensity);
  scene.add(sun, fill);
  return sun;
}

function skyColor(atmosphere: Atmosphere, direction: Vector3, color: Color): Color {
  color.copy(atmosphere.horizon).lerp(atmosphere.zenith, Math.pow(Math.max(direction.y, 0), 0.38));
  return color.lerp(atmosphere.glow, Math.pow(Math.max(0, direction.dot(atmosphere.sunDirection)), 10) * 0.85);
}

/**
 * Unlit gradient dome that follows the camera and stays inside its far plane. One draw call, after the opaque objects: the
 * depth test skips the pixels they cover.
 */
export class Sky extends Mesh<SphereGeometry, MeshBasicMaterial> {
  private readonly _camera: PerspectiveCamera;

  public constructor(atmosphere: Atmosphere, camera: PerspectiveCamera) {
    const geometry = new SphereGeometry(1, 32, 16);
    super(geometry, new MeshBasicMaterial({ vertexColors: true, side: BackSide, fog: false, depthWrite: false }));
    const position = geometry.getAttribute('position');
    const colors = new Float32Array(position.count * 3);
    const direction = new Vector3();
    const color = new Color();
    for (let i = 0; i < position.count; i++) {
      skyColor(atmosphere, direction.fromBufferAttribute(position, i).normalize(), color).toArray(colors, i * 3);
    }
    geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
    this._camera = camera;
    this.frustumCulled = false;
    this.renderOrder = 1e5;
  }

  public override updateMatrixWorld(force?: boolean): void {
    this.position.copy(this._camera.position);
    this.scale.setScalar(this._camera.far * 0.95);
    super.updateMatrixWorld(force);
  }
}

/** Writes a disc of `segments` triangles facing the center of the unit dome, toward `direction`. */
function addDisc(positions: number[], colors: number[], direction: Vector3, radius: number, segments: number, color: Color): void {
  const u = new Vector3(0, 1, 0).cross(direction).normalize();
  const v = direction.clone().cross(u);
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const b = ((i + 1) / segments) * Math.PI * 2;
    positions.push(direction.x, direction.y, direction.z);
    for (const angle of [a, b]) {
      const x = Math.cos(angle) * radius;
      const y = Math.sin(angle) * radius;
      positions.push(direction.x + u.x * x + v.x * y, direction.y + u.y * x + v.y * y, direction.z + u.z * x + v.z * y);
    }
    for (let k = 0; k < 3; k++) colors.push(color.r, color.g, color.b);
  }
}

/**
 * Stars on the upper half of a dome that follows the camera, inside the `Sky`, and the moon toward `atmosphere.sunDirection`.
 * One draw call; the sky skips the pixels they cover.
 */
export class Stars extends Mesh<BufferGeometry, MeshBasicMaterial> {
  private readonly _camera: PerspectiveCamera;

  public constructor(atmosphere: Atmosphere, camera: PerspectiveCamera, count = 1800, moonRadius = 0.022) {
    const random = createRandom(11);
    const positions: number[] = [];
    const colors: number[] = [];
    const direction = new Vector3();
    const color = new Color();
    const warm = new Color(0xffe2b8);
    const cool = new Color(0xb8ccff);
    for (let i = 0; i < count; i++) {
      // Uniform on the hemisphere, thinned near the horizon where the haze hides them.
      const y = 0.06 + 0.94 * Math.pow(random(), 0.8);
      const angle = random() * Math.PI * 2;
      const ring = Math.sqrt(1 - y * y);
      direction.set(Math.cos(angle) * ring, y, Math.sin(angle) * ring);
      const brightness = 0.18 + Math.pow(random(), 3) * 0.7;
      color.setScalar(1).lerp(random() < 0.5 ? warm : cool, random() * 0.6).multiplyScalar(brightness);
      addDisc(positions, colors, direction, 0.0011 + Math.pow(random(), 5) * 0.0016, 4, color);
    }
    addDisc(positions, colors, atmosphere.sunDirection.clone(), moonRadius, 32, color.setRGB(1, 0.96, 0.88));

    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
    super(geometry, new MeshBasicMaterial({ vertexColors: true, side: DoubleSide, fog: false }));
    this._camera = camera;
    this.frustumCulled = false;
  }

  public override updateMatrixWorld(force?: boolean): void {
    this.position.copy(this._camera.position);
    this.scale.setScalar(this._camera.far * 0.9);
    super.updateMatrixWorld(force);
  }
}

/**
 * A white radial gradient with transparent edges, for additive glows and light pools. WebGLRenderer blends in the output color
 * space, where a glow looks fainter than in the linear HDR buffer of WebGPURenderer: `exponent` 1 / 2.2 brightens its alpha to match.
 */
export function createGlowTexture(size = 128, exponent = 1): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('2D canvas unavailable.');
  const gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  const stops = [[0, 1], [0.2, 0.55], [0.5, 0.16], [0.75, 0.04], [1, 0]];
  for (const [offset, alpha] of stops) gradient.addColorStop(offset, `rgba(255, 255, 255, ${Math.pow(alpha, exponent).toFixed(3)})`);
  context.fillStyle = gradient;
  context.fillRect(0, 0, size, size);
  return new CanvasTexture(canvas);
}
