import { Color, CylinderGeometry, DirectionalLight, HemisphereLight, MeshLambertMaterial, PerspectiveCamera, Scene, Vector3 } from 'three';
import type { Camera } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';

const side = 200;
const spacing = 2;

runExample(({ canvas, gui }) => {
  const scene = new Scene();
  const camera = new PerspectiveCamera(50, 1, 0.1, 1000);
  camera.position.set(0, 40, 90);

  const color = new Color();
  const pillars = new InstancedMesh2(new CylinderGeometry(0.4, 0.4, 2, 8).translate(0, 1, 0), new MeshLambertMaterial(), { capacity: side * side });
  pillars.addInstances(side * side, (instance, id) => {
    const x = (id % side - (side - 1) / 2) * spacing;
    const z = (Math.floor(id / side) - (side - 1) / 2) * spacing;
    instance.position.set(x, 0, z);
    instance.scale.y = 1 + 2 * (0.5 + 0.5 * Math.sin(x * 0.1) * Math.cos(z * 0.1));
    instance.color = color.setHSL(0.55 + 0.1 * Math.sin(Math.hypot(x, z) * 0.05), 0.7, 0.55);
  });
  scene.add(pillars);

  const config = { enabled: true, drawDistance: 80 };
  const position = new Vector3();

  function withinDrawDistance(index: number, current: Camera): boolean {
    const elements = current.matrixWorld.elements;
    pillars.getPositionAt(index, position);
    const dx = position.x - elements[12];
    const dy = position.y - elements[13];
    const dz = position.z - elements[14];
    return dx * dx + dy * dy + dz * dz <= config.drawDistance * config.drawDistance;
  }

  pillars.onFrustumEnter = withinDrawDistance;

  const light = new DirectionalLight('white', 2);
  light.position.set(1, 3, 2);
  scene.add(light, new HemisphereLight('white', 0x223344, 1));

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.autoRotate = true;

  const counters = { drawn: 0 };
  gui.add(config, 'enabled').name('use onFrustumEnter').onChange((value: boolean) => {
    pillars.onFrustumEnter = value ? withinDrawDistance : null;
  });
  gui.add(config, 'drawDistance', 10, 300, 1).name('draw distance');
  gui.add(counters, 'drawn').name('instances drawn').disable().listen();

  return {
    scene,
    camera,
    update: () => controls.update(),
    afterRender: () => {
      counters.drawn = pillars.count;
    }
  };
});
