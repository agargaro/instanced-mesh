import { Color, MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Scene } from 'three';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';

const side = 256;
const count = side * side;

runExample(({ gui }) => {
  const scene = new Scene();
  const camera = new OrthographicCamera(-side * 0.55, side * 0.55, side * 0.55, -side * 0.55, 0.1, 20);
  camera.position.z = 10;

  const tiles = new InstancedMesh2(new PlaneGeometry(0.9, 0.9), new MeshBasicMaterial(), { capacity: count });
  tiles.addInstances(count, (instance, id) => {
    instance.position.set(id % side - (side - 1) / 2, Math.floor(id / side) - (side - 1) / 2, 0);
    tiles.setColorAt(id, 0x263b49);
  });
  scene.add(tiles);

  const config = { rowsPerFrame: 4, speed: 0.1 };
  const counters = { written: 0 };
  const color = new Color();
  let cursor = 0;
  let time = 0;

  gui.add(config, 'rowsPerFrame', 0, side, 1).name('rows per frame');
  gui.add(config, 'speed', 0, 1, 0.01).name('hue speed');
  gui.add(counters, 'written').name('colors written per frame').disable().listen();

  return {
    scene,
    camera,
    update: (delta) => {
      time += delta * config.speed;
      const rows = config.rowsPerFrame;
      for (let r = 0; r < rows; r++) {
        const row = (cursor + r) % side;
        const offset = row * side;
        for (let column = 0; column < side; column++) {
          const hue = (column / side + time + 0.1 * Math.sin(row * 0.05 + time * 6)) % 1;
          tiles.setColorAt(offset + column, color.setHSL(hue, 0.7, 0.55));
        }
      }
      cursor = (cursor + rows) % side;
      counters.written = rows * side;
    }
  };
});
