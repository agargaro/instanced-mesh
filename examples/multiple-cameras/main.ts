import { BoxGeometry, CameraHelper, Color, DirectionalLight, HemisphereLight, MeshLambertMaterial, OrthographicCamera, PerspectiveCamera, Scene } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';
import { Random } from '../shared/random.js';

const count = 20000;
const area = 400;

runExample(({ renderer, backend, canvas, gui }) => {
  const random = new Random(11);
  const scene = new Scene();
  scene.background = new Color(0x101820);
  const camera = new PerspectiveCamera(50, 1, 1, 250);
  camera.position.set(0, 30, 60);

  const mapCamera = new OrthographicCamera(-area * 0.55, area * 0.55, area * 0.55, -area * 0.55, 1, 500);
  mapCamera.position.set(0, 300, 0);
  mapCamera.lookAt(0, 0, 0);

  const color = new Color();
  const boxes = new InstancedMesh2(new BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new MeshLambertMaterial(), { capacity: count });
  boxes.addInstances(count, (instance) => {
    instance.position.set(random.range(-area / 2, area / 2), 0, random.range(-area / 2, area / 2));
    instance.scale.set(random.range(1, 4), random.range(1, 12), random.range(1, 4));
    instance.rotateY(random.range(0, Math.PI));
    instance.color = color.setHSL(random.range(0, 1), 0.6, 0.6);
  });
  scene.add(boxes);

  const helper = new CameraHelper(camera);
  scene.add(helper);

  const light = new DirectionalLight('white', 2);
  light.position.set(1, 3, 2);
  scene.add(light, new HemisphereLight('white', 0x223344, 1));

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.autoRotate = true;

  const counters = { main: 0, map: 0 };
  gui.add(controls, 'autoRotate');
  gui.add(camera, 'far', 50, 500, 1).name('main camera far').onChange(() => {
    camera.updateProjectionMatrix();
  });
  gui.add(counters, 'main').name('drawn in main view').disable().listen();
  gui.add(counters, 'map').name('drawn in map view').disable().listen();

  return {
    scene,
    camera,
    update: () => controls.update(),
    render: () => {
      const width = window.innerWidth;
      const height = window.innerHeight;

      helper.visible = false;
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, width, height);
      renderer.render(scene, camera);
      counters.main = boxes.count;

      const size = Math.floor(Math.min(width, height) * 0.4);
      const x = width - size - 16;
      const y = backend === 'webgl' ? 16 : height - size - 16;
      helper.visible = true;
      helper.update();
      renderer.setScissorTest(true);
      renderer.setScissor(x, y, size, size);
      renderer.setViewport(x, y, size, size);
      renderer.render(scene, mapCamera);
      counters.map = boxes.count;

      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, width, height);
    }
  };
});
