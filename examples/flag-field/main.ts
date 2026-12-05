import { Color, DirectionalLight, FogExp2, HemisphereLight, PerspectiveCamera, Raycaster, Scene, Vector2, Vector3 } from 'three';
import type { BufferGeometry, Ray } from 'three';
import { MapControls } from 'three/addons/controls/MapControls.js';
import { SunLight } from 'three/addons/lights/SunLight.js';
import { SunLightNode } from 'three/addons/lights/SunLightNode.js';
import { runExample } from '../shared/example.js';
import { OUTDOOR, applyToneMapping, createSky } from '../shared/look.js';
import type { Atmosphere } from '../shared/look.js';
import { FlagField } from './field.js';
import { createFlags } from './flags.js';
import { DEBRIS_TRIANGLES, TornadoDebris } from './debris.js';
import { TornadoFunnel } from './funnel.js';
import { CameraShake } from './shake.js';
import { createTerrain, terrainHeight } from './terrain.js';
import type { Tornado } from './tornado.js';

const touch = matchMedia('(pointer: coarse)').matches;
/**
 * Meters from the camera covered by the two shadow cascades of the sun: the near one reaches about 40 m, the far one the rest. Far
 * flags cast the shadows of the coarsest level.
 */
const SHADOW_DISTANCE = 150;
/**
 * The two cascades share one atlas twice as wide: 4096 × 2048 texels on desktop, about 32 MB of depth; touch devices keep 1024 per
 * cascade.
 */
const SHADOW_MAP_SIZE = touch ? 1024 : 2048;
/** Leaves, grass and clods caught by the tornado. */
const DEBRIS = touch ? 200 : 400;
/** Margin of mowed lawn around the flags (m), and the resolution of its texture. */
const LAWN_MARGIN = 70;
const LAWN_RESOLUTION = touch ? 1024 : 2048;
/** Height of the camera target above the ground, the lowest height of the camera, and how fast both follow the ground (1/s). */
const TARGET_HEIGHT = 3;
const CAMERA_CLEARANCE = 1.5;
const GROUND_FOLLOW = 4;
/** Where the camera starts (its height above the ground) and the point on the ground it looks at, where the tornado starts too. */
const FIRST_CAMERA = { x: -190, z: 190, height: 22 };
const FIRST_TARGET = { x: -110, z: 110 };
/** Seconds a tap steers the tornado on touch screens, before it wanders again. */
const TAP_HOLD = 8;
/** Step (m) and reach (m) of the march along the pointer ray that finds the ground. */
const PICK_STEP = 2;
const PICK_RANGE = 800;

/**
 * Golden hour: a low warm sun from the side of the first view, so the flags facing the camera are lit and their shadows stretch
 * across the field; a warm haze at the horizon, which is also the fog, and a sky fill bright enough for the shaded side.
 */
const GOLDEN_HOUR: Atmosphere = {
  ...OUTDOOR,
  horizon: new Color(0xf2dfbb),
  zenith: new Color(0x4f86c6),
  nadir: new Color(0xf2dfbb),
  glow: new Color(0xffb86e),
  sunDirection: new Vector3(-0.35, 0.3, 0.9).normalize(),
  sunColor: new Color(0xffc893),
  sunIntensity: 3.6,
  skyLight: new Color(0xaac4ea),
  groundLight: new Color(0x8c7a52),
  fillIntensity: 1.7
};

function getCount(): number {
  const fallback = touch ? 4000 : 10000;
  const value = Number(new URLSearchParams(location.search).get('count') ?? fallback);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

/**
 * The pointer steers the tornado: a mouse while it hovers the field (the tornado wanders again when it leaves), a tap (not a drag)
 * on touch screens for {@link TAP_HOLD} seconds. Returns a function to call once per frame, which finds the ground under the pointer
 * when it has moved.
 */
function steerWithPointer(tornado: Tornado, camera: PerspectiveCamera, canvas: HTMLCanvasElement): () => void {
  const raycaster = new Raycaster();
  const pointer = new Vector2();
  const down = new Vector2();
  const ground = new Vector3();
  let moved = false;
  let hold = Infinity;
  const aim = (event: PointerEvent, seconds: number): void => {
    const rect = canvas.getBoundingClientRect();
    pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1);
    hold = seconds;
    moved = true;
  };
  canvas.addEventListener('pointermove', (event) => {
    if (event.pointerType === 'mouse') aim(event, Infinity);
  });
  canvas.addEventListener('pointerleave', (event) => {
    if (event.pointerType !== 'mouse') return;
    moved = false;
    tornado.release();
  });
  canvas.addEventListener('pointerdown', (event) => down.set(event.clientX, event.clientY));
  canvas.addEventListener('pointerup', (event) => {
    if (Math.abs(event.clientX - down.x) + Math.abs(event.clientY - down.y) > 4) return;
    if (event.pointerType !== 'mouse') aim(event, TAP_HOLD);
  });
  return () => {
    if (!moved) return;
    moved = false;
    raycaster.setFromCamera(pointer, camera);
    if (pickGround(raycaster.ray, ground)) tornado.steer(ground.x, ground.z, hold);
  };
}

