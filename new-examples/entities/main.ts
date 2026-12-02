import { BoxGeometry, Color, Matrix4, MeshLambertMaterial } from 'three';
import { InstancedMesh2 } from '@three.ez/instanced-mesh';
import type { TemporaryEntity } from '@three.ez/instanced-mesh';
import { runExample } from '../shared/app.js';
import { formatInteger } from '../shared/format.js';
import { hint } from '../shared/hints.js';
import { PALETTE, STUDIO } from '../shared/look.js';
import { createStage } from '../shared/stage.js';

type Mode = 'entities' | 'callback' | 'matrices';
const modes: Record<string, Mode> = { 'Persistent entities': 'entities', updateInstances: 'callback', setMatrixAt: 'matrices' };
const boxCounts = { '5,000': 5_000, '20,000': 20_000, '50,000': 50_000 };
const spacing = 1.2;
const amplitude = 0.6;
const colors = PALETTE.map((hex) => new Color(hex));

runExample((context) => {
  const { gui, addMetric } = context;
  const { scene, camera, controls } = createStage(context, { atmosphere: STUDIO, fogNear: 120, fogFar: 400, fov: 50, camera: [70, 55, 70] });

  const geometry = new BoxGeometry(0.8, 0.8, 0.8);
  const material = new MeshLambertMaterial();
  const settings = { mode: 'entities' as Mode, boxes: 20_000, animate: true };

  // Per-box data in arrays indexed by ID: grid position, wave phase, spin speed.
  let homes = new Float32Array(0);
  let phases = new Float32Array(0);
  let spins = new Float32Array(0);
  let boxes: InstancedMesh2 | null = null;
  let time = 0;
  let delta = 0;

  /** Grid position and motion of a box; the wave starts from the center. */
  function plan(id: number, count: number): void {
    const side = Math.ceil(Math.sqrt(count));
    const x = ((id % side) - side / 2) * spacing;
    const z = (Math.floor(id / side) - side / 2) * spacing;
    homes[id * 2] = x;
    homes[id * 2 + 1] = z;
    phases[id] = -Math.hypot(x, z) * 0.3;
    spins[id] = (Math.random() - 0.5) * 4;
  }

  /** Colored rings around the center. */
  function ringColor(id: number): Color {
    return colors[Math.floor(-phases[id] / 2.4) % colors.length];
  }

  // #region InstancedMesh2
  /** `createEntityArray` is set at construction: a new mode needs a new mesh. */
  function createBoxes(mode: Mode, count: number): InstancedMesh2 {
    // Persistent entities: one InstancedEntity per box, kept in `mesh.instances`.
    const createEntityArray = mode === 'entities';
    const mesh = new InstancedMesh2(geometry, material, { createEntityArray });
    mesh.addInstances(count, (box) => {
      plan(box.id, count);
      box.position.set(homes[box.id * 2], 0, homes[box.id * 2 + 1]);
      box.color = ringColor(box.id);
    });
    // The boxes move: skip the bounds test of the whole mesh.
    mesh.frustumCulled = false;
    return mesh;
  }

  /** Persistent entities: change their TRS at any time, then `updateMatrix`. */
  function updateEntities(mesh: InstancedMesh2): void {
    for (const box of mesh.instances ?? []) {
      box.position.y = amplitude * Math.sin(time * 2 + phases[box.id]);
      box.rotateY(delta * spins[box.id]);
      box.updateMatrix();
    }
  }

  /** One temporary entity, reused for every box: committed after each call. */
  function moveBox(box: TemporaryEntity, id: number): void {
    box.position.y = amplitude * Math.sin(time * 2 + phases[id]);
    box.rotateY(delta * spins[id]);
  }

  /** No entity at all: compose each matrix and write it. */
  const matrix = new Matrix4();
  function updateMatrices(mesh: InstancedMesh2): void {
    for (let id = 0; id < mesh.instancesCount; id++) {
      const y = amplitude * Math.sin(time * 2 + phases[id]);
      matrix.makeRotationY(time * spins[id]);
      matrix.setPosition(homes[id * 2], y, homes[id * 2 + 1]);
      mesh.setMatrixAt(id, matrix);
    }
  }

  function update(mesh: InstancedMesh2, mode: Mode): void {
    if (mode === 'entities') updateEntities(mesh);
    else if (mode === 'callback') mesh.updateInstances(moveBox);
    else updateMatrices(mesh);
  }
  // #endregion

  function rebuild(): void {
    if (boxes !== null) {
      scene.remove(boxes);
      boxes.dispose();
    }
    homes = new Float32Array(settings.boxes * 2);
    phases = new Float32Array(settings.boxes);
    spins = new Float32Array(settings.boxes);
    boxes = createBoxes(settings.mode, settings.boxes);
    scene.add(boxes);
  }

  rebuild();

  hint(gui.add(settings, 'mode', modes).name('Update with'), 'Persistent entities: one object per box, convenient, more memory. updateInstances: one reused object, no memory per box. setMatrixAt: you compose the matrices.').onChange(rebuild);
  hint(gui.add(settings, 'boxes', boxCounts).name('Boxes'), 'Number of boxes, all updated every frame.').onChange(rebuild);
  hint(gui.add(settings, 'animate').name('Animate'), 'Off: no update, the matrices stay as they are.');

  const updateTimer = context.addTimer('Update (CPU)');
  const showBoxes = addMetric('Boxes');

  return {
    scene,
    camera,
    controls,
    update: (frameDelta) => {
      if (boxes === null || !settings.animate) return;
      delta = frameDelta;
      time += frameDelta;
      updateTimer.begin();
      update(boxes, settings.mode);
      updateTimer.end();
    },
    refresh: () => {
      showBoxes(formatInteger(boxes?.instancesCount ?? 0));
    }
  };
});
