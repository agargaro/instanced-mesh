import { BoxGeometry, Color, MeshBasicMaterial, OrthographicCamera, Scene } from 'three';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';

const count = 5;
const colors = [0xff735c, 0xffc857, 0x62d6bb, 0x5c9dff, 0xc77dff];

runExample(({ gui }) => {
  const scene = new Scene();
  scene.background = new Color('skyblue');
  const camera = new OrthographicCamera(-count / 2, count / 2, count / 2, -count / 2, 0.1, 20);
  camera.position.z = 10;

  const boxes = new InstancedMesh2(new BoxGeometry(0.8, 0.8, 0.8), new MeshBasicMaterial(), { capacity: count, createEntityArray: true });
  scene.add(boxes);

  function populate(): void {
    boxes.addInstances(count, (instance, id) => {
      instance.position.setX(id - (count - 1) / 2);
      instance.color = colors[id];
    });
  }

  populate();

  const counters = { active: 0, drawn: 0 };
  let elapsed = 0;
  let step = 0;

  gui.add(counters, 'active').name('active instances').disable().listen();
  gui.add(counters, 'drawn').name('instances drawn').disable().listen();
  gui.add({
    restart: () => {
      boxes.clearInstances();
      populate();
      elapsed = 0;
      step = 0;
    }
  }, 'restart');

  return {
    scene,
    camera,
    update: (delta) => {
      elapsed += delta;
      if (step === 0 && elapsed >= 0.5) {
        const second = boxes.instances![1];
        boxes.removeInstances(second.id);
        step = 1;
      } else if (step === 1 && elapsed >= 1) {
        const third = boxes.instances![2];
        boxes.removeInstances(third.id);
        step = 2;
      }
    },
    afterRender: () => {
      counters.active = boxes._activeInstanceCount;
      counters.drawn = boxes.count;
    }
  };
});
