import {
  ACESFilmicToneMapping, BackSide, Color, DirectionalLight, Float32BufferAttribute, HemisphereLight, Mesh, MeshBasicMaterial, SphereGeometry, Vector3
} from 'three';
import type { Camera, PerspectiveCamera, Scene, WebGLRenderer } from 'three';
import type { WebGPURenderer } from 'three/webgpu';

/** Sky, sun and fill light of a scene. `horizon` is also the color objects fade to in the fog. */
export interface Atmosphere {
  horizon: Color;
  zenith: Color;
  /** Sky color below the horizon, seen by cameras that look down into empty space. */
  nadir: Color;
  /** Halo around the sun direction. */
  glow: Color;
  /** Direction toward the sun. */
  sunDirection: Vector3;
  sunColor: Color;
  sunIntensity: number;
  /** Hemisphere fill light: color from above, color from below, intensity. */
  skyLight: Color;
  groundLight: Color;
  fillIntensity: number;
}

/** Late-afternoon outdoor light, the same as the `baked-armies` example. */
export const OUTDOOR: Atmosphere = {
  horizon: new Color(0xcbdae6),
  zenith: new Color(0x2f68b8),
  nadir: new Color(0xcbdae6),
  glow: new Color(0xffd9a6),
  sunDirection: new Vector3(-40, 34, 30).normalize(),
  sunColor: new Color(0xffe2bd),
  sunIntensity: 3,
  skyLight: new Color(0xc4dcff),
  groundLight: new Color(0x6b5636),
  fillIntensity: 1.6
};

/** Dark studio for abstract scenes: deep blue matching the panel, a warm key light and a cool fill. */
export const STUDIO: Atmosphere = {
  horizon: new Color(0x1c2c3d),
  zenith: new Color(0x0a1119),
  nadir: new Color(0x0c141d),
  glow: new Color(0x3b4a5e),
  sunDirection: new Vector3(-30, 40, 25).normalize(),
  sunColor: new Color(0xffe6cc),
  sunIntensity: 3,
  skyLight: new Color(0x9ec9ff),
  groundLight: new Color(0x2a1f2e),
  fillIntensity: 1.4
};

/** Accent colors shared by the examples; teal is the link color of the panel. */
export const PALETTE = {
  teal: new Color(0x62d6bb),
  sky: new Color(0x5aa9e6),
  lilac: new Color(0xb48ee0),
  coral: new Color(0xef6f5e),
  amber: new Color(0xf2b35b)
};

/** Filmic tone mapping, the same on every renderer. */
export function applyToneMapping(renderer: WebGLRenderer | WebGPURenderer, exposure = 1): void {
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = exposure;
}

/** Adds the sun (with its target) and the hemisphere fill of `atmosphere` to `scene`; the sun stands `distance` away. */
export function addLights(scene: Scene, atmosphere: Atmosphere, distance = 100): { sun: DirectionalLight; fill: HemisphereLight } {
  const sun = new DirectionalLight(atmosphere.sunColor, atmosphere.sunIntensity);
  sun.position.copy(atmosphere.sunDirection).multiplyScalar(distance);
  const fill = new HemisphereLight(atmosphere.skyLight, atmosphere.groundLight, atmosphere.fillIntensity);
  scene.add(sun, sun.target, fill);
  return { sun, fill };
}

/** Sets `color` to the sky of `atmosphere` in the unit `direction`. */
export function skyColor(atmosphere: Atmosphere, direction: Vector3, color: Color): Color {
  const y = direction.y;
  if (y >= 0) color.copy(atmosphere.horizon).lerp(atmosphere.zenith, Math.pow(y, 0.4));
  else color.copy(atmosphere.horizon).lerp(atmosphere.nadir, Math.pow(-y, 0.55));
  return color.lerp(atmosphere.glow, Math.pow(Math.max(0, direction.dot(atmosphere.sunDirection)), 6) * 0.8);
}

/**
 * Unlit, unfogged gradient dome colored by an atmosphere, drawn first. It stays centered on the camera and sized to its far
 * plane, so it never clips whatever `camera.far` is.
 */
export class Sky extends Mesh<SphereGeometry, MeshBasicMaterial> {
  private readonly _camera: Camera & { far: number };
  private readonly _directions: Float32Array;
  private readonly _colors: Float32BufferAttribute;
  private readonly _direction = new Vector3();
  private readonly _color = new Color();

  public constructor(atmosphere: Atmosphere, camera: Camera & { far: number }) {
    const geometry = new SphereGeometry(1, 48, 24);
    super(geometry, new MeshBasicMaterial({ vertexColors: true, side: BackSide, fog: false, depthWrite: false }));
    const position = geometry.getAttribute('position');
    this._directions = new Float32Array(position.count * 3);
    for (let i = 0; i < position.count; i++) this._direction.fromBufferAttribute(position, i).normalize().toArray(this._directions, i * 3);
    this._colors = new Float32BufferAttribute(new Float32Array(position.count * 3), 3);
    geometry.setAttribute('color', this._colors);
    this._camera = camera;
    this.frustumCulled = false;
    this.renderOrder = -10;
    this.setAtmosphere(atmosphere);
  }

  /** Recolors the dome (about 1,200 vertices): cheap enough for a day cycle. */
  public setAtmosphere(atmosphere: Atmosphere): void {
    const direction = this._direction;
    const color = this._color;
    const colors = this._colors.array as Float32Array;
    for (let i = 0, l = this._colors.count; i < l; i++) {
      skyColor(atmosphere, direction.fromArray(this._directions, i * 3), color).toArray(colors, i * 3);
    }
    this._colors.needsUpdate = true;
  }

  public override updateMatrixWorld(force?: boolean): void {
    this.position.copy(this._camera.position);
    this.scale.setScalar(this._camera.far * 0.9);
    super.updateMatrixWorld(force);
  }
}

/** A sky dome for `camera` colored by `atmosphere`. Costs one draw call. */
export function createSky(atmosphere: Atmosphere, camera: PerspectiveCamera): Sky {
  return new Sky(atmosphere, camera);
}
