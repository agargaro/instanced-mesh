import type { WebGLRenderer } from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { loadMonsters } from '../../examples/shared/monsters.js';
import type { MonsterAsset } from '../../examples/shared/monsters.js';

/** Appearance errors of the balanced range of `@three.ez/simplify-geometry` 0.0.1, which 1.0 no longer exports. */
const balancedRangeLOD = [0.007, 0.015, 0.04, 0.08];

/** Clips of the Universal Animation Library baked for every monster, in clip-index order. */
export const CLIP_NAMES = [
  'Idle_Loop', 'Sword_Idle', 'Idle_Talking_Loop', 'Spell_Simple_Idle_Loop', 'Dance_Loop', 'Jog_Fwd_Loop', 'Jump_Loop',
  'Punch_Jab', 'Punch_Cross', 'Sword_Attack', 'Spell_Simple_Shoot', 'Hit_Chest'
] as const;
export type ClipName = (typeof CLIP_NAMES)[number];

/**
 * Simplified levels: the screen size under which each starts (projected bounding-sphere radius over half the view height, so a
 * monster is about `screen · viewHeight` pixels tall) and its appearance error relative to the model (the balanced range of
 * `@three.ez/simplify-geometry`). Each level starts where its error is about 1.5 pixels at 720p.
 */
export const LOD_LEVELS = [
  { screen: 0.3, error: balancedRangeLOD[0] }, { screen: 0.14, error: balancedRangeLOD[1] }, { screen: 0.05, error: balancedRangeLOD[2] }
];

/** Both monsters with the arena clips baked at 30 fps, their levels and a shadow level. */
export async function loadArenaMonsters(renderer: WebGLRenderer | WebGPURenderer, precision: 'full' | 'half' = 'full'): Promise<MonsterAsset[]> {
  return loadMonsters(renderer, {
    clips: CLIP_NAMES, framesPerSecond: 30, baseRatio: null, lodErrors: LOD_LEVELS.map((level) => level.error), shadowRatio: 0.04, precision
  });
}
