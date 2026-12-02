import type { BufferAttribute, Camera, Material } from 'three';
import { BoxGeometry, BufferGeometry, Float32BufferAttribute, LoopOnce, LoopRepeat, MeshBasicMaterial, PerspectiveCamera, Uint16BufferAttribute } from 'three';
import type { Scene } from 'three';
import { InstancedMesh2, reduceSkinInfluences } from '../../src/index.js';
import type { SkeletalAnimationBake } from '../../src/index.js';
import { CLIPS, FPS, PLAYS, REACH, WAVE, bakedPose, clipPose, clipTime, createBake, identityPose, lerpPoses, reference } from './baked-animation-probe.js';
import { Resources, camera2D, covered, createRig, mismatches, sceneOf, withHarness } from './skinning-probe.js';
import type { ComparisonResult, SkinBackend } from './skinning-probe.js';

/**
 * Skin weights of a strip from y = -1 to 1 on the root/mid/tip rig using `slots` slots: one bone per vertex (1), neighbouring
 * bones (2), three bones with an empty middle slot on the lowest vertices (3), three bones with the mid weight split over slots 1
 * and 3 (4).
 */
function slotWeights(geometry: BufferGeometry, slots: number): { indices: Uint16Array; weights: Float32Array } {
  const position = geometry.getAttribute('position');
  const indices = new Uint16Array(position.count * 4);
  const weights = new Float32Array(position.count * 4);
  for (let i = 0; i < position.count; i++) {
    const s = position.getY(i) + 1;
    const o = i * 4;
    if (slots === 1) {
      indices[o] = s < 0.7 ? 0 : s < 1.4 ? 1 : 2;
      weights[o] = 1;
      continue;
    }
    if (slots === 2) {
      const lower = Math.min(Math.floor(s), 1);
      indices[o] = lower;
      indices[o + 1] = lower + 1;
      weights[o] = 1 - (s - lower);
      weights[o + 1] = s - lower;
      continue;
    }
    const raw = [0, 1, 2].map((bone) => Math.exp(-((s - bone) ** 2) / 0.6));
    if (slots === 3 && s < 0.5) raw[2] = 0;
    const sum = raw[0] + raw[1] + raw[2];
    const [root, mid, tip] = raw.map((value) => value / sum);
    if (slots === 3) {
      indices.set(s < 0.5 ? [0, 2, 1, 0] : [0, 1, 2, 0], o);
      weights.set(s < 0.5 ? [root, 0, mid, 0] : [root, mid, tip, 0], o);
    } else {
      indices.set([0, 1, 2, 1], o);
      weights.set([root, mid * 0.5, tip, mid * 0.5], o);
    }
  }
  return { indices, weights };
}

function slotGeometry(resources: Resources, slots: number, width = 0.3): BoxGeometry {
  const geometry = resources.add(new BoxGeometry(width, 2, width, 1, 8, 1));
  const { indices, weights } = slotWeights(geometry, slots);
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(indices, 4));
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
  return geometry;
}

/** Baked pose of `clip` at clip time `time` (loop applied) read from the nearest frame: `min(round(time · FPS), last)`. */
function nearestPose(clip: (typeof CLIPS)[number], time: number): Float32Array {
  const last = Math.round(clip.duration * FPS);
  return clipPose(clip, Math.min(Math.floor(time * FPS + 0.5), last) / FPS);
}

function reduced(resources: Resources, geometry: BufferGeometry, bake: SkeletalAnimationBake, maxInfluences: number): BufferGeometry {
  const result = reduceSkinInfluences(geometry, bake, { error: maxInfluences === 1 ? 1 : 0, maxInfluences });
  if (result.influences !== maxInfluences) throw new Error(`Expected ${String(maxInfluences)} influences, got ${String(result.influences)}`);
  return resources.add(result.geometry);
}

/**
 * One vertex set holding the strip three times, weighted with 1, 2 and 4 slots, and the index of each copy, as simplified levels
 * that keep every vertex and differ only in the index.
 */
