import { DirectionalLight, MeshLambertMaterial, OctahedronGeometry, PerspectiveCamera, Scene, SpotLight } from 'three';
import type { Camera } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';
import { Random } from '../shared/random.js';

const counts = { '100,000': 100000, '500,000': 500000, '1,000,000': 1000000, '2,000,000': 2000000 };
const spawnRadius = 3000;

function getCount(): number {
  const value = Number(new URLSearchParams(location.search).get('count'));
  return value === 100000 || value === 500000 || value === 2000000 ? value : 1000000;
}

runExample(({ canvas, gui }) => {
  const count = getCount();
  const random = new Random(12);
  const scene = new Scene();
  const camera = new PerspectiveCamera(70, 1, 0.1, spawnRadius / 2);
  camera.position.z = 10;

  const mesh = new InstancedMesh2(new OctahedronGeometry(1, 1), new MeshLambertMaterial({ flatShading: true }), { capacity: count });
  mesh.addInstances(count, (instance) => {
    instance.position.set(random.next(), random.next(), random.next()).subScalar(0.5).normalize().multiplyScalar(random.range(0.05, 1) * spawnRadius);
    instance.scale.multiplyScalar(random.range(1, 5));
  });
  mesh.computeBoundingSphere();
  scene.add(mesh);

  const stats = { instances: count, drawn: 0, selections: 0, cullingMs: 0 };
  let selections = 0;
  let cullingTime = 0;
  let frames = 0;
  let sampleStart = performance.now();
  const performFrustumCulling = mesh.performFrustumCulling.bind(mesh);
  mesh.performFrustumCulling = (current: Camera, cameraLOD?: Camera) => {
    const start = performance.now();
    performFrustumCulling(current, cameraLOD);
    cullingTime += performance.now() - start;
    selections++;
  };

  const dirLight = new DirectionalLight('white', 0.1);
  const spotLight = new SpotLight('white', 3000, 0, Math.PI / 6, 0.5, 1.4);
  camera.add(dirLight, spotLight);
  scene.add(camera, dirLight.target, spotLight.target);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.autoRotate = true;
  controls.autoRotateSpeed = 4;

  const config = { count };
  gui.add(config, 'count', counts).name('instances').onChange((value: number) => {
    const url = new URL(location.href);
    url.searchParams.set('count', String(value));
    location.href = url.href;
  });
  gui.add(controls, 'autoRotate').name('rotate camera');
  gui.add(camera, 'far', 100, spawnRadius, 20).name('camera far').onChange(() => {
    camera.updateProjectionMatrix();
  });
  gui.add(stats, 'drawn').name('instances drawn').disable().listen();
  gui.add(stats, 'selections').name('selections per frame').disable().listen();
  gui.add(stats, 'cullingMs').name('culling ms per frame').disable().listen();

  return {
    scene,
    camera,
    update: () => {
      controls.update();
      camera.getWorldDirection(spotLight.target.position).multiplyScalar(100).add(camera.position);
      dirLight.target.position.copy(spotLight.target.position);
    },
    afterRender: () => {
      stats.drawn = mesh.count;
      frames++;
      const now = performance.now();
      if (now - sampleStart < 500) return;
      stats.selections = Number((selections / frames).toFixed(2));
      stats.cullingMs = Number((cullingTime / frames).toFixed(2));
      selections = 0;
      cullingTime = 0;
      frames = 0;
      sampleStart = now;
    }
  };
});
