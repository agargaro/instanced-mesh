import { BoxGeometry, MeshBasicMaterial, PerspectiveCamera, Scene, Vector3 } from 'three';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';

const side = 21;
const spacing = 1.7;
const colors = [0xff735c, 0xffc857, 0x62d6bb];
const axis = new Vector3(0, 1, 0);

runExample(({ gui }) => {
  const scene = new Scene();
  const camera = new PerspectiveCamera(40, 1, 0.1, 100);

  const mesh = new InstancedMesh2(new BoxGeometry(0.85, 0.85, 0.85), new MeshBasicMaterial(), { capacity: side * side });
  mesh.addInstances(side * side, (instance, id) => {
    instance.position.set((id % side - (side - 1) / 2) * spacing, ((side - 1) / 2 - Math.floor(id / side)) * spacing, 0);
    instance.quaternion.setFromAxisAngle(axis, 0.35);
    mesh.setColorAt(id, colors[id % 3]);
  });
  scene.add(mesh);

  const view = { x: 0, y: 0, distance: 12, sweep: false };
  const counters = { drawn: 0, excluded: 0 };

  gui.add(view, 'x', -50, 50, 0.5).name('camera x').listen();
  gui.add(view, 'y', -50, 50, 0.5).name('camera y').listen();
  gui.add(view, 'distance', 6, 70, 1).name('camera distance').listen();
  gui.add(view, 'sweep').name('sweep camera').listen();
  gui.add(mesh, 'autoFrustumCulling').listen();
  gui.add(counters, 'drawn').name('instances drawn').disable().listen();
  gui.add(counters, 'excluded').name('instances excluded').disable().listen();
  gui.add({
    reset: () => {
      view.x = 0;
      view.y = 0;
      view.distance = 12;
      view.sweep = false;
      mesh.autoFrustumCulling = true;
    }
  }, 'reset').name('reset view');

  return {
    scene,
    camera,
    update: (delta) => {
      if (view.sweep) view.x = ((view.x + 50 + delta * 10) % 100) - 50;
      camera.position.set(view.x, view.y, view.distance);
    },
    afterRender: () => {
      counters.drawn = mesh.count;
      counters.excluded = mesh._activeInstanceCount - mesh.count;
    }
  };
});
