import { ACESFilmicToneMapping, LoopOnce, LoopRepeat, Matrix4, PMREMGenerator, Quaternion, Vector3 } from 'three';
import type { Scene, WebGLRenderer } from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { PMREMGenerator as NodePMREMGenerator } from 'three/webgpu';
import type { WebGPURenderer } from 'three/webgpu';
import { InstancedMesh2 } from '../../src/index.js';
import { Random } from '../../examples/shared/random.js';
import { createArena, STAGE_RADIUS, tierHeight } from './arena.js';
import { CLIP_NAMES, LOD_LEVELS, loadArenaMonsters } from './assets.js';
import type { ClipName } from './assets.js';
import type { MonsterAsset } from '../../examples/shared/monsters.js';
import { createMonsterMaterial, SKIN_LAYER } from './materials.js';

const SPACING = 1.6;
/** Spiral slots inside the first step of the stands, left empty. */
const STAGE_SLOTS = Math.ceil(((STAGE_RADIUS + 1) / SPACING) ** 2);
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const SKINS = 3;
const WAVE_LAP = 7;
const WAVE_PERIOD = 16;
const GIANT_SCALE = 4.2;
const GIANT_ROUTINE_PERIOD = 6;
const UP = new Vector3(0, 1, 0);
const ORIGIN = new Vector3();
const IDLES = clips('Idle_Loop', 'Sword_Idle', 'Idle_Talking_Loop', 'Spell_Simple_Idle_Loop');
const LOOPS = clips('Idle_Loop', 'Sword_Idle', 'Idle_Talking_Loop', 'Spell_Simple_Idle_Loop', 'Dance_Loop', 'Jog_Fwd_Loop', 'Jump_Loop');
const ACTIONS = clips('Punch_Jab', 'Punch_Cross', 'Sword_Attack', 'Spell_Simple_Shoot', 'Hit_Chest');
const GIANT_ROUTINE = clips('Dance_Loop', 'Sword_Attack', 'Spell_Simple_Shoot', 'Jump_Loop', 'Punch_Cross', 'Dance_Loop');
const DANCE = CLIP_NAMES.indexOf('Dance_Loop');
/** Seconds of the held fades, and how long ago (in seconds of the clock) the first and the second of them started. */
const HOLD_FADE = 120;
const HOLD_FIRST = 60;
const HOLD_SECOND = 30;
const ATTACK = CLIP_NAMES.indexOf('Sword_Attack');
const JUMP = CLIP_NAMES.indexOf('Jump_Loop');

function clips(...names: ClipName[]): number[] {
  return names.map((name) => CLIP_NAMES.indexOf(name));
}

export interface CrowdSettings {
  /** Crossfade of every playback change, in seconds. */
  fade: number;
  /** Fraction of the crowd that starts another clip each second. */
  changesPerSecond: number;
  /** Rate of the shared clock: 0 pauses every monster, values below 1 are slow motion. */
  timeScale: number;
  shadows: boolean;
  /** Starts a stadium wave every few seconds. */
  autoWave: boolean;
}

export interface CrowdStats {
  /** Playback records written in the last frame: the only per-instance data uploaded. */
  changes: number;
  /** Bytes of the baked frames of both monsters, shared by every instance. */
  bakeBytes: number;
  /** Bytes of the playback records of every instance, and of captured poses for the same crowd. */
  recordBytes: number;
  capturedBytes: number;
}

/** Monsters drawn by each level of the main pass in the last frame, and their triangles. */
export interface LevelStats {
  instances: number[];
  triangles: number[];
}

export interface MonsterCrowd {
  scene: Scene;
  /** One mesh per monster type, and the giant on the stage. */
  meshes: InstancedMesh2[];
  giant: InstancedMesh2;
  count: number;
  /** Radius of the crowd, in meters. */
  radius: number;
  settings: CrowdSettings;
  stats: CrowdStats;
  /** Advances the shared clock and the behavior; shadows are cast around `focus`. */
  update(delta: number, focus?: Vector3): void;
  /** Reads the level counts of the last main pass into `out`, both monster types summed. */
  countLevels(out: LevelStats): LevelStats;
  /** A stadium wave: every monster jumps once as the wave passes its angle around the stage. */
  wave: () => void;
  /** Everyone dances, in a wave spreading from the stage. */
  dance: () => void;
  /** Everyone attacks once, in a wave spreading from the stage, then idles. */
  attack: () => void;
  /** Everyone jumps, out of phase. */
  cheer: () => void;
  /** Everyone idles. */
  calm: () => void;
  /**
   * Every monster and the giant blend `clips` looping clips (2 or 3, the third through a fade nested in the second) for minutes, and the
   * crowd stops changing clips: the fades started 60 and 30 seconds ago and last 120 seconds, so every clip keeps a visible weight.
   * Two clips need crossfade level 1 or 2, three need level 2.
   */
  hold: (clips: 2 | 3) => void;
}