/** Where `ray` first meets the ground, written to `target`: a march over {@link terrainHeight} refined by bisection. */
function pickGround(ray: Ray, target: Vector3): boolean {
  let above = 0;
  for (let t = PICK_STEP; t <= PICK_RANGE; t += PICK_STEP) {
    ray.at(t, target);
    if (target.y > terrainHeight(target.x, target.z)) {
      above = t;
      continue;
    }
    let below = t;
    for (let i = 0; i < 12; i++) {
      const middle = (above + below) / 2;
      ray.at(middle, target);
      if (target.y > terrainHeight(target.x, target.z)) above = middle;
      else below = middle;
    }
    ray.at(below, target);
    return true;
  }
  return false;
}

/** Intensity of the sunlight that passes through the cloth, relative to the sun. */
const TRANSLUCENCY = 0.35;

/**
 * Sunlight passing through the fabric: a light without shadows from the side opposite the sun, almost level, so a flag seen from
 * behind glows in the sun color instead of going dark, while the flat ground barely receives it.
 */
function createBackLight(): DirectionalLight {
  const direction = GOLDEN_HOUR.sunDirection;
  const light = new DirectionalLight(GOLDEN_HOUR.sunColor, GOLDEN_HOUR.sunIntensity * TRANSLUCENCY);
  light.position.set(-direction.x, 0.12, -direction.z);
  return light;
}

/**
 * The sun as a `SunLight`: cascaded shadow maps fitted to the view frustum and snapped to their texels, so the nearest flags always
 * cast sharp shadows and the shadows do not shimmer while the camera moves. Node renderers shade it with `SunLightNode`.
 */
function createSun(): SunLight {
  SunLight.registerNode(SunLightNode);
  const sun = new SunLight(GOLDEN_HOUR.sunColor, GOLDEN_HOUR.sunIntensity);
  sun.position.copy(GOLDEN_HOUR.sunDirection);
  sun.castShadow = true;
  sun.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
  sun.shadow.camera.far = SHADOW_DISTANCE;
  sun.shadow.normalBias = touch ? 0.05 : 0.03;
  return sun;
}

/** `count` flags and their triangles. */
function describeDrawn(count: number, triangles: number): string {
  return `${count.toLocaleString('en-US')} flags · ${formatCount(triangles)} tris`;
}

function countTriangles(geometry: BufferGeometry): number {
  return (geometry.index?.count ?? geometry.getAttribute('position').count) / 3;
}

/** A large count in thousands or millions. */
function formatCount(value: number): string {
  if (value >= 1e6) return `${(value / 1e6).toFixed(2)} M`;
  return value >= 1e3 ? `${(value / 1e3).toFixed(0)} k` : String(value);
}

/**
 * Keeps the camera target at a fixed height above the rolling ground, moving the camera with it so the view keeps its angle, and
 * the camera itself above the ground.
 */
function followGround(camera: PerspectiveCamera, controls: MapControls, delta: number): void {
  const target = controls.target;
  const lift = (terrainHeight(target.x, target.z) + TARGET_HEIGHT - target.y) * Math.min(GROUND_FOLLOW * delta, 1);
  target.y += lift;
  camera.position.y += lift;
  camera.position.y = Math.max(camera.position.y, terrainHeight(camera.position.x, camera.position.z) + CAMERA_CLEARANCE);
}

