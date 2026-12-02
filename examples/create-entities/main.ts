import { MeshNormalMaterial, PerspectiveCamera, Scene, SphereGeometry, Vector3 } from 'three';
import { FlyControls } from 'three/addons/controls/FlyControls.js';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';
import { Random } from '../shared/random.js';

interface Motion {
  direction: Vector3;
}

const count = 50000;
const spawnSize = 2000;

runExample(({ canvas, gui }) => {
  const random = new Random(2);
  const scene = new Scene();
  const camera = new PerspectiveCamera(60, 1, 0.1, 1000);

  const spheres = new InstancedMesh2(new SphereGeometry(1, 16, 8), new MeshNormalMaterial(), { capacity: count, createEntityArray: true });
  spheres.frustumCulled = false;
  spheres.addInstances(count, (instance) => {
    instance.position.set(random.next(), random.next(), random.next()).subScalar(0.5).multiplyScalar(spawnSize);
    const direction = new Vector3(random.next(), random.next(), random.next()).subScalar(0.5).normalize();
    instance.userData = { direction } satisfies Motion;
  });
  scene.add(spheres);

  const controls = new FlyControls(camera, canvas);
  controls.dragToLook = true;
  controls.rollSpeed = 0.4;
  controls.movementSpeed = 50;

  const config = { speed: 10, animate: true };
  const counters = { drawn: 0 };

  gui.add(spheres, '_activeInstanceCount').name('instances').disable();
  gui.add(counters, 'drawn').name('instances drawn').disable().listen();
  gui.add(config, 'animate');
  gui.add(config, 'speed', 0, 100, 1);
  gui.add(camera, 'far', 100, 4000, 100).name('camera far').onChange(() => {
    camera.updateProjectionMatrix();
  });

  return {
    scene,
    camera,
    update: (delta) => {
      controls.update(delta);
      if (!config.animate) return;
      const step = delta * config.speed;
      spheres.updateInstancesPosition((instance) => {
        instance.position.addScaledVector((instance.userData as unknown as Motion).direction, step);
      });
    },
    afterRender: () => {
      counters.drawn = spheres.count;
    }
  };
});