/** Positions, facing, scale and skin of every monster. */
interface Placement {
  kindOf: Uint8Array;
  idOf: Uint32Array;
  skinOf: Uint8Array;
  xOf: Float32Array;
  yOf: Float32Array;
  zOf: Float32Array;
  yawOf: Float32Array;
  scaleOf: Float32Array;
  distanceOf: Float32Array;
  angleOf: Float32Array;
  agentsOf: number[][];
}

/**
 * A crowd of Imps and Puglins on stepped stands around a stage, all facing it, with a giant Imp performing on the stage. Each monster
 * type is baked once (its clips sampled into one frame texture) and drawn by one mesh, whose three skins are layers of an array
 * texture chosen by a per-instance uniform; its LOD and shadow levels and the giant share the bake. Instances only store a playback
 * record; the GPU derives every pose from the shared clock.
 */
export async function createMonsterCrowd(
  renderer: WebGLRenderer | WebGPURenderer, count: number, seed = 7, backend = 'webgpu', precision: 'full' | 'half' = 'full', crossFade: 0 | 1 | 2 = 1
): Promise<MonsterCrowd> {
  const assets = await loadArenaMonsters(renderer, precision);
  const random = new Random(seed);
  const placement = placeAgents(count, assets.length, random);
  const meshes = assets.map((asset, kind) => createKindMesh(asset, backend, placement, kind, crossFade));
  const giant = createGiant(assets[0], backend, crossFade);
  const radius = SPACING * Math.sqrt(count + STAGE_SLOTS);
  const arena = createArena(radius);
  arena.scene.add(...meshes, giant);

  const settings: CrowdSettings = { fade: 0.35, changesPerSecond: 0.04, timeScale: 1, shadows: true, autoWave: true };
  const stats: CrowdStats = { changes: 0, bakeBytes: 0, recordBytes: count * 48, capturedBytes: count * assets[0].skeleton.bones.length * 48 };
  for (let i = 0, l = assets.length; i < l; i++) stats.bakeBytes += assets[i].bake.byteLength;

  const durations = assets.map((asset) => asset.durations);
  const endOf = new Float64Array(count).fill(Infinity);
  let clock = 0;
  let pending = 0;
  let nextWave = WAVE_PERIOD * 0.5;
  let giantStep = 0;
  let nextGiantStep = 0;

  /** Records without crossfade rows (level 0) switch clips at once. */
  const fadeOf = (duration: number): number => crossFade === 0 ? 0 : duration;
  const play = (agent: number, clip: number, time: number, speed: number, once: boolean): void => {
    const kind = placement.kindOf[agent];
    meshes[kind].playAnimationAt(placement.idOf[agent], clip, time, speed, once ? LoopOnce : LoopRepeat, fadeOf(settings.fade));
    endOf[agent] = once ? clock + (durations[kind][clip] - time) / speed : Infinity;
    stats.changes++;
  };
  const playIdle = (agent: number): void => {
    play(agent, IDLES[Math.floor(random.next() * IDLES.length)], random.range(0, 2), random.range(0.85, 1.15), false);
  };
  const playRandom = (agent: number): void => {
    if (random.next() < 0.4) play(agent, ACTIONS[Math.floor(random.next() * ACTIONS.length)], 0, random.range(0.9, 1.2), true);
    else play(agent, LOOPS[Math.floor(random.next() * LOOPS.length)], random.range(0, 2), random.range(0.85, 1.15), false);
  };
  const wave = (): void => {
    for (let a = 0; a < count; a++) play(a, JUMP, -placement.angleOf[a] / (Math.PI * 2) * WAVE_LAP, 1.3, true);
  };
  const stepGiant = (): void => {
    const clip = GIANT_ROUTINE[giantStep % GIANT_ROUTINE.length];
    giant.playAnimationAt(0, clip, 0, 1, clip === DANCE || clip === JUMP ? LoopRepeat : LoopOnce, fadeOf(0.4));
    giantStep++;
    nextGiantStep = clock + GIANT_ROUTINE_PERIOD;
  };

  for (let a = 0; a < count; a++) playIdle(a);

  return {
    scene: arena.scene,
    meshes,
    giant,
    count,
    radius,
    settings,
    stats,
    update: (delta, focus = ORIGIN) => {
      stats.changes = 0;
      clock += delta * settings.timeScale;
      for (let i = 0, l = meshes.length; i < l; i++) meshes[i].animationTime = clock;
      giant.animationTime = clock;
      arena.sun.castShadow = settings.shadows;
      arena.update(clock, focus);
      if (clock >= nextGiantStep) stepGiant();
      if (settings.autoWave && clock >= nextWave) {
        wave();
        nextWave = clock + WAVE_PERIOD;
      }

      for (let a = 0; a < count; a++) {
        if (endOf[a] <= clock) playIdle(a);
      }

      pending += count * settings.changesPerSecond * delta * Math.min(settings.timeScale, 1);
      for (; pending >= 1; pending--) playRandom(Math.floor(random.next() * count));
    },
    countLevels: (out) => {
      out.instances.fill(0);
      out.triangles.fill(0);
      for (let i = 0, l = meshes.length; i < l; i++) addLevelCounts(meshes[i], out);
      return out;
    },
    wave,
    dance: () => {
      for (let a = 0; a < count; a++) play(a, DANCE, -placement.distanceOf[a] * 0.04, 1, false);
    },
    attack: () => {
      for (let a = 0; a < count; a++) play(a, ATTACK, -placement.distanceOf[a] * 0.03, 1, true);
    },
    cheer: () => {
      for (let a = 0; a < count; a++) play(a, JUMP, random.range(0, 2), random.range(0.9, 1.1), false);
    },
    calm: () => {
      for (let a = 0; a < count; a++) playIdle(a);
    },
    hold: (clipCount) => {
      settings.changesPerSecond = 0;
      settings.autoWave = false;
      endOf.fill(Infinity);
      nextGiantStep = Infinity;
      const all = [...meshes, giant];
      const setTime = (time: number): void => {
        for (const mesh of all) mesh.animationTime = time;
      };
      const playAll = (step: number, fade: number): void => {
        for (let a = 0; a < count; a++) {
          meshes[placement.kindOf[a]].playAnimationAt(placement.idOf[a], LOOPS[(a + step * 3) % LOOPS.length], random.range(0, 2), 1, LoopRepeat, fade);
        }
        giant.playAnimationAt(0, LOOPS[step * 2], 0, 1, LoopRepeat, fade);
      };
      setTime(clock - HOLD_FIRST);
      playAll(0, 0);
      playAll(1, HOLD_FADE);
      if (clipCount === 3) {
        setTime(clock - HOLD_SECOND);
        playAll(2, HOLD_FADE);
      }
      setTime(clock);
    }
  };
}