runExample(({ renderer, canvas, gui }) => {
  applyToneMapping(renderer);
  renderer.shadowMap.enabled = true;

  const scene = new Scene();
  scene.fog = new FogExp2(GOLDEN_HOUR.horizon.getHex(), 0.0018);
  const camera = new PerspectiveCamera(45, 1, 0.5, 1500);
  const sky = createSky(GOLDEN_HOUR, camera);
  scene.add(sky);
  scene.add(createSun(), createBackLight(), new HemisphereLight(GOLDEN_HOUR.skyLight, GOLDEN_HOUR.groundLight, GOLDEN_HOUR.fillIntensity));

  const asset = createFlags();
  const field = new FlagField(asset, getCount(), FIRST_TARGET.x, FIRST_TARGET.z, GOLDEN_HOUR.sunDirection);
  const funnel = new TornadoFunnel(field.tornado);
  const debris = new TornadoDebris(field.tornado, funnel, DEBRIS);
  const terrain = createTerrain(field.size + LAWN_MARGIN * 2, LAWN_RESOLUTION);
  scene.add(field.mesh, funnel.group, debris.mesh, terrain);

  const controls = new MapControls(camera, canvas);
  controls.enableDamping = true;
  controls.minDistance = 3;
  controls.maxDistance = 220;
  controls.maxPolarAngle = Math.PI * 0.47;
  // The first view looks from the edge of the field across thousands of flags, the sun behind the camera.
  controls.target.set(FIRST_TARGET.x, terrainHeight(FIRST_TARGET.x, FIRST_TARGET.z) + TARGET_HEIGHT, FIRST_TARGET.z);
  camera.position.set(FIRST_CAMERA.x, terrainHeight(FIRST_CAMERA.x, FIRST_CAMERA.z) + FIRST_CAMERA.height, FIRST_CAMERA.z);
  const steer = steerWithPointer(field.tornado, camera, canvas);
  const shake = new CameraShake(camera, field.tornado);

  const update = (delta: number): void => {
    shake.settle();
    steer();
    field.update(delta, controls.target.x, controls.target.z);
    controls.update(delta);
    followGround(camera, controls, delta);
    shake.apply(delta);
    funnel.update(delta);
    debris.update(delta);
  };

  // Triangles of each level and of the two shadow levels (the coarser geometries); the ground, the tornado and the sky are drawn whole.
  const triangles = asset.geometries.map(countTriangles);
  const shadowTriangles = [triangles[2], triangles[3]];
  const terrainTriangles = countTriangles(terrain.geometry);
  const tornadoTriangles = funnel.triangles + debris.count * DEBRIS_TRIANGLES;
  const skyTriangles = countTriangles(sky.geometry);
  const data = { lod0: '', lod1: '', lod2: '', lod3: '', shadows: '', terrain: formatCount(terrainTriangles), tornado: `${String(debris.count)} debris · ${formatCount(tornadoTriangles)} tris`, total: '' };
  gui.addFolder('Playback').add(field, 'baked').name('vertex animation textures');
  const drawn = gui.addFolder('Drawn');
  drawn.add(data, 'lod0').name('LOD 0').disable().listen();
  drawn.add(data, 'lod1').name('LOD 1').disable().listen();
  drawn.add(data, 'lod2').name('LOD 2').disable().listen();
  drawn.add(data, 'lod3').name('LOD 3').disable().listen();
  drawn.add(data, 'shadows').name('shadow cascades').disable().listen();
  drawn.add(data, 'terrain').name('terrain triangles').disable();
  drawn.add(data, 'tornado').name('tornado').disable();
  drawn.add(data, 'total').name('all triangles').disable().listen();
  if (touch) gui.close();

  return {
    scene,
    camera,
    update,
    afterRender: () => {
      const { drawn: counts, shadowDrawn } = field.stats;
      data.lod0 = describeDrawn(counts[0], counts[0] * triangles[0]);
      data.lod1 = describeDrawn(counts[1], counts[1] * triangles[1]);
      data.lod2 = describeDrawn(counts[2], counts[2] * triangles[2]);
      data.lod3 = describeDrawn(counts[3], counts[3] * triangles[3]);
      const shadows = shadowDrawn[0] * shadowTriangles[0] + shadowDrawn[1] * shadowTriangles[1];
      data.shadows = describeDrawn(shadowDrawn[0] + shadowDrawn[1], shadows);
      const flags = counts[0] * triangles[0] + counts[1] * triangles[1] + counts[2] * triangles[2] + counts[3] * triangles[3] + shadows;
      data.total = formatCount(flags + terrainTriangles + tornadoTriangles + skyTriangles);
    }
  };
});
