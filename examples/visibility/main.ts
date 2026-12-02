import { CircleGeometry, Color, Fog, IcosahedronGeometry, Mesh, MeshLambertMaterial, PerspectiveCamera, Scene } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';
import { PALETTE, STUDIO, addLights, applyToneMapping, createSky } from '../shared/look.js';
import { Random } from '../shared/random.js';

const side = 100;
const count = side * side;
/** Colors from the center of the grid to its corners. */
const gradient = [PALETTE.teal, PALETTE.sky, PALETTE.lilac, PALETTE.coral, PALETTE.amber];

runExample(({ renderer, canvas, gui }) => {
  const random = new Random(10);
  applyToneMapping(renderer);
  const scene = new Scene();
  scene.fog = new Fog(STUDIO.horizon, 90, 220);
  const camera = new PerspectiveCamera(50, 1, 0.1, 500);
  camera.position.set(0, 42, 78);
  scene.add(createSky(STUDIO, camera));

  // Faceted gems (80 triangles each) above a dark floor, which shows through where instances are hidden.
  const color = new Color();
  const maxDistance = Math.SQRT2 * (side - 1) / 2;
  const gems = new InstancedMesh2(new IcosahedronGeometry(0.45, 1), new MeshLambertMaterial({ flatShading: true }), { capacity: count });
  gems.addInstances(count, (instance, id) => {
    const x = id % side - (side - 1) / 2;
    const z = Math.floor(id / side) - (side - 1) / 2;
    instance.position.set(x, 0.45, z);
    const t = Math.sqrt(x * x + z * z) / maxDistance * (gradient.length - 1);
    const index = Math.min(Math.floor(t), gradient.length - 2);
    instance.color = color.lerpColors(gradient[index], gradient[index + 1], t - index);
  });
  scene.add(gems);

  const floor = new Mesh(new CircleGeometry(side, 64), new MeshLambertMaterial({ color: 0x1b2633 }));
  floor.rotateX(-Math.PI / 2);
  scene.add(floor);
  addLights(scene, STUDIO);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;

  const config = { wave: true, threshold: 0.3, frequency: 0.15, speed: 2 };
  const counters = { visible: 0, drawn: 0 };
  let time = 0;

  gui.add(config, 'wave').listen();
  gui.add(config, 'threshold', -1, 1, 0.01).name('hide below');
  gui.add(config, 'frequency', 0.02, 0.5, 0.01);
  gui.add(config, 'speed', 0, 10, 0.1);
  gui.add({
    hideRandom: () => {
      config.wave = false;
      for (let i = 0; i < count / 10; i++) gems.setVisibilityAt(Math.floor(random.next() * count), false);
    }
  }, 'hideRandom').name('hide 10% at random');
  gui.add({
    showAll: () => {
      config.wave = false;
      for (let id = 0; id < count; id++) gems.setVisibilityAt(id, true);
    }
  }, 'showAll').name('show all');
  gui.add(counters, 'visible').name('visible instances').disable().listen();
  gui.add(counters, 'drawn').name('instances drawn').disable().listen();

  return {
    scene,
    camera,
    update: (delta) => {
      controls.update();
      if (!config.wave) return;
      time += delta * config.speed;
      for (let id = 0; id < count; id++) {
        const x = id % side - (side - 1) / 2;
        const z = Math.floor(id / side) - (side - 1) / 2;
        const visible = Math.sin(Math.sqrt(x * x + z * z) * config.frequency * Math.PI * 2 - time) >= config.threshold;
        if (gems.getVisibilityAt(id) !== visible) gems.setVisibilityAt(id, visible);
      }
    },
    afterRender: () => {
      let visible = 0;
      for (let id = 0; id < count; id++) {
        if (gems.getVisibilityAt(id)) visible++;
      }
      counters.visible = visible;
      counters.drawn = gems.count;
    }
  };
});
