import { Color, Fog, MeshLambertMaterial, OctahedronGeometry, PerspectiveCamera, Scene } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';
import { PALETTE, STUDIO, addLights, applyToneMapping, createSky } from '../shared/look.js';
import { Random } from '../shared/random.js';

const innerRadius = 50;
const outerRadius = 2000;
/** Colors from the core to the rim of the cloud. */
const gradient = [PALETTE.amber, PALETTE.coral, PALETTE.lilac, PALETTE.sky, PALETTE.teal];

runExample(({ renderer, canvas, gui }) => {
  const random = new Random(7);
  applyToneMapping(renderer, 1.1);
  const scene = new Scene();
  scene.fog = new Fog(STUDIO.horizon, 200, 4000);
  const camera = new PerspectiveCamera(50, 1, 0.1, 5000);
  camera.position.set(0, 0, 200);
  scene.add(createSky(STUDIO, camera));
  addLights(scene, STUDIO);

  // Shards: octahedra stretched by nonuniform scales (8 triangles, fewer than a box).
  const shards = new InstancedMesh2(new OctahedronGeometry(1, 0), new MeshLambertMaterial({ flatShading: true }), { maxCapacity: 2000000 });
  shards.frustumCulled = false;
  scene.add(shards);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;

  const config = { running: true, perFrame: 625, max: 1000000 };
  const counters = { active: 0, drawn: 0 };

  gui.add(config, 'running');
  gui.add(config, 'perFrame', 1, 20000, 1).name('added per frame');
  gui.add(config, 'max', { '100,000': 100000, '1,000,000': 1000000, '2,000,000': 2000000 }).name('max instances');
  gui.add(shards, 'capacity').disable().listen();
  gui.add(counters, 'active').name('active instances').disable().listen();
  gui.add(counters, 'drawn').name('instances drawn').disable().listen();
  gui.add({
    clear: () => {
      shards.clearInstances();
    }
  }, 'clear').name('clearInstances()');
  gui.add({
    fit: () => {
      shards.resizeCapacity(Math.max(shards._instanceIdEnd, 1));
    }
  }, 'fit').name('resizeCapacity(occupied)');

  const color = new Color();
  return {
    scene,
    camera,
    update: () => {
      controls.update();
      const missing = config.max - shards._activeInstanceCount;
      if (!config.running || missing <= 0) return;
      shards.addInstances(Math.min(config.perFrame, missing), (instance) => {
        const radius = random.range(innerRadius, outerRadius);
        instance.position.set(random.next(), random.next(), random.next()).subScalar(0.5).normalize().multiplyScalar(radius);
        instance.scale.set(random.range(1, 5), random.range(1, 5), random.range(1, 5));
        instance.quaternion.set(random.next() - 0.5, random.next() - 0.5, random.next() - 0.5, random.next() - 0.5).normalize();
        // Warm colors are more likely near the core and cold ones near the rim, with every color everywhere.
        const t = (radius - innerRadius) / (outerRadius - innerRadius) * (gradient.length - 1) + random.range(-1.5, 1.5);
        instance.color = color.copy(gradient[Math.min(Math.max(Math.round(t), 0), gradient.length - 1)]);
      });
    },
    afterRender: () => {
      counters.active = shards._activeInstanceCount;
      counters.drawn = shards.count;
    }
  };
});
