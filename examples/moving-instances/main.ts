import { DirectionalLight, MeshLambertMaterial, OctahedronGeometry, PerspectiveCamera, Scene, SpotLight, Vector3 } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';
import { Random } from '../shared/random.js';

interface Motion {
  direction: Vector3;
}

const count = 50000;
const spawnRadius = 3000;

runExample(({ canvas, gui }) => {
  const random = new Random(8);
  const scene = new Scene();
  const camera = new PerspectiveCamera(70, 1, 0.1, spawnRadius / 2);
  camera.position.z = 10;

  const mesh = new InstancedMesh2(new OctahedronGeometry(1, 2), new MeshLambertMaterial({ flatShading: true }), { capacity: count, createEntityArray: true });
  mesh.frustumCulled = false;
  mesh.addInstances(count, (instance) => {
    const direction = new Vector3(random.next(), random.next(), random.next()).subScalar(0.5).normalize();
    instance.userData = { direction } satisfies Motion;
    instance.position.set(random.next(), random.next(), random.next()).subScalar(0.5).normalize().multiplyScalar(random.range(0.05, 1) * spawnRadius);
    instance.scale.multiplyScalar(random.range(1, 5));
  });
  scene.add(mesh);

  const dirLight = new DirectionalLight('white', 0.1);
  const spotLight = new SpotLight('white', 3000, 0, Math.PI / 6, 0.5, 1.4);
  camera.add(dirLight, spotLight);
  scene.add(camera, dirLight.target, spotLight.target);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.panSpeed = 100;

  const config = { animatedCount: count, speed: 10 };
  const counters = { drawn: 0 };
  const instances = mesh.instances!;

  gui.add(mesh, 'capacity').disable();
  gui.add(counters, 'drawn').name('instances drawn').disable().listen();
  gui.add(config, 'animatedCount', 0, count, 1).name('instances animated');
  gui.add(config, 'speed', 0, 100, 1);
  gui.add(camera, 'far', 100, spawnRadius, 20).name('camera far').onChange(() => {
    camera.updateProjectionMatrix();
  });

  return {
    scene,
    camera,
    update: (delta) => {
      controls.update();
      camera.getWorldDirection(spotLight.target.position).multiplyScalar(100).add(camera.position);
      dirLight.target.position.copy(spotLight.target.position);

      const step = delta * config.speed;
      for (let i = 0, l = config.animatedCount; i < l; i++) {
        const instance = instances[i];
        instance.position.addScaledVector((instance.userData as unknown as Motion).direction, step);
        instance.updateMatrixPosition();
      }
    },
    afterRender: () => {
      counters.drawn = mesh.count;
    }
  };
});
