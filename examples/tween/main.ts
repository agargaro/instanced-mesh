import { Color, MeshBasicMaterial, PerspectiveCamera, PlaneGeometry, Scene } from 'three';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';

const count = 20;
const startColors = [new Color('red'), new Color('blue')];
const endColors = [new Color('yellow'), new Color('violet')];

runExample(({ gui }) => {
  const scene = new Scene();
  const camera = new PerspectiveCamera(50, 1, 0.1, 10);
  camera.position.z = 2;

  const planes = new InstancedMesh2(new PlaneGeometry(), new MeshBasicMaterial(), { capacity: count, createEntityArray: true, allowsEuler: true });
  planes.addInstances(count, (instance, id) => {
    instance.scale.multiplyScalar(1 - id * 0.05);
  });
  scene.add(planes);

  const config = { duration: 5, paused: false };
  const color = new Color();
  let time = 0;

  gui.add(config, 'duration', 1, 10, 0.5).name('duration (s)');
  gui.add(config, 'paused');

  return {
    scene,
    camera,
    update: (delta) => {
      if (!config.paused) time += delta;
      const phase = (time / config.duration) % 2;
      const progress = phase < 1 ? phase : 2 - phase;
      const k = 0.5 - 0.5 * Math.cos(Math.PI * progress);
      planes.updateInstances((instance, id) => {
        instance.rotation!.z = (Math.PI / 2) * id * k;
        instance.position.z = 0.001 * id + (0.1 * id - 0.001 * id) * k;
        instance.color = color.lerpColors(startColors[id % 2], endColors[id % 2], k);
      });
    }
  };
});
