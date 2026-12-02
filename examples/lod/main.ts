import { AmbientLight, Color, DirectionalLight, MeshLambertMaterial, OrthographicCamera, PerspectiveCamera, Raycaster, Scene, SphereGeometry, Vector2 } from 'three';
import type { Intersection } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';
import { Random } from '../shared/random.js';

const count = 400000;
const spawnRange = 10000;
const levelColors = [0xffffff, 0x7fd4ff, 0xffd166, 0xff7b7b];
/** Disjoint slider ranges keep the screen-size metrics strictly decreasing, as `updateLOD` requires. */
const metricRanges: Array<[number, number]> = [[0.05, 0.5], [0.01, 0.0499], [0.001, 0.0099]];

function isOrthographic(): boolean {
  return new URLSearchParams(location.search).get('camera') === 'orthographic';
}

runExample(({ canvas, gui }) => {
  const orthographic = isOrthographic();
  const random = new Random(10000);
  const scene = new Scene();
  const camera = orthographic ? new OrthographicCamera(-20, 20, 20, -20, 0.1, 10000) : new PerspectiveCamera(50, 1, 0.1, 10000);
  camera.position.set(0, orthographic ? 100 : 20, orthographic ? 0.01 : 100);

  const white = new Color('white');
  const materials = levelColors.map(() => new MeshLambertMaterial());
  const mesh = new InstancedMesh2(new SphereGeometry(5, 30, 15), materials[0], { capacity: count, useDistanceForLOD: false });
  mesh.addLOD(new SphereGeometry(5, 20, 10), materials[1], 0.1);
  mesh.addLOD(new SphereGeometry(5, 10, 5), materials[2], 0.02);
  mesh.addLOD(new SphereGeometry(5, 5, 3), materials[3], 0.005);
  mesh.addInstances(count, (instance) => {
    instance.position.x = random.range(-spawnRange, spawnRange);
    instance.position.z = random.range(-spawnRange, spawnRange);
    instance.color = white;
  });
  mesh.computeBVH();
  scene.add(mesh, new AmbientLight(), new DirectionalLight().translateZ(3.5));

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.enableRotate = !orthographic;

  const color = new Color();
  const raycaster = new Raycaster();
  const pointer = new Vector2();
  const hits: Intersection[] = [];
  canvas.addEventListener('pointermove', (event) => {
    const rect = canvas.getBoundingClientRect();
    pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    hits.length = 0;
    raycaster.intersectObject(mesh, false, hits);
    const id = hits.length > 0 ? hits[0].instanceId : undefined;
    if (id !== undefined && mesh.getColorAt(id, color).equals(white)) mesh.setColorAt(id, Math.random() * 0xffffff);
  });

  const levels = mesh.LODInfo?.render?.levels ?? [];
  const config = { colorLevels: false, hysteresis: 0, bvh: true, metric1: 0.1, metric2: 0.02, metric3: 0.005 };
  const drawn = { level0: 0, level1: 0, level2: 0, level3: 0 };

  gui.add(config, 'colorLevels').name('color by level').onChange((value: boolean) => {
    for (let i = 0; i < materials.length; i++) materials[i].color.setHex(value ? levelColors[i] : 0xffffff);
  });
  for (let i = 0; i < metricRanges.length; i++) {
    const key = `metric${String(i + 1)}` as 'metric1' | 'metric2' | 'metric3';
    gui.add(config, key, metricRanges[i][0], metricRanges[i][1], 0.0001).name(`level ${String(i + 1)} below (screen)`).onChange((value: number) => {
      mesh.updateLOD(i + 1, value);
    });
  }
  gui.add(config, 'hysteresis', 0, 0.5, 0.01).onChange((value: number) => {
    mesh.updateAllLOD(undefined, value);
  });
  gui.add(config, 'bvh').name('BVH').onChange((value: boolean) => {
    if (value) mesh.computeBVH();
    else mesh.disposeBVH();
  });
  gui.add(drawn, 'level0').name('level 0 drawn').disable().listen();
  gui.add(drawn, 'level1').name('level 1 drawn').disable().listen();
  gui.add(drawn, 'level2').name('level 2 drawn').disable().listen();
  gui.add(drawn, 'level3').name('level 3 drawn').disable().listen();

  return {
    scene,
    camera,
    update: () => controls.update(),
    afterRender: () => {
      drawn.level0 = levels[0].object.count;
      drawn.level1 = levels[1].object.count;
      drawn.level2 = levels[2].object.count;
      drawn.level3 = levels[3].object.count;
    }
  };
});
