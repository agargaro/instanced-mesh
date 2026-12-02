import { BoxGeometry, MeshBasicMaterial, MeshNormalMaterial, PerspectiveCamera, Scene } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';
import { Random } from '../shared/random.js';

runExample(({ canvas, gui }) => {
  const random = new Random(3);
  const scene = new Scene();
  const camera = new PerspectiveCamera(50, 1, 0.1, 2000);
  camera.position.set(0, 0, 10);

  const firstMaterial = new MeshBasicMaterial({ color: 'red' });
  const normalMaterial = new MeshNormalMaterial();
  const materials = [firstMaterial, normalMaterial, normalMaterial, normalMaterial, normalMaterial, normalMaterial];
  const boxes = new InstancedMesh2(new BoxGeometry(), materials, { capacity: 100000 });
  boxes.addInstances(100000, (instance) => {
    instance.position.set(random.next(), random.next(), random.next()).subScalar(0.5).normalize().multiplyScalar(random.range(20, 1020));
    instance.quaternion.set(random.next(), random.next(), random.next(), random.next()).normalize();
  });
  scene.add(boxes);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;

  const counters = { drawn: 0 };
  gui.add(counters, 'drawn').name('instances drawn').disable().listen();
  const colors = { first: firstMaterial.color.getHex() };
  gui.addColor(colors, 'first').name('+X face color').onChange((value: number) => firstMaterial.color.setHex(value));

  return {
    scene,
    camera,
    update: () => controls.update(),
    afterRender: () => {
      counters.drawn = boxes.count;
    }
  };
});
