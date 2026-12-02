import {
  BufferAttribute, Color, ConeGeometry, CylinderGeometry, DirectionalLight, FogExp2, HemisphereLight, Mesh, MeshLambertMaterial, PerspectiveCamera, PlaneGeometry,
  Raycaster, Scene, Vector2, Vector3
} from 'three';
import type { BufferGeometry, ColorRepresentation, Intersection } from 'three';
import { MapControls } from 'three/addons/controls/MapControls.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';
import { OUTDOOR, applyToneMapping, createSky } from '../shared/look.js';
import type { Atmosphere } from '../shared/look.js';
import { Random } from '../shared/random.js';

const counts = { '100,000': 100000, '500,000': 500000, '1,000,000': 1000000 };
const terrainSize = 20000;
const crownColor = 0x2f7a32;
/** Sky colors at the horizon (also the fog) and at the zenith: at noon, around sunrise and sunset, and at night. */
const dayHorizon = new Color(0xbcd6ea);
const duskHorizon = new Color(0xf2b07a);
const nightHorizon = new Color(0x0b1026);
const dayZenith = new Color(0x1f55a8);
const duskZenith = new Color(0x2c4a8c);
const nightZenith = new Color(0x03050f);
/** Halo around a low sun; it fades into the sky color at night. */
const duskGlow = new Color(0xffb36b);
/** Sunlight color near the horizon; it turns to the outdoor sun color as the sun rises. */
const lowSunColor = new Color(0xff9a52);
/** Seconds of the day cycle at the start: mid-morning, with the sun still low enough for long shadows. */
const startTime = 24;

function getCount(): number {
  const value = Number(new URLSearchParams(location.search).get('count'));
  return value === 100000 || value === 500000 ? value : 1000000;
}

function paint(geometry: BufferGeometry, value: ColorRepresentation): BufferGeometry {
  const color = new Color(value);
  const vertices = geometry.getAttribute('position').count;
  const colors = new Float32Array(vertices * 3);
  for (let i = 0; i < vertices; i++) color.toArray(colors, i * 3);
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  return geometry;
}

function createTreeGeometry(): BufferGeometry {
  const trunk = paint(new CylinderGeometry(0.3, 0.5, 3, 6).translate(0, 1.5, 0), 0x6b4a2b);
  const crown = paint(new ConeGeometry(2.2, 7, 7).translate(0, 6, 0), crownColor);
  const geometry = mergeGeometries([trunk, crown]);
  geometry.computeBoundingSphere();
  return geometry;
}