/**
 * Renderer settings of the crowd: shadows, ACES tone mapping and a dim room for the metallic parts of the monsters to reflect,
 * prefiltered by the generator of the renderer.
 */
export function prepareCrowdRenderer(crowd: MonsterCrowd, renderer: WebGLRenderer | WebGPURenderer, backend: string): void {
  const pmrem = backend === 'webgl' ? new PMREMGenerator(renderer as WebGLRenderer) : new NodePMREMGenerator(renderer as WebGPURenderer);
  crowd.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  crowd.scene.environmentIntensity = 0.45;
  pmrem.dispose();
  renderer.shadowMap.enabled = true;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
}

/** Sunflower spiral from the first step of the stands, each monster on its step, facing the stage, with a random type and skin. */
function placeAgents(count: number, kinds: number, random: Random): Placement {
  const placement: Placement = {
    kindOf: new Uint8Array(count), idOf: new Uint32Array(count), skinOf: new Uint8Array(count), xOf: new Float32Array(count),
    yOf: new Float32Array(count), zOf: new Float32Array(count), yawOf: new Float32Array(count), scaleOf: new Float32Array(count),
    distanceOf: new Float32Array(count), angleOf: new Float32Array(count), agentsOf: []
  };
  for (let k = 0; k < kinds; k++) placement.agentsOf.push([]);

  for (let a = 0; a < count; a++) {
    const slot = a + STAGE_SLOTS;
    const distance = SPACING * Math.sqrt(slot) + random.range(-0.2, 0.2);
    const angle = (slot * GOLDEN_ANGLE) % (Math.PI * 2);
    const kind = Math.floor(random.next() * kinds);
    placement.xOf[a] = Math.cos(angle) * distance;
    placement.zOf[a] = Math.sin(angle) * distance;
    placement.yOf[a] = tierHeight(distance);
    placement.yawOf[a] = Math.atan2(-placement.xOf[a], -placement.zOf[a]) + random.range(-0.3, 0.3);
    placement.scaleOf[a] = random.range(0.9, 1.15);
    placement.skinOf[a] = Math.floor(random.next() * SKINS);
    placement.distanceOf[a] = distance;
    placement.angleOf[a] = angle;
    placement.kindOf[a] = kind;
    placement.idOf[a] = placement.agentsOf[kind].push(a) - 1;
  }
  return placement;
}

