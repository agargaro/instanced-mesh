import { PerspectiveCamera } from 'three';
import { runExample } from '../shared/example.js';
import { OUTDOOR, applyToneMapping, createSky } from '../shared/look.js';
import { createSoldierCrowd } from './soldiers.js';

function getCount(): number {
  const value = Number(new URLSearchParams(location.search).get('count') ?? 5000);
  return Number.isSafeInteger(value) && value > 0 ? value : 5000;
}

runExample(async ({ renderer, gui }) => {
  applyToneMapping(renderer, 1.3);
  const crowd = await createSoldierCrowd(getCount());
  const camera = new PerspectiveCamera(50, 1, 0.1, 100);
  crowd.scene.add(createSky(OUTDOOR, camera));

  const levels = crowd.soldiers.LODInfo?.render?.levels ?? [];
  const drawn = { level0: 0, level1: 0, level2: 0, level3: 0, level4: 0, updates: 0, lodUpdates: 0 };
  const config = { orbit: true };
  gui.add(crowd.settings, 'animate');
  gui.add(crowd.settings, 'maxFps', 5, 120, 1).name('max updates/s');
  gui.add(crowd.settings, 'minFps', 1, 60, 1).name('min updates/s');
  gui.add(config, 'orbit').name('orbit camera');
  gui.add(drawn, 'updates').name('full poses/frame').disable().listen();
  gui.add(drawn, 'lodUpdates').name('reduced poses/frame').disable().listen();
  for (let i = 0; i < levels.length; i++) gui.add(drawn, `level${String(i)}` as 'level0').name(`level ${String(i)} drawn`).disable().listen();

  let elapsed = 0;
  crowd.orbit(camera, elapsed);
  return {
    scene: crowd.scene,
    camera,
    update: (delta) => {
      elapsed += delta;
      if (config.orbit) crowd.orbit(camera, elapsed);
      crowd.update(delta, elapsed, camera);
    },
    afterRender: () => {
      drawn.updates = crowd.stats.updates;
      drawn.lodUpdates = crowd.stats.lodUpdates;
      for (let i = 0; i < levels.length; i++) drawn[`level${String(i)}` as 'level0'] = levels[i].object.count;
    }
  };
});
