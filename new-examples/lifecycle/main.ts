import { Color, GridHelper, MeshLambertMaterial, SphereGeometry } from 'three';
import { InstancedMesh2 } from '@three.ez/instanced-mesh';
import type { TemporaryEntity } from '@three.ez/instanced-mesh';
import { runExample } from '../shared/app.js';
import { formatInteger } from '../shared/format.js';
import { hint } from '../shared/hints.js';
import { PALETTE, STUDIO } from '../shared/look.js';
import { createStage } from '../shared/stage.js';

const gravity = 9.8;
const colors = PALETTE.map((hex) => new Color(hex));

/** `array`, or a copy with room for `length` values. */
function grow(array: Float32Array<ArrayBuffer>, length: number): Float32Array<ArrayBuffer> {
  if (array.length >= length) return array;
  const grown = new Float32Array(length);
  grown.set(array);
  return grown;
}

runExample((context) => {
  const { gui, addMetric } = context;
  const { scene, camera, controls } = createStage(context, {
    atmosphere: STUDIO, fogNear: 30, fogFar: 90, fov: 50, camera: [10, 5, 13], target: [0, 3.2, 0], ground: 0x22364a
  });
  scene.add(new GridHelper(40, 40, 0x4d6a80, 0x31485b));
  controls.maxPolarAngle = 1.5;

  // Launch time and velocity of each ball, indexed by ID.
  let births = new Float32Array(0);
  let velocities = new Float32Array(0);
  const alive: number[] = [];
  const landed: number[] = [];
  let time = 0;
  let pending = 0;

  // #region InstancedMesh2
  // No capacity yet: the first addInstances allocates it.
  const geometry = new SphereGeometry(0.2, 16, 8);
  const balls = new InstancedMesh2(geometry, new MeshLambertMaterial());
  // The balls move every frame: skip the bounds test of the whole mesh.
  balls.frustumCulled = false;
  scene.add(balls);

  // Called for each new ball. An ID stays the same until its ball is removed.
  function launch(ball: TemporaryEntity): void {
    births = grow(births, balls.capacity);
    velocities = grow(velocities, balls.capacity * 3);
    const angle = Math.random() * Math.PI * 2;
    const spread = Math.random() * 3;
    births[ball.id] = time;
    velocities[ball.id * 3] = Math.cos(angle) * spread;
    velocities[ball.id * 3 + 1] = 8 + Math.random() * 4;
    velocities[ball.id * 3 + 2] = Math.sin(angle) * spread;
    ball.color = colors[Math.floor(Math.random() * colors.length)];
    alive.push(ball.id);
  }

  function fly(ball: TemporaryEntity, id: number): void {
    const t = time - births[id];
    const x = velocities[id * 3] * t;
    const y = velocities[id * 3 + 1] * t - (gravity / 2) * t * t;
    const z = velocities[id * 3 + 2] * t;
    ball.position.set(x, y, z);
  }

  /** Removes the balls that reached the floor: their IDs are freed for reuse. */
  function removeLanded(): void {
    landed.length = 0;
    for (let i = alive.length - 1; i >= 0; i--) {
      const id = alive[i];
      if (time - births[id] < (2 * velocities[id * 3 + 1]) / gravity) continue;
      landed.push(id);
      alive[i] = alive[alive.length - 1];
      alive.pop();
    }
    if (landed.length > 0) balls.removeInstances(...landed);
  }

  function step(delta: number, rate: number): void {
    time += delta;
    removeLanded();
    pending += rate * delta;
    const count = Math.floor(pending);
    pending -= count;
    // Reuses freed IDs first; grows the capacity only when none is left.
    if (count > 0) balls.addInstances(count, launch);
    // A callback that writes positions only, for every ball.
    balls.updateInstancesPosition(fly);
  }

  const actions = {
    burst: () => balls.addInstances(20_000, launch),
    // Removes every ball and keeps the capacity.
    clear: () => {
      balls.clearInstances();
      alive.length = 0;
    },
    // Drops the freed IDs above the highest live one.
    shrink: () => balls.resizeCapacity(highestId() + 1)
  };
  // #endregion

  function highestId(): number {
    let highest = -1;
    for (const id of alive) highest = Math.max(highest, id);
    return highest;
  }

  const settings = { rate: 2000 };
  hint(gui.add(settings, 'rate', 0, 10_000, 100).name('Balls per second'), 'Balls added each second. Landed balls are removed and their IDs reused, so the capacity stops growing.');
  hint(gui.add(actions, 'burst').name('Add 20,000'), 'Adds 20,000 balls at once: with no free IDs left, the capacity grows.');
  hint(gui.add(actions, 'shrink').name('Shrink capacity'), 'resizeCapacity to the highest live ID + 1. Freed IDs are reused last in, first out, so after a burst new balls keep its high IDs: set the rate to 0, let them land, then shrink.');
  hint(gui.add(actions, 'clear').name('Clear'), 'clearInstances: removes every ball and keeps the capacity.');

  const showActive = addMetric('Balls');
  const showHighest = addMetric('Highest ID');
  const showCapacity = addMetric('Capacity');

  return {
    scene,
    camera,
    controls,
    update: (delta) => {
      step(delta, settings.rate);
    },
    refresh: () => {
      showActive(formatInteger(balls.instancesCount));
      showHighest(formatInteger(highestId()));
      showCapacity(formatInteger(balls.capacity));
    }
  };
});
