import { BufferAttribute, Color, ConeGeometry, CylinderGeometry, DirectionalLight, FogExp2, HemisphereLight, Mesh, MeshLambertMaterial, PerspectiveCamera, PlaneGeometry, Scene, Vector3 } from 'three';
import type { BufferGeometry, ColorRepresentation } from 'three';
import { MapControls } from 'three/addons/controls/MapControls.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';
import { Random } from '../shared/random.js';

const count = 200000;
const terrainSize = 4000;
const dayColor = new Color(0x9fd3f0);
const nightColor = new Color(0x0b1026);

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
  const crown = paint(new ConeGeometry(2.2, 7, 7).translate(0, 6, 0), 0x2f7a32);
  const geometry = mergeGeometries([trunk, crown]);
  geometry.computeBoundingSphere();
  return geometry;
}

runExample(({ renderer, canvas, gui }) => {
  const random = new Random(9);
  renderer.shadowMap.enabled = true;

  const scene = new Scene();
  scene.background = dayColor.clone();
  scene.fog = new FogExp2(dayColor.getHex(), 0.0025);
  const camera = new PerspectiveCamera(50, 1, 0.1, 1000);
  camera.position.set(0, 40, 80);

  const trees = new InstancedMesh2(createTreeGeometry(), new MeshLambertMaterial({ vertexColors: true }), { capacity: count });
  trees.castShadow = true;
  trees.receiveShadow = true;
  const tint = new Color();
  trees.addInstances(count, (instance) => {
    instance.position.set(random.range(-terrainSize / 2, terrainSize / 2), 0, random.range(-terrainSize / 2, terrainSize / 2));
    instance.rotateY(random.range(0, Math.PI * 2)).rotateZ(random.range(-0.08, 0.08));
    instance.scale.setScalar(random.range(0.7, 1.5));
    instance.color = tint.setHSL(random.range(0.15, 0.35), 0.3, random.range(0.75, 1));
  });
  scene.add(trees);

  const ground = new Mesh(new PlaneGeometry(terrainSize, terrainSize), new MeshLambertMaterial({ color: 0x3f6b2a }));
  ground.rotateX(-Math.PI / 2);
  ground.receiveShadow = true;
  scene.add(ground);

  const sunLight = new DirectionalLight('white', 3);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.bias = -0.0005;
  sunLight.shadow.normalBias = 0.05;
  const shadowCamera = sunLight.shadow.camera;
  shadowCamera.left = -150;
  shadowCamera.right = 150;
  shadowCamera.top = 150;
  shadowCamera.bottom = -150;
  shadowCamera.near = 1;
  shadowCamera.far = 1500;
  shadowCamera.updateProjectionMatrix();
  const hemisphereLight = new HemisphereLight(0xcfe8ff, 0x3a3020, 1);
  scene.add(sunLight, sunLight.target, hemisphereLight);

  const controls = new MapControls(camera, canvas);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI / 2.1;
  controls.minDistance = 10;
  controls.maxDistance = 300;

  const config = { timeOfDay: 0.15, cycle: true, speed: 0.02 };
  const counters = { drawn: 0 };
  const sun = new Vector3();
  const sky = new Color();

  gui.add(config, 'timeOfDay', 0, 1, 0.001).name('time of day').listen();
  gui.add(config, 'cycle').name('day cycle');
  gui.add(config, 'speed', 0, 0.2, 0.005).name('cycle speed');
  gui.add(trees, 'castShadow').name('trees cast shadows');
  gui.add(counters, 'drawn').name('trees drawn').disable().listen();

  return {
    scene,
    camera,
    update: (delta) => {
      controls.update();
      if (config.cycle) config.timeOfDay = (config.timeOfDay + delta * config.speed) % 1;

      const angle = config.timeOfDay * Math.PI * 2;
      sun.set(Math.cos(angle) * 0.6, Math.sin(angle), 0.4).normalize();
      const daylight = Math.min(Math.max(sun.y * 4, 0), 1);
      sunLight.intensity = 3 * daylight;
      hemisphereLight.intensity = 0.15 + 0.85 * daylight;
      sky.lerpColors(nightColor, dayColor, daylight);
      (scene.background as Color).copy(sky);
      (scene.fog as FogExp2).color.copy(sky);

      sunLight.target.position.copy(controls.target);
      sunLight.position.copy(controls.target).addScaledVector(sun, 500);
    },
    afterRender: () => {
      counters.drawn = trees.count;
    }
  };
});
