import { ACESFilmicToneMapping, PerspectiveCamera } from 'three';
import { MapControls } from 'three/addons/controls/MapControls.js';
import { runExample } from '../shared/example.js';
import { createBattle, LEVEL_COUNT } from './battle.js';
import type { Battle } from './battle.js';
import { CinematicCamera } from '../shared/cinematic-camera.js';

const touch = matchMedia('(pointer: coarse)').matches;
const params = new URLSearchParams(location.search);
/** `?debug=true` shows the description, the controls, the statistics and the frame times; otherwise only the renderer picker. */
const debug = params.get('debug') === 'true';
document.body.classList.toggle('debug', debug);

function getCount(): number {
  const fallback = touch ? 4000 : 10000;
  const value = Number(params.get('count') ?? fallback);
  return Number.isSafeInteger(value) && value > 1 ? value : fallback;
}

function formatTriangles(triangles: number): string {
  return triangles >= 1e6 ? `${(triangles / 1e6).toFixed(2)} M tris` : `${(triangles / 1e3).toFixed(0)} k tris`;
}

function createUpdate(battle: Battle, director: CinematicCamera, controls: MapControls): (delta: number) => void {
  return (delta) => {
    battle.update(delta);
    director.update(delta, battle.focus);
    controls.update(delta);
  };
}

runExample(async ({ renderer, backend, canvas, gui }) => {
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, touch ? 1.5 : 2));
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  const battle = await createBattle(renderer, getCount(), backend);

  const camera = new PerspectiveCamera(35, 1, 1, battle.radius * 1.8);
  if (window.innerHeight > window.innerWidth) camera.position.set(-40, 15, 8);
  else camera.position.set(-30, 10, 36);
  const controls = new MapControls(camera, canvas);
  controls.target.set(0, 2, 0);
  controls.enableDamping = true;
  controls.minDistance = 8;
  controls.maxDistance = battle.halfWidth * 3;
  controls.maxPolarAngle = Math.PI * 0.42;
  const director = new CinematicCamera(camera, controls);
  if (!debug) return { scene: battle.scene, camera, update: createUpdate(battle, director, controls) };
  if (touch) gui.close();

  const levels = { instances: new Array<number>(LEVEL_COUNT).fill(0), triangles: new Array<number>(LEVEL_COUNT).fill(0) };
  const data = { monsters: battle.count.toLocaleString('en-US'), imps: 0, puglins: 0, fighting: 0, moving: 0, thinking: 0, changes: 0, update: '' };
  const drawn: Record<string, string> = { total: '' };
  const actions = { charge: battle.charge, restart: battle.restart, cheer: battle.cheer };

  const behavior = gui.addFolder('Battle');
  behavior.add(actions, 'charge');
  behavior.add(actions, 'restart');
  behavior.add(actions, 'cheer');
  behavior.add(battle.settings, 'autoBattle').name('auto battle');
  behavior.add(battle.settings, 'lethality', 0.05, 1, 0.01).name('hit chance');
  behavior.add(battle.settings, 'fade', 0, 1, 0.05).name('crossfade (s)');
  behavior.add(battle.settings, 'timeScale', 0, 2, 0.05).name('clock rate');
  behavior.add(battle.settings, 'thinkInterval', 1, 10, 1).name('decide every N frames');
  behavior.add(battle.settings, 'blobShadows').name('blob shadows');
  behavior.add(director, 'enabled').name('cinematic camera');
  const stats = gui.addFolder('Data');
  stats.add(data, 'monsters').disable();
  stats.add(data, 'imps').name('Imps alive').disable().listen();
  stats.add(data, 'puglins').name('Puglins alive').disable().listen();
  stats.add(data, 'fighting').name('in melee').disable().listen();
  stats.add(data, 'moving').name('moving (matrices/frame)').disable().listen();
  stats.add(data, 'thinking').name('deciding/frame').disable().listen();
  stats.add(data, 'changes').name('clip changes/frame').disable().listen();
  stats.add(data, 'update').name('battle CPU (ms/frame)').disable().listen();
  const draw = gui.addFolder('Drawn');
  for (let k = 0; k < LEVEL_COUNT; k++) {
    const key = `level${String(k)}`;
    drawn[key] = '';
    draw.add(drawn, key).name(k === 0 ? 'full model' : `LOD ${String(k)}`).disable().listen();
  }
  draw.add(drawn, 'total').disable().listen();
  const skinning = gui.addFolder('Skinning');
  skinning.add(battle.settings, 'nearestFrames').name('nearest frame, far LODs');
  const influences: Record<string, string> = {};
  for (let i = 0; i < battle.skinning.length; i++) {
    const info = battle.skinning[i];
    influences[info.name] = `${info.influences.join(' · ')} (${info.reduceTime.toFixed(0)} ms)`;
    skinning.add(influences, info.name).name(`${info.name} influences`).disable();
  }

  return {
    scene: battle.scene,
    camera,
    update: createUpdate(battle, director, controls),
    afterRender: () => {
      data.imps = battle.stats.alive[0];
      data.puglins = battle.stats.alive[1];
      data.fighting = battle.stats.fighting;
      data.moving = battle.stats.moving;
      data.changes = battle.stats.changes;
      data.thinking = battle.stats.thinking;
      data.update = battle.stats.updateTime.toFixed(2);
      battle.countLevels(levels);
      let instances = 0;
      let triangles = 0;
      for (let k = 0; k < LEVEL_COUNT; k++) {
        drawn[`level${String(k)}`] = `${levels.instances[k].toLocaleString('en-US')} · ${formatTriangles(levels.triangles[k])}`;
        instances += levels.instances[k];
        triangles += levels.triangles[k];
      }
      drawn['total'] = `${instances.toLocaleString('en-US')} · ${formatTriangles(triangles)}`;
    }
  };
});
