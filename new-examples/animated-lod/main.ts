import { LoopRepeat, MeshLambertMaterial } from 'three';
import type { BufferGeometry, Material } from 'three';
import { simplifyGeometryLOD, simplifyReady } from '@three.ez/simplify-geometry';
import { InstancedMesh2, SkeletalAnimationBake, reduceSkinInfluences } from '@three.ez/instanced-mesh';
import { runExample } from '../shared/app.js';
import { formatCount, formatInteger } from '../shared/format.js';
import { hint } from '../shared/hints.js';
import { loadImpRig } from '../shared/imp.js';
import { DAYLIGHT, PALETTE } from '../shared/look.js';
import { createRandom } from '../shared/random.js';
import { createStage } from '../shared/stage.js';

const clipNames = ['Idle_Loop', 'Dance_Loop', 'Jog_Fwd_Loop', 'Idle_Talking_Loop'];
const impCounts = { '2,000': 2_000, '5,000': 5_000, '10,000': 10_000 };
const spacing = 1.4;
/** Simplified levels by appearance error, relative to the size of the model. */
const simplifyErrors = [{ error: 0.006 }, { error: 0.015 }, { error: 0.04 }];
/** Distance from the camera where each simplified level starts. */
const levelDistances = [9, 22, 50];
/** Largest displacement allowed by fewer skin influences on each level, relative to the size of the model. */
const skinErrors = [0.01, 0.025, 0.06];

const influenceCounts = new WeakMap<BufferGeometry, number>();

/** Slots a geometry uses: one more than the last slot with a nonzero weight, as the shaders count them. */
function countInfluences(geometry: BufferGeometry): number {
  const cached = influenceCounts.get(geometry);
  if (cached !== undefined) return cached;
  const weights = geometry.getAttribute('skinWeight');
  let count = 1;
  for (let v = 0; v < weights.count; v++) {
    for (let k = 3; k >= count; k--) {
      if (weights.getComponent(v, k) === 0) continue;
      count = k + 1;
      break;
    }
  }
  influenceCounts.set(geometry, count);
  return count;
}

runExample(async (context) => {
  const { renderer, gui, addMetric } = context;
  const { scene, camera, controls } = createStage(context, {
    atmosphere: DAYLIGHT, fogNear: 60, fogFar: 180, camera: [0, 2.4, 4.5], target: [0, 0.9, -10], ground: 0xc9c4ba
  });
  controls.maxPolarAngle = 1.5;

  const [rig] = await Promise.all([loadImpRig(renderer, clipNames), simplifyReady()]);
  // The full model, then levels that keep every vertex and change the index.
  const simplified = simplifyGeometryLOD(rig.geometry, simplifyErrors, { vertices: 'reordered', prune: true, permissive: true });
  const levelColors: Material[] = [...PALETTE].map((hex) => new MeshLambertMaterial({ color: hex }));
  const settings = { reduce: true, nearestFrame: true, colorByLevel: false, imps: 5_000 };

  // #region InstancedMesh2
  // Every clip sampled once into a texture: the GPU poses each imp.
  const bake = new SkeletalAnimationBake(rig.skeleton);
  for (const clip of rig.clips) bake.addClip(clip, 30, rig.root);

  const imps = new InstancedMesh2(simplified[0].geometry, rig.material);
  imps.initSkeleton(rig.skeleton, true, rig.bindMatrix);
  imps.setAnimationBake(bake);
  scene.add(imps);

  // Far levels need fewer skin influences per vertex: the reduction keeps the
  // fewest whose displacement, over every baked frame, stays within `error`.
  const reduced: BufferGeometry[] = [];
  for (let i = 1; i < simplified.length; i++) {
    const options = { error: skinErrors[i - 1], bindMatrix: rig.bindMatrix };
    const result = reduceSkinInfluences(simplified[i].geometry, bake, options);
    reduced.push(result.geometry);
  }

  function buildLevels(): void {
    imps.clearLOD();
    for (let i = 1; i < simplified.length; i++) {
      const geometry = settings.reduce ? reduced[i - 1] : simplified[i].geometry;
      // The nearest baked frame instead of a blend of two: half the reads.
      const interpolateFrames = !settings.nearestFrame;
      const distance = levelDistances[i - 1];
      imps.addLOD(geometry, rig.material, distance, 0.1, { interpolateFrames });
    }
    applyMaterials();
  }
  // #endregion

  /** The mesh of each level, from the nearest. */
  function levelMeshes(): InstancedMesh2[] {
    const list = imps.LODInfo?.render?.levels;
    if (list === undefined) return [imps];
    const meshes: InstancedMesh2[] = [];
    for (const level of list) meshes.push(level.object);
    return meshes;
  }

  function applyMaterials(): void {
    const meshes = levelMeshes();
    for (let i = 0; i < meshes.length; i++) meshes[i].material = settings.colorByLevel ? levelColors[i] : rig.material;
  }

  /** Ranks in front of the camera, each imp with its own clip, time and speed. */
  function populate(count: number): void {
    const random = createRandom(4);
    const columns = Math.ceil(Math.sqrt(count) * 1.3);
    imps.clearInstances();
    imps.addInstances(count, (imp) => {
      const x = ((imp.id % columns) - (columns - 1) / 2) * spacing;
      imp.position.set(x + (random() - 0.5) * 0.4, 0, -Math.floor(imp.id / columns) * spacing);
      imp.rotateY((random() - 0.5) * 0.8);
    });
    for (let id = 0; id < count; id++) {
      const clip = Math.floor(random() * bake.clipCount);
      imps.playAnimationAt(id, clip, random() * bake.getClipDuration(clip), 0.9 + random() * 0.2, LoopRepeat);
    }
    imps.computeBoundingSphere();
    imps.computeBVH();
  }

  buildLevels();
  populate(settings.imps);

  hint(gui.add(settings, 'reduce').name('Fewer influences'), 'Far levels evaluate fewer bones per vertex, within a measured error. Off: four on every level.').onChange(buildLevels);
  hint(gui.add(settings, 'nearestFrame').name('Nearest frame'), 'Far levels read the nearest baked frame instead of blending two. Off: blended on every level.').onChange(buildLevels);
  hint(gui.add(settings, 'colorByLevel').name('Color by level'), 'Each level drawn in its own color.').onChange(applyMaterials);
  hint(gui.add(settings, 'imps', impCounts).name('Imps'), 'Total imps, each with its own clip, time and speed.').onChange(populate);

  const showLevels = addMetric('Imps per level');
  const showInfluences = addMetric('Influences per level');
  const showTriangles = addMetric('Triangles');

  return {
    scene,
    camera,
    controls,
    update: (delta) => {
      imps.animationTime += delta;
    },
    render: () => context.renderCounted(scene, camera),
    refresh: () => {
      const counts: string[] = [];
      const influences: string[] = [];
      for (const mesh of levelMeshes()) {
        counts.push(formatInteger(mesh.count));
        influences.push(String(countInfluences(mesh.geometry)));
      }
      showLevels(counts.join(' · '));
      showInfluences(influences.join(' · '));
      showTriangles(formatCount(context.counts.triangles));
    }
  };
});