function addLevelCounts(mesh: InstancedMesh2, out: LevelStats): void {
  const levels = mesh.LODInfo?.render?.levels ?? [];
  for (let k = 0, l = levels.length; k < l; k++) {
    const object = levels[k].object;
    const index = object.geometry.getIndex();
    const triangles = (index === null ? object.geometry.getAttribute('position').count : index.count) / 3;
    out.instances[k] += object.count;
    out.triangles[k] += object.count * triangles;
  }
}

/** The mesh of one monster type, with its LOD and shadow levels and the skin of each instance, sharing the bake of the type. */
function createKindMesh(asset: MonsterAsset, backend: string, placement: Placement, kind: number, crossFade: 0 | 1 | 2): InstancedMesh2 {
  const agents = placement.agentsOf[kind];
  const material = createMonsterMaterial(asset.material, asset.skins, backend);
  const mesh = new InstancedMesh2(asset.geometry, material, { capacity: Math.max(1, agents.length), useDistanceForLOD: false });
  for (let i = 0, l = LOD_LEVELS.length; i < l; i++) mesh.addLOD(asset.lods[i], material, LOD_LEVELS[i].screen);
  if (asset.shadowLod !== null) mesh.addShadowLOD(asset.shadowLod);
  bindSkeleton(mesh, asset, crossFade);
  const skinLayer = mesh.initUniformsPerInstance({ fragment: { [SKIN_LAYER]: 'float' } })[SKIN_LAYER];
  mesh.addInstances(agents.length, (instance, id) => {
    const a = agents[id];
    instance.position.set(placement.xOf[a], placement.yOf[a], placement.zOf[a]);
    instance.quaternion.setFromAxisAngle(UP, placement.yawOf[a]);
    instance.scale.setScalar(placement.scaleOf[a]);
    mesh.setUniformAt(id, skinLayer, placement.skinOf[a]);
  });
  mesh.computeBVH();
  return mesh;
}

/** A giant of the first monster type on the stage, sharing its bake and material. */
function createGiant(asset: MonsterAsset, backend: string, crossFade: 0 | 1 | 2): InstancedMesh2 {
  const giant = new InstancedMesh2(asset.geometry, createMonsterMaterial(asset.material, asset.skins, backend), { capacity: 1 });
  bindSkeleton(giant, asset, crossFade);
  const skinLayer = giant.initUniformsPerInstance({ fragment: { [SKIN_LAYER]: 'float' } })[SKIN_LAYER];
  giant.addInstances(1, () => undefined);
  giant.setMatrixAt(0, new Matrix4().compose(new Vector3(0, 0.3, 0), new Quaternion(), new Vector3(GIANT_SCALE, GIANT_SCALE, GIANT_SCALE)));
  giant.setUniformAt(0, skinLayer, 2);
  return giant;
}

function bindSkeleton(mesh: InstancedMesh2, asset: MonsterAsset, crossFade: 0 | 1 | 2): void {
  mesh.initSkeleton(asset.skeleton, true, asset.bindMatrix);
  mesh.setAnimationBake(asset.bake, crossFade);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
}
