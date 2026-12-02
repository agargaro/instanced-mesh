import { AmbientLight, BoxGeometry, DirectionalLight, Mesh, MeshLambertMaterial, MeshStandardMaterial, PerspectiveCamera, Scene } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';
import { Random } from '../shared/random.js';

const maxInstances = 11;

runExample(({ canvas, gui }) => {
  const random = new Random(5);
  const scene = new Scene();
  const camera = new PerspectiveCamera(50, 1, 0.1, 100);
  camera.position.set(-3, 0, 12);

  const geometry = new BoxGeometry(0.8, 0.8, 0.8);
  const material = new MeshLambertMaterial({ emissive: 0x009900 });
  const material2 = new MeshLambertMaterial({ emissive: 0x000099 });
  const overrideMaterial = new MeshStandardMaterial({ color: 0xffcc88, roughness: 0.4 });

  const rows = [
    { mesh: new InstancedMesh2(geometry, material, { capacity: 1 }), y: 1.5, initial: 1 },
    { mesh: new InstancedMesh2(geometry, material2), y: 0, initial: 3 },
    { mesh: new InstancedMesh2(geometry, material2), y: -1.5, initial: 5 }
  ];

  function addInstances(row: typeof rows[number], count: number, colored: boolean): void {
    row.mesh.addInstances(count, (instance, id) => {
      instance.position.set(id - 5, row.y, 0);
      if (colored) row.mesh.setColorAt(id, random.next() * 0xffffff);
    });
    row.mesh.computeBoundingSphere();
  }

  for (let i = 0, l = rows.length; i < l; i++) {
    addInstances(rows[i], rows[i].initial, false);
    scene.add(rows[i].mesh);
  }

  scene.add(
    new Mesh(geometry, material).translateX(-7).translateY(1.5),
    new Mesh(geometry, material2).translateX(-7),
    new Mesh(geometry, material2).translateX(-7).translateY(-1.5)
  );

  const light = new DirectionalLight('white', 2);
  light.position.set(1, 2, 3);
  scene.add(new AmbientLight('white', 0.6), light);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.target.set(-3, 0, 0);

  const config = { override: false, autoToggle: true, grow: true, interval: 1 };
  gui.add(config, 'override').name('override material').listen().onChange((value: boolean) => {
    scene.overrideMaterial = value ? overrideMaterial : null;
  });
  gui.add(config, 'autoToggle').name('toggle every interval');
  gui.add(config, 'grow').name('grow every interval');
  gui.add(config, 'interval', 0.2, 3, 0.1).name('interval (s)');
  gui.add(rows[2].mesh, 'capacity').name('bottom row capacity').disable().listen();

  let timer = 0;

  function tick(): void {
    if (config.autoToggle) {
      config.override = !config.override;
      scene.overrideMaterial = config.override ? overrideMaterial : null;
    }
    if (!config.grow) return;
    for (let i = 0, l = rows.length; i < l; i++) {
      const row = rows[i];
      if (row.mesh._activeInstanceCount >= maxInstances) {
        row.mesh.clearInstances();
        addInstances(row, row.initial, true);
      } else {
        addInstances(row, 1, true);
      }
    }
  }

  return {
    scene,
    camera,
    update: (delta) => {
      controls.update();
      timer += delta;
      if (timer < config.interval) return;
      timer = 0;
      tick();
    }
  };
});
