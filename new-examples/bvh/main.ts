import { Color, Matrix4, MeshLambertMaterial, OctahedronGeometry } from 'three';
import { InstancedMesh2 } from '@three.ez/instanced-mesh';
import { runExample } from '../shared/app.js';
import { BVHBoxes } from '../shared/bvh-boxes.js';
import { formatShare } from '../shared/format.js';
import { hint } from '../shared/hints.js';
import { PALETTE, STUDIO } from '../shared/look.js';
import { createRandom } from '../shared/random.js';
import { createStage } from '../shared/stage.js';

const counts = { '50,000': 50_000, '100,000': 100_000, '200,000': 200_000 };
/** The camera sees up to this distance: most of the ring is out of view, where a BVH skips whole branches. */
const viewDistance = 100;
const margins = { '0 m': 0, '1 m': 1, '3 m': 3 };
/** Fraction of the rocks in orbit; the others stay where they are. */
const movingShares = { None: 0, '1%': 0.01, '10%': 0.1, All: 1 };
const colors = PALETTE.map((hex) => new Color(hex));
const maxLevel = 12;

runExample((context) => {
  const { gui, addMetric } = context;
  const { scene, camera, controls } = createStage(context, {
    atmosphere: STUDIO, fogNear: viewDistance * 0.4, fogFar: viewDistance, fov: 55, camera: [140, 24, 40], target: [112, 0, -8]
  });

  // Orbit of each rock, indexed by ID: radius, height, angle, angular speed. The first IDs move.
  let radii = new Float32Array(0);
  let heights = new Float32Array(0);
  let angles = new Float32Array(0);
  let speeds = new Float32Array(0);
  const settings = { bvh: true, margin: 1, moving: 0.01, showBVH: true, level: 9, rocks: 100_000 };

  // #region InstancedMesh2
  const material = new MeshLambertMaterial({ flatShading: true });
  const rocks = new InstancedMesh2(new OctahedronGeometry(0.45), material);
  scene.add(rocks);

  function fill(count: number): void {
    const random = createRandom(6);
    radii = new Float32Array(count);
    heights = new Float32Array(count);
    angles = new Float32Array(count);
    speeds = new Float32Array(count);
    rocks.clearInstances();
    rocks.addInstances(count, (rock) => {
      const id = rock.id;
      radii[id] = 50 + random() * 150;
      heights[id] = (random() - 0.5) * 4;
      angles[id] = random() * Math.PI * 2;
      speeds[id] = 30 / Math.pow(radii[id], 1.5);
      const x = Math.cos(angles[id]) * radii[id];
      rock.position.set(x, heights[id], Math.sin(angles[id]) * radii[id]);
      rock.rotateX(random() * Math.PI).rotateY(random() * Math.PI);
      rock.scale.setScalar(0.5 + random());
      rock.color = colors[Math.floor(random() * colors.length)];
    });
    // The ring turns inside the same bounds.
    rocks.computeBoundingSphere();
    setBVH();
  }

  /** The margin is fixed when the BVH is built: a new margin needs a new BVH. */
  function setBVH(): void {
    rocks.disposeBVH();
    if (settings.bvh) rocks.computeBVH({ margin: settings.margin });
  }

  /** Each setMatrixAt also moves the leaf of its rock in the BVH. */
  const matrix = new Matrix4();
  function orbit(delta: number): void {
    const moving = Math.round(rocks.instancesCount * settings.moving);
    for (let id = 0; id < moving; id++) {
      angles[id] += speeds[id] * delta;
      const x = Math.cos(angles[id]) * radii[id];
      const z = Math.sin(angles[id]) * radii[id];
      rocks.getMatrixAt(id, matrix);
      matrix.setPosition(x, heights[id], z);
      rocks.setMatrixAt(id, matrix);
    }
  }
  // #endregion

  fill(settings.rocks);

  // The mesh is not transformed: its local space is the scene's.
  const boxes = new BVHBoxes(maxLevel);
  scene.add(boxes);

  hint(gui.add(settings, 'bvh').name('BVH'), 'Culling visits only the branches in view; every move also updates the leaf of the rock. Off: culling tests every rock.').onChange(setBVH);
  hint(gui.add(settings, 'margin', margins).name('Margin'), 'Leaves larger than their rock: small moves stay inside and skip relocation, at the cost of looser boxes.').onChange(setBVH);
  hint(gui.add(settings, 'moving', movingShares).name('Moving'), 'Share of rocks in orbit. A BVH pays off when few things move: each move costs a leaf update, and a relocation when the rock leaves its box.');
  hint(gui.add(settings, 'showBVH').name('Show BVH'), 'Draws the boxes of one level of the tree; the boxes follow the rocks that move.');
  hint(gui.add(settings, 'level', 0, maxLevel, 1).name('BVH level'), 'Level 0 is the root box around the whole ring; each level splits every box in two.');
  hint(gui.add(settings, 'rocks', counts).name('Rocks'), 'More rocks make linear culling slower; with the BVH it barely changes.').onChange(fill);

  const updateTimer = context.addTimer('Update (CPU)');
  const renderTimer = context.addTimer('Render (CPU)');
  const showDrawn = addMetric('Rocks drawn');

  return {
    scene,
    camera,
    controls,
    update: (delta) => {
      updateTimer.begin();
      orbit(delta);
      updateTimer.end();
      boxes.visible = settings.showBVH && rocks.bvh !== null;
      boxes.level = settings.level;
      if (boxes.visible) boxes.update(rocks);
    },
    render: () => {
      renderTimer.begin();
      context.renderer.render(scene, camera);
      renderTimer.end();
    },
    refresh: () => {
      showDrawn(formatShare(rocks.count, rocks.instancesCount));
    }
  };
});