function sharedVertices(resources: Resources): { source: BufferGeometry; parts: number[][] } {
  const box = resources.add(new BoxGeometry(0.3, 2, 0.3, 1, 8, 1));
  const position = box.getAttribute('position');
  const count = position.count;
  const slots = [1, 2, 4];
  const positions = new Float32Array(count * 3 * slots.length);
  const indices = new Uint16Array(count * 4 * slots.length);
  const weights = new Float32Array(count * 4 * slots.length);
  const boxIndex = Array.from((box.index as BufferAttribute).array);
  const parts = slots.map((n, part) => {
    const skin = slotWeights(box, n);
    positions.set(position.array, part * count * 3);
    indices.set(skin.indices, part * count * 4);
    weights.set(skin.weights, part * count * 4);
    return boxIndex.map((vertex) => vertex + part * count);
  });
  const source = resources.add(new BufferGeometry());
  source.setAttribute('position', new Float32BufferAttribute(positions, 3));
  source.setAttribute('skinIndex', new Uint16BufferAttribute(indices, 4));
  source.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
  return { source, parts };
}

/** Geometry sharing the attributes of `source`, drawing `index`. */
function sharing(resources: Resources, source: BufferGeometry, index: number[]): BufferGeometry {
  const geometry = resources.add(new BufferGeometry());
  for (const name of ['position', 'skinIndex', 'skinWeight']) geometry.setAttribute(name, source.getAttribute(name));
  geometry.setIndex(index);
  return geometry;
}

/** Throws unless the last draw of `mesh` evaluated `expected` influences. */
function expectInfluences(mesh: InstancedMesh2, expected: number): void {
  if (mesh._skinInfluences !== expected) throw new Error(`Expected ${String(expected)} drawn influences, got ${String(mesh._skinInfluences)}`);
}

const COLORS = [0xffffff, 0xff0000, 0x00ff00, 0x0000ff];

export type SkinningLevelsVariant = 'slots' | 'slots-captured' | 'reduced' | 'nearest' | 'nearest-crossfade' | 'levels' | 'count-change'
  | 'referenced' | 'index-change' | 'geometry-change';

/**
 * Influence counts and nearest-frame playback compared with SkinnedMesh references.
 * 'slots': geometries using 1, 2, 3 (one with an empty middle slot) and 4 slots, baked. 'slots-captured': the same with captured
 * poses. 'reduced': geometries from `reduceSkinInfluences` with 1 and 2 influences, baked. 'nearest': `interpolateFrames = false`
 * on a mesh without LOD, clock between frames, three loop styles, the repeat wrap and a rounding up to the last frame.
 * 'nearest-crossfade': fades between clips and to the bind pose with nearest frames on both sides, then after the fades.
 * 'levels': an interpolated owner and a nearest-frame level with reduced weights in one frame, then the settings swapped.
 * 'count-change': weights rewritten to use one more slot between two draws.
 * 'referenced': geometries sharing one vertex set whose unreferenced vertices use more slots: the 1- and 2-slot copies drawn as
 * they are and reduced with no error; each draw evaluates the slots of its referenced vertices.
 * 'index-change': the index rewritten in place, then replaced, to reference copies using more or fewer slots between draws.
 * 'geometry-change': the mesh geometry replaced by geometries using more, then fewer slots between draws.
 */
