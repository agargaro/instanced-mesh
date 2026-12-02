import { AmbientLight, Color, DirectionalLight, IcosahedronGeometry, MeshLambertMaterial, PerspectiveCamera, Scene } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';
import { Random } from '../shared/random.js';

const count = 20000;
const spawnRange = 150;
const lodDistance = 80;
const stressCount = 2000;
const memoryKeys = ['geometries', 'textures', 'attributes', 'storageAttributes'];

runExample(({ renderer, canvas, gui }) => {
  const random = new Random(7);
  const scene = new Scene();
  scene.background = new Color(0x101820);
  const camera = new PerspectiveCamera(50, 1, 0.1, 1000);
  camera.position.set(0, 35, 110);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  scene.add(new AmbientLight(0xffffff, 0.6), new DirectionalLight(0xffffff, 2).translateY(1).translateZ(0.5));

  const mesh = new InstancedMesh2(new IcosahedronGeometry(1, 3), new MeshLambertMaterial(), { capacity: count });
  mesh.addLOD(new IcosahedronGeometry(1, 0), new MeshLambertMaterial(), lodDistance);
  mesh.addInstances(count, (instance) => {
    instance.position.set(random.range(-spawnRange, spawnRange), random.range(-10, 10), random.range(-spawnRange, spawnRange));
  });
  recolor();
  scene.add(mesh);

  function recolor(): void {
    const color = new Color();
    for (let id = 0; id < count; id++) mesh.setColorAt(id, color.setHSL(random.next(), 0.7, 0.6));
  }

  let stressMesh: InstancedMesh2 | null = null;

  /** Disposes the mesh created in the previous frame with its geometry and material, then creates the next one. */
  function stressFrame(): void {
    if (stressMesh !== null) disposeStressMesh(stressMesh);
    const next = new InstancedMesh2(new IcosahedronGeometry(1, 1), new MeshLambertMaterial(), { capacity: stressCount });
    next.addInstances(stressCount, (instance) => {
      instance.position.set(random.range(-spawnRange, spawnRange), 20 + random.range(0, 10), random.range(-spawnRange, spawnRange));
      instance.scale.setScalar(0.5);
    });
    next.setColorAt(0, 0xff7b7b);
    scene.add(next);
    stressMesh = next;
  }

  function disposeStressMesh(target: InstancedMesh2): void {
    scene.remove(target);
    target.dispose();
    target.geometry.dispose();
    (target.material as MeshLambertMaterial).dispose();
  }

  const settings = { stress: false };
  const memory: Record<string, number> = {};
  const rendererMemory = renderer.info.memory as unknown as Record<string, number | undefined>;
  const memoryFolder = gui.addFolder('Renderer memory');
  for (const key of memoryKeys) {
    if (rendererMemory[key] === undefined) continue;
    memory[key] = 0;
    memoryFolder.add(memory, key).disable().listen();
  }

  gui.add(mesh, 'visible').name('mesh visible');
  gui.add({
    dispose: () => {
      mesh.dispose();
    }
  }, 'dispose').name('dispose()');
  gui.add({ recolor }, 'recolor').name('recolor instances');
  gui.add(settings, 'stress').name('create and dispose every frame').onChange((value: boolean) => {
    if (value || stressMesh === null) return;
    disposeStressMesh(stressMesh);
    stressMesh = null;
  });

  return {
    scene,
    camera,
    update: () => {
      controls.update();
      if (settings.stress) stressFrame();
    },
    afterRender: () => {
      for (const key in memory) memory[key] = rendererMemory[key] ?? 0;
    }
  };
});
