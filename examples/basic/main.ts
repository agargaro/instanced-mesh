import { BoxGeometry, MeshNormalMaterial, PerspectiveCamera, Scene } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';
import { Random } from '../shared/random.js';

runExample(({ canvas, gui }) => {
  const random = new Random(1);
  const scene = new Scene();
  const camera = new PerspectiveCamera(50, 1, 0.1, 100);
  camera.position.set(0, 0, 14);

  const boxes = new InstancedMesh2(new BoxGeometry(), new MeshNormalMaterial());
  boxes.addInstances(100, (instance) => {
    instance.position.randomDirection().multiplyScalar(random.range(0, 5));
    instance.quaternion.random();
  });
  scene.add(boxes);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.autoRotate = true;

  gui.add(boxes, 'capacity').disable();
  gui.add(boxes, 'count').name('instances drawn').disable().listen();
  gui.add(controls, 'autoRotate');

  return { scene, camera, update: () => controls.update() };
});
