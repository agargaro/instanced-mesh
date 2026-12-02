import { Mesh, MeshLambertMaterial, PCFShadowMap, PerspectiveCamera, PlaneGeometry, Scene } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { SunLight } from 'three/addons/lights/SunLight.js';
import type { ExampleContext } from './app.js';
import { Sky, addAtmosphere } from './look.js';
import type { Atmosphere } from './look.js';

type Point = readonly [x: number, y: number, z: number];

export interface StageOptions {
  atmosphere: Atmosphere;
  /** Distance from the camera where the fog starts. */
  fogNear: number;
  /** Distance where the fog hides everything: also the far plane of the camera. */
  fogFar: number;
  camera: Point;
  /** Point the camera orbits and looks at. @default the origin */
  target?: Point;
  /** @default 45 */
  fov?: number;
  /** @default 0.1 */
  near?: number;
  /** The sun casts shadows up to this distance from the camera. @default 0, no shadows */
  shadowDistance?: number;
  /** Color of a ground plane at y = 0, which receives shadows. @default none */
  ground?: number;
  /** A gradient sky instead of a plain background of the horizon color. @default false */
  sky?: boolean;
}

/** What every example scene needs: the scene with its atmosphere, a camera and orbit controls. */
export interface Stage {
  scene: Scene;
  camera: PerspectiveCamera;
  controls: OrbitControls;
  sun: SunLight;
}

export function createStage(context: ExampleContext, options: StageOptions): Stage {
  const { renderer } = context;
  const shadowDistance = options.shadowDistance ?? 0;
  if (shadowDistance > 0) {
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFShadowMap;
  }

  const scene = new Scene();
  const camera = new PerspectiveCamera(options.fov ?? 45, 1, options.near ?? 0.1, options.fogFar);
  camera.position.set(...options.camera);
  const sun = addAtmosphere(scene, options.atmosphere, options.fogNear, options.fogFar, shadowDistance);
  if (options.sky === true) scene.add(new Sky(options.atmosphere, camera));
  else scene.background = options.atmosphere.horizon;

  if (options.ground !== undefined) {
    const size = options.fogFar * 4;
    const ground = new Mesh(new PlaneGeometry(size, size).rotateX(-Math.PI / 2), new MeshLambertMaterial({ color: options.ground }));
    ground.receiveShadow = true;
    scene.add(ground);
  }

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  if (options.target !== undefined) controls.target.set(...options.target);
  controls.update();
  return { scene, camera, controls, sun };
}
