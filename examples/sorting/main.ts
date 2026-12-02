import { Color, Fog, MeshPhongMaterial, PerspectiveCamera, Scene, SphereGeometry } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';
import { PALETTE, STUDIO, addLights, applyToneMapping, createSky } from '../shared/look.js';
import { Random } from '../shared/random.js';

const count = 20000;
const colors = [PALETTE.teal, PALETTE.sky, PALETTE.lilac, PALETTE.coral, PALETTE.amber];

runExample(({ renderer, canvas, gui }) => {
  const random = new Random(1);
  applyToneMapping(renderer);
  const scene = new Scene();
  scene.fog = new Fog(STUDIO.horizon, 10, 110);
  const camera = new PerspectiveCamera(50, 1, 0.1, 2000);
  camera.position.set(0, 0, 10);
  scene.add(createSky(STUDIO, camera));
  addLights(scene, STUDIO);

  // Glass beads: distinct colors make the blending errors of unsorted draws easy to see.
  const material = new MeshPhongMaterial({ transparent: true, opacity: 0.5, depthWrite: false, shininess: 90, specular: 0x666666 });
  const spheres = new InstancedMesh2(new SphereGeometry(1, 16, 8), material, { capacity: count });
  const color = new Color();
  spheres.addInstances(count, (instance) => {
    instance.position.set(random.range(-50, 50), random.range(-50, 50), random.range(-50, 50));
    instance.scale.setScalar(random.range(0.6, 1.6));
    instance.color = color.copy(colors[Math.floor(random.next() * colors.length)]);
  });
  spheres.sortObjects = true;
  scene.add(spheres);

  const controls = new OrbitControls(camera, canvas);
  controls.autoRotate = true;

  gui.add(spheres, 'capacity').name('instances capacity').disable();
  gui.add(spheres, 'count').name('instances rendered').disable().listen();
  gui.add(spheres, 'perObjectFrustumCulled');
  gui.add(spheres, 'sortObjects');
  gui.add(material, 'opacity', 0, 1).onChange((value: number) => {
    material.transparent = value < 1;
    material.depthWrite = value === 1;
    material.needsUpdate = true;
  });
  gui.add(controls, 'autoRotate');

  return { scene, camera, update: () => controls.update() };
});