runExample(({ renderer, canvas, gui }) => {
  const count = getCount();
  const random = new Random(5);
  applyToneMapping(renderer);
  renderer.shadowMap.enabled = true;

  const scene = new Scene();
  const fog = new FogExp2(dayHorizon.getHex(), 0.0004);
  scene.fog = fog;
  const camera = new PerspectiveCamera(50, 1, 0.1, 1000);
  camera.position.set(0, 18, 60);
  // The day cycle recolors this copy of the outdoor atmosphere and the sky dome every frame.
  const atmosphere: Atmosphere = { ...OUTDOOR, horizon: dayHorizon.clone(), zenith: dayZenith.clone(), glow: duskGlow.clone(), sunDirection: new Vector3() };
  atmosphere.nadir = atmosphere.horizon;
  const sky = createSky(atmosphere, camera);
  scene.add(sky);

  const trees = new InstancedMesh2(createTreeGeometry(), new MeshLambertMaterial({ vertexColors: true }), { capacity: count });
  trees.castShadow = true;
  // Far impostor: a four-sided pyramid, cheaper than the tree and with the same silhouette from afar.
  const impostor = new ConeGeometry(2.4, 9.5, 4).translate(0, 4.75, 0);
  trees.addLOD(impostor, new MeshLambertMaterial({ color: crownColor }), 1000);
  trees.addShadowLOD(trees.geometry);
  trees.addShadowLOD(impostor, 200);
  trees.addInstances(count, (instance) => {
    instance.position.set(random.range(-terrainSize / 2, terrainSize / 2), 0, random.range(-terrainSize / 2, terrainSize / 2));
    instance.scale.setScalar(random.range(1, 2));
    instance.rotateY(random.range(0, Math.PI * 2)).rotateZ(random.range(-0.15, 0.15));
  });
  trees.computeBVH();

  const ground = new Mesh(new PlaneGeometry(terrainSize, terrainSize, 10, 10), new MeshLambertMaterial({ color: 0x4f7031 }));
  ground.receiveShadow = true;
  ground.rotateX(-Math.PI / 2);

  const dirLight = new DirectionalLight();
  dirLight.castShadow = true;
  dirLight.shadow.mapSize.set(2048, 2048);
  dirLight.shadow.camera.left = -200;
  dirLight.shadow.camera.right = 200;
  dirLight.shadow.camera.top = 200;
  dirLight.shadow.camera.bottom = -200;
  dirLight.shadow.camera.far = 2000;
  dirLight.shadow.camera.updateProjectionMatrix();
  const fill = new HemisphereLight(OUTDOOR.skyLight, OUTDOOR.groundLight, OUTDOOR.fillIntensity);
  scene.add(trees, ground, fill, dirLight, dirLight.target);

  const controls = new MapControls(camera, canvas);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI / 2.1;
  controls.minDistance = 10;
  controls.maxDistance = 100;
  controls.panSpeed = 10;
  controls.target.set(-25, 10, 10);

  const raycaster = new Raycaster();
  const pointer = new Vector2();
  const down = new Vector2();
  const hits: Intersection[] = [];
  canvas.addEventListener('pointerdown', (event) => down.set(event.clientX, event.clientY));
  canvas.addEventListener('pointerup', (event) => {
    if (Math.abs(event.clientX - down.x) + Math.abs(event.clientY - down.y) > 4) return;
    const rect = canvas.getBoundingClientRect();
    pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    hits.length = 0;
    raycaster.intersectObject(trees, false, hits);
    const id = hits.length > 0 ? hits[0].instanceId : undefined;
    if (id !== undefined) trees.setVisibilityAt(id, false);
  });

  const levels = trees.LODInfo?.render?.levels ?? [];
  const config = { count, cycle: true };
  const stats = { trees: 0, impostors: 0 };
  gui.add(config, 'count', counts).name('instances').onChange((value: number) => {
    const url = new URL(location.href);
    url.searchParams.set('count', String(value));
    location.href = url.href;
  });
  gui.add(stats, 'trees').name('trees drawn').disable().listen();
  gui.add(stats, 'impostors').name('impostors drawn (> 1000)').disable().listen();
  gui.add(camera, 'far', 1000, 4000, 100).name('camera far').onChange(() => {
    camera.updateProjectionMatrix();
  });
  gui.add(config, 'cycle').name('day cycle');

  const sun = new Vector3();
  const sunOffset = new Vector3();
  let time = startTime;

  return {
    scene,
    camera,
    update: (delta) => {
      controls.update();
      if (config.cycle) time += delta;
      sun.setFromSphericalCoords(1, Math.PI / -1.9 + time * 0.02, Math.PI / 1.4);
      const daylight = Math.min(Math.max(sun.y / 0.35, 0), 1);
      dirLight.intensity = sun.y > 0.05 ? OUTDOOR.sunIntensity : Math.max(0, sun.y / 0.05 * OUTDOOR.sunIntensity);
      dirLight.color.lerpColors(lowSunColor, OUTDOOR.sunColor, daylight);
      fill.intensity = 0.25 + (OUTDOOR.fillIntensity - 0.25) * Math.min(Math.max(sun.y / 0.15 + 1, 0), 1);
      const dusk = Math.max(0, Math.min(1, 1 + sun.y / 0.15));
      if (sun.y >= 0) {
        atmosphere.horizon.lerpColors(duskHorizon, dayHorizon, daylight);
        atmosphere.zenith.lerpColors(duskZenith, dayZenith, daylight);
      } else {
        atmosphere.horizon.lerpColors(nightHorizon, duskHorizon, dusk);
        atmosphere.zenith.lerpColors(nightZenith, duskZenith, dusk);
      }
      atmosphere.glow.lerpColors(atmosphere.horizon, duskGlow, dusk * (1 - daylight * 0.7));
      atmosphere.sunDirection.copy(sun);
      sky.setAtmosphere(atmosphere);
      fog.color.copy(atmosphere.horizon);
      sunOffset.copy(sun).multiplyScalar(1000);
      dirLight.position.copy(camera.position).add(sunOffset);
      dirLight.target.position.copy(camera.position).sub(sunOffset);
    },
    afterRender: () => {
      stats.trees = levels[0].object.count;
      stats.impostors = levels[1].object.count;
    }
  };
});
