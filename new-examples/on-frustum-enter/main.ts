import { Color, Mesh, MeshBasicMaterial, MeshStandardMaterial, OctahedronGeometry, PointLight, SphereGeometry, Vector3 } from 'three';
import { InstancedMesh2 } from '@three.ez/instanced-mesh';
import { runExample } from '../shared/app.js';
import { formatInteger, formatShare } from '../shared/format.js';
import { hint } from '../shared/hints.js';
import { NIGHT, PALETTE, Stars } from '../shared/look.js';
import { createRandom } from '../shared/random.js';
import { createStage } from '../shared/stage.js';

const crystalCounts = { '20,000': 20_000, '50,000': 50_000, '100,000': 100_000 };
const fieldRadius = 90;
const colors = PALETTE.map((hex) => new Color(hex));

runExample((context) => {
  const { gui, addMetric } = context;
  const { scene, camera, controls } = createStage(context, {
    atmosphere: NIGHT, fogNear: 60, fogFar: 200, camera: [0, 20, 38], target: [0, 0, 2], ground: 0x1c2733, sky: true
  });
  scene.add(new Stars(NIGHT, camera));
  controls.maxPolarAngle = 1.4;

  // A lantern wanders over the field: only the crystals around it are drawn.
  const lantern = new Mesh(new SphereGeometry(0.5, 20, 12), new MeshBasicMaterial({ color: new Color(3, 2.4, 1.4) }));
  lantern.add(new PointLight(0xffc477, 60, 40, 1.6));
  scene.add(lantern);

  const settings = { callback: true, radius: 18, crystals: 50_000, move: true };
  let tested = 0;

  const geometry = new OctahedronGeometry(0.5).scale(0.6, 1.6, 0.6).translate(0, 0.7, 0);
  const material = new MeshStandardMaterial({ roughness: 0.25, metalness: 0.1, flatShading: true });

  // #region InstancedMesh2
  const crystals = new InstancedMesh2(geometry, material);
  scene.add(crystals);

  function fill(count: number): void {
    const random = createRandom(8);
    crystals.clearInstances();
    crystals.addInstances(count, (crystal) => {
      const distance = fieldRadius * Math.sqrt(random());
      const angle = random() * Math.PI * 2;
      const x = Math.cos(angle) * distance;
      crystal.position.set(x, 0, Math.sin(angle) * distance);
      crystal.rotateY(random() * Math.PI).rotateZ((random() - 0.5) * 0.5);
      crystal.scale.setScalar(0.5 + random() * random() * 1.5);
      crystal.color = colors[Math.floor(random() * colors.length)];
    });
    crystals.computeBoundingSphere();
    crystals.computeBVH();
  }

  // Called for each crystal in the camera frustum: return false to skip it.
  const position = new Vector3();
  function nearLantern(id: number): boolean {
    tested++;
    crystals.getPositionAt(id, position);
    return position.distanceToSquared(lantern.position) < settings.radius ** 2;
  }

  function setCallback(value: boolean): void {
    crystals.onFrustumEnter = value ? nearLantern : null;
  }
  // #endregion

  fill(settings.crystals);
  setCallback(settings.callback);

  hint(gui.add(settings, 'callback').name('onFrustumEnter'), 'On: a crystal is drawn only within the radius of the lantern. Off: every crystal in view.').onChange(setCallback);
  hint(gui.add(settings, 'radius', 4, 60, 1).name('Radius'), 'Distance from the lantern within which crystals are drawn.');
  hint(gui.add(settings, 'move').name('Move lantern'), 'The lantern wanders over the field.');
  hint(gui.add(settings, 'crystals', crystalCounts).name('Crystals'), 'Total crystals. The callback runs only for those in view.').onChange(fill);

  const showTested = addMetric('Callback calls');
  const showDrawn = addMetric('Crystals drawn');
  let time = 0;

  return {
    scene,
    camera,
    controls,
    update: (delta) => {
      if (settings.move) time += delta;
      lantern.position.set(Math.sin(time * 0.31) * 18, 2.5 + Math.sin(time * 2) * 0.3, Math.sin(time * 0.47) * 12);
      tested = 0;
    },
    refresh: () => {
      showTested(settings.callback ? `${formatInteger(tested)} per frame` : 'none');
      showDrawn(formatShare(crystals.count, crystals.instancesCount));
    }
  };
});
