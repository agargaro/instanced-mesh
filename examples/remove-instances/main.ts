import { BoxGeometry, Color, MeshBasicMaterial, OrthographicCamera, Scene } from 'three';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';
import { Random } from '../shared/random.js';

const count = 100;
const columns = 10;

runExample(({ gui }) => {
  const random = new Random(6);
  const scene = new Scene();
  scene.background = new Color('skyblue');
  const camera = new OrthographicCamera(-7, 7, 7, -7, 0.1, 20);
  camera.position.z = 10;

  const boxes = new InstancedMesh2(new BoxGeometry(0.8, 0.8, 0.8), new MeshBasicMaterial(), { capacity: count });
  scene.add(boxes);

  function add(amount: number, color: number): void {
    boxes.addInstances(amount, (instance, id) => {
      instance.position.set(id % columns - (columns - 1) / 2, (columns - 1) / 2 - Math.floor(id / columns), 0);
      boxes.setColorAt(id, color);
    });
    boxes.computeBoundingSphere();
  }

  function removeRange(start: number, end: number): void {
    for (let id = start; id <= end; id++) boxes.removeInstances(id);
  }

  const timeline = [
    () => {
      removeRange(1, 10);
    },
    () => {
      add(5, 0xff8c42);
    },
    () => {
      removeRange(20, 29);
    },
    () => {
      add(5, 0xff8c42);
    }
  ];

  const counters = { active: 0, drawn: 0 };
  let elapsed = 0;
  let step = 0;

  function restart(): void {
    boxes.clearInstances();
    add(count, 0xffffff);
    elapsed = 0;
    step = 0;
  }

  restart();

  gui.add(counters, 'active').name('active instances').disable().listen();
  gui.add(counters, 'drawn').name('instances drawn').disable().listen();
  gui.add(boxes, 'capacity').disable().listen();
  gui.add({ restart }, 'restart');
  gui.add({
    removeRandom: () => {
      for (let i = 0; i < 10; i++) boxes.removeInstances(Math.floor(random.next() * boxes._instanceIdEnd));
    }
  }, 'removeRandom').name('remove 10 random IDs');
  gui.add({
    addFive: () => {
      add(5, 0xff8c42);
    }
  }, 'addFive').name('add 5 instances');

  return {
    scene,
    camera,
    update: (delta) => {
      elapsed += delta;
      if (step < timeline.length && elapsed >= step + 1) {
        timeline[step]();
        step++;
      }
    },
    afterRender: () => {
      counters.active = boxes._activeInstanceCount;
      counters.drawn = boxes.count;
    }
  };
});