export async function skinningLevelsProbe(kind: SkinBackend, variant: SkinningLevelsVariant): Promise<ComparisonResult> {
  return withHarness(kind, false, async (harness) => {
    const resources = new Resources();
    const rig = createRig();
    const bake = createBake(rig.skeleton, rig.armature, CLIPS);
    try {
      const result: ComparisonResult = { backend: harness.backend, mismatches: [], coverage: [] };
      const compare = async (actual: Scene, expected: Scene, camera: Camera = camera2D()): Promise<void> => {
        const pixels = await harness.render(actual, camera);
        const expectedPixels = await harness.render(expected, camera);
        result.mismatches.push(mismatches(pixels, expectedPixels));
        result.coverage.push(covered(expectedPixels));
      };
      const material = (index: number): Material => resources.add(new MeshBasicMaterial({ color: COLORS[index] }));
      const create = (geometry: BufferGeometry, index: number, count = 1): InstancedMesh2 => {
        const mesh = resources.mesh(new InstancedMesh2(geometry, material(index), { capacity: count }));
        mesh.addInstances(count, (instance, id) => instance.position.set(-1.5 + index + id * 1.3, 0, -0.1 * index));
        mesh.initSkeleton(rig.skeleton);
        return mesh;
      };

      if (variant === 'slots' || variant === 'slots-captured' || variant === 'reduced') {
        const source = slotGeometry(resources, 3);
        const geometries = variant === 'reduced'
          ? [reduced(resources, source, bake, 1), reduced(resources, source, bake, 2)]
          : [1, 2, 3, 4].map((slots) => slotGeometry(resources, slots));
        const meshes = geometries.map((geometry, index) => create(geometry, index));
        let pose = clipPose(WAVE, 0.5);
        if (variant === 'slots-captured') {
          const captured = createRig();
          for (const target of [rig, captured]) {
            target.chain[1].rotation.z = 1.1;
            target.chain[2].rotation.z = -0.6;
          }
          captured.armature.updateMatrixWorld(true);
          captured.skeleton.update();
          pose = (captured.skeleton.boneMatrices as Float32Array).slice();
          for (const mesh of meshes) {
            mesh.expandSkinBoundingBox();
            mesh.setBonesAt(0);
          }
        } else {
          for (const mesh of meshes) {
            mesh.setAnimationBake(bake);
            mesh.playAnimationAt(0, 0, 0.5, 1, LoopOnce);
          }
        }
        await compare(sceneOf(...meshes), sceneOf(...meshes.map((mesh) => reference(mesh, 0, pose))));
        return result;
      }

      if (variant === 'count-change') {
        const geometry = slotGeometry(resources, 2);
        const mesh = create(geometry, 0);
        mesh.setAnimationBake(bake);
        mesh.playAnimationAt(0, 0, 0.75, 1, LoopOnce);
        await compare(sceneOf(mesh), sceneOf(reference(mesh, 0, clipPose(WAVE, 0.75))));
        const { indices, weights } = slotWeights(geometry, 3);
        const skinIndex = geometry.getAttribute('skinIndex') as BufferAttribute;
        const skinWeight = geometry.getAttribute('skinWeight') as BufferAttribute;
        (skinIndex.array as Uint16Array).set(indices);
        (skinWeight.array as Float32Array).set(weights);
        skinIndex.needsUpdate = true;
        skinWeight.needsUpdate = true;
        await compare(sceneOf(mesh), sceneOf(reference(mesh, 0, clipPose(WAVE, 0.75))));
        return result;
      }

      if (variant === 'referenced') {
        const { source, parts } = sharedVertices(resources);
        const exact = (part: number[], expected: number): BufferGeometry => {
          const reduction = reduceSkinInfluences(sharing(resources, source, part), bake, { error: 0 });
          if (reduction.influences !== expected) throw new Error(`Expected ${String(expected)} influences, got ${String(reduction.influences)}`);
          return resources.add(reduction.geometry);
        };
        const geometries = [sharing(resources, source, parts[0]), sharing(resources, source, parts[1]), exact(parts[0], 1), exact(parts[1], 2)];
        const meshes = geometries.map((geometry, index) => create(geometry, index));
        for (const mesh of meshes) {
          mesh.setAnimationBake(bake);
          mesh.playAnimationAt(0, 0, 0.5, 1, LoopOnce);
        }
        await compare(sceneOf(...meshes), sceneOf(...meshes.map((mesh) => reference(mesh, 0, clipPose(WAVE, 0.5)))));
        [1, 2, 1, 2].forEach((expected, index) => {
          expectInfluences(meshes[index], expected);
        });
        return result;
      }

      if (variant === 'index-change') {
        const { source, parts } = sharedVertices(resources);
        const geometry = sharing(resources, source, parts[0]);
        const mesh = create(geometry, 0);
        mesh.setAnimationBake(bake);
        mesh.playAnimationAt(0, 0, 0.75, 1, LoopOnce);
        const check = async (expected: number): Promise<void> => {
          await compare(sceneOf(mesh), sceneOf(reference(mesh, 0, clipPose(WAVE, 0.75))));
          expectInfluences(mesh, expected);
        };
        await check(1);
        const index = geometry.index as BufferAttribute;
        (index.array as Uint16Array).set(parts[2]);
        index.needsUpdate = true;
        await check(4);
        geometry.setIndex(parts[1]);
        await check(2);
        return result;
      }

      if (variant === 'geometry-change') {
        const mesh = create(slotGeometry(resources, 1), 0);
        mesh.setAnimationBake(bake);
        mesh.playAnimationAt(0, 0, 0.75, 1, LoopOnce);
        for (const slots of [1, 4, 2]) {
          mesh.geometry = slotGeometry(resources, slots);
          await compare(sceneOf(mesh), sceneOf(reference(mesh, 0, clipPose(WAVE, 0.75))));
          expectInfluences(mesh, slots);
        }
        return result;
      }

      if (variant === 'levels') {
        const camera = new PerspectiveCamera(60, 1, 0.1, 50);
        camera.position.set(0, 0, 4);
        camera.updateMatrixWorld();
        const source = slotGeometry(resources, 3);
        const levelGeometry = reduced(resources, slotGeometry(resources, 3, 0.5), bake, 1);
        const mesh = resources.mesh(new InstancedMesh2(source, material(1), { capacity: 2 }));
        mesh.addInstances(2, (instance, id) => instance.position.set(id === 0 ? -0.8 : 3, 0, id === 0 ? 0 : -8));
        mesh.addLOD(levelGeometry, material(2), 6, 0, { interpolateFrames: false });
        mesh.initSkeleton(rig.skeleton);
        mesh.setAnimationBake(bake);
        mesh.playAnimationAt(0, 0, 0.5625, 1, LoopOnce);
        mesh.playAnimationAt(1, 1, 0.3125, 1, LoopOnce);
        const level = (mesh.LODInfo as NonNullable<typeof mesh.LODInfo>).objects[1];
        const expected = (owner: Float32Array, far: Float32Array): Scene => sceneOf(
          reference(mesh, 0, owner, source, mesh.material),
          reference(mesh, 1, far, levelGeometry, level.material)
        );
        await compare(sceneOf(mesh), expected(bakedPose(WAVE, 0.5625), nearestPose(REACH, 0.3125)), camera);
        mesh.interpolateFrames = false;
        level.interpolateFrames = true;
        await compare(sceneOf(mesh), expected(nearestPose(WAVE, 0.5625), bakedPose(REACH, 0.3125)), camera);
        return result;
      }

      const geometry = slotGeometry(resources, 3);
      const mesh = resources.mesh(new InstancedMesh2(geometry, material(0), { capacity: 3 }));
      mesh.addInstances(3, (instance, id) => instance.position.set(-1.3 + id * 1.3, 0, 0));
      mesh.initSkeleton(rig.skeleton);
      mesh.interpolateFrames = false;

      if (variant === 'nearest-crossfade') {
        mesh.setAnimationBake(bake, true);
        mesh.animationTime = 1;
        mesh.playAnimationAt(0, 0, 0.09375, 1, LoopRepeat);
        mesh.playAnimationAt(0, 1, 0.3125, 1, LoopOnce, 0.5);
        mesh.playAnimationAt(1, 0, 0.59375, 1, LoopOnce);
        mesh.stopAnimationAt(1, 0.5);
        mesh.playAnimationAt(2, 1, 0.6875, 1, LoopOnce);
        mesh.animationTime = 1.25;
        await compare(sceneOf(mesh), sceneOf(
          reference(mesh, 0, lerpPoses(nearestPose(WAVE, 0.34375), nearestPose(REACH, 0.5625), 0.5)),
          reference(mesh, 1, lerpPoses(nearestPose(WAVE, 0.84375), identityPose(), 0.5)),
          reference(mesh, 2, nearestPose(REACH, 0.9375))
        ));
        mesh.animationTime = 1.625;
        await compare(sceneOf(mesh), sceneOf(reference(mesh, 0, nearestPose(REACH, 0.9375)), reference(mesh, 1, identityPose()), reference(mesh, 2, nearestPose(REACH, 1))));
        return result;
      }

      mesh.setAnimationBake(bake);
      mesh.animationTime = 2;
      for (let id = 0; id < 3; id++) mesh.playAnimationAt(id, PLAYS[id].clip, PLAYS[id].time, PLAYS[id].speed, PLAYS[id].loop);
      for (const elapsed of [0.09375, 0.6875, 0.90625]) {
        mesh.animationTime = 2 + elapsed;
        await compare(sceneOf(mesh), sceneOf(...PLAYS.map((play, id) => reference(mesh, id, nearestPose(CLIPS[play.clip], clipTime(play, elapsed))))));
      }
      return result;
    } finally {
      bake.dispose();
      resources.dispose();
    }
  });
}
