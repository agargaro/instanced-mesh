import type { AnimationActionLoopStyles, BoxGeometry, BufferGeometry, Material } from 'three';
import {
  AmbientLight, AnimationClip, AnimationMixer, Bone, DirectionalLight, DoubleSide, Float32BufferAttribute, FloatType, Group, LoopOnce, LoopPingPong,
  LoopRepeat, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, Object3D, OrthographicCamera, PerspectiveCamera, PlaneGeometry, PointLight,
  Quaternion, QuaternionKeyframeTrack, Scene, Skeleton, SpotLight, Vector3, VectorKeyframeTrack, WebGLRenderTarget
} from 'three';
import { MeshBasicNodeMaterial, WebGPURenderer } from 'three/webgpu';
import { mrt, output, positionLocal, vec3, velocity } from 'three/tsl';
import { InstancedMesh2, SkeletalAnimationBake, instancedUniform, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';
import { FixedSkinnedMesh, Resources, camera2D, covered, createRig, mismatches, sceneOf, shaderError, stripGeometry, withHarness } from './skinning-probe.js';
import type { ComparisonResult, Rig, SkinBackend } from './skinning-probe.js';

/** Bends mid and counter-bends tip in the view plane over 1 s. */
export const WAVE = new AnimationClip('wave', 1, [
  new QuaternionKeyframeTrack('mid.quaternion', [0, 1], [...new Quaternion().toArray(), ...new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 1.4).toArray()]),
  new QuaternionKeyframeTrack('tip.quaternion', [0, 0.5, 1], [
    ...new Quaternion().toArray(), ...new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -0.9).toArray(), ...new Quaternion().toArray()
  ])
]);

/** Moves mid out of the bind-pose bounds and stretches it over 1 s. */
export const REACH = new AnimationClip('reach', 1, [
  new VectorKeyframeTrack('mid.position', [0, 1], [0, 1, 0, 0.6, 1, 0]),
  new VectorKeyframeTrack('mid.scale', [0, 1], [1, 1, 1, 1.6, 1, 1]),
  new QuaternionKeyframeTrack('root.quaternion', [0, 1], [...new Quaternion().toArray(), ...new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -0.4).toArray()])
]);

/** Bends the strip toward the camera (rotations about x), for lit normals. */
const NOD = new AnimationClip('nod', 1, [
  new QuaternionKeyframeTrack('mid.quaternion', [0, 1], [...new Quaternion().toArray(), ...new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 1.2).toArray()])
]);

/** Frames per second of every bake: frames at multiples of 0.25 s, so probe times and interpolation weights are exact in float32. */
export const FPS = 4;
export const X = [-1.3, 0, 1.3];

/** `Skeleton.boneMatrices` of `clip` at clip time `time` on a dedicated rig driven alone by an AnimationMixer (clamped at the end). */
export function clipPose(clip: AnimationClip, time: number): Float32Array {
  const rig = createRig();
  const mixer = new AnimationMixer(rig.armature);
  const action = mixer.clipAction(clip);
  action.setLoop(LoopOnce, 1);
  action.clampWhenFinished = true;
  action.play();
  mixer.setTime(time);
  rig.armature.updateMatrixWorld(true);
  rig.skeleton.update();
  mixer.uncacheRoot(rig.armature);
  return (rig.skeleton.boneMatrices as Float32Array).slice();
}

/** Linear interpolation of float32 poses, rounded to float32 like the shader blend `a · (1 - t) + b · t`. */
export function lerpPoses(a: Float32Array, b: Float32Array, t: number): Float32Array {
  const result = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) result[i] = a[i] * (1 - t) + b[i] * t;
  return result;
}

/** Baked pose of `clip` at clip time `time` (loop already applied): the two nearest frames at `FPS`, interpolated. */
export function bakedPose(clip: AnimationClip, time: number): Float32Array {
  const position = time * FPS;
  const last = Math.round(clip.duration * FPS);
  const first = Math.min(Math.floor(position), last - 1);
  const weight = position - first;
  return weight === 0 ? clipPose(clip, first / FPS) : lerpPoses(clipPose(clip, first / FPS), clipPose(clip, (first + 1) / FPS), weight);
}

export function identityPose(): Float32Array {
  const result = new Float32Array(48);
  for (let i = 0; i < 3; i++) new Matrix4().toArray(result, i * 16);
  return result;
}

/** Skeleton whose bones carry `boneMatrices` as `matrixWorld`, with identity inverses; its bones are never in a scene. */
function poseSkeleton(boneMatrices: Float32Array): Skeleton {
  const bones: Bone[] = [];
  const inverses: Matrix4[] = [];
  for (let i = 0; i < boneMatrices.length / 16; i++) {
    const bone = new Bone();
    bone.matrixWorld.fromArray(boneMatrices, i * 16);
    bones.push(bone);
    inverses.push(new Matrix4());
  }
  return new Skeleton(bones, inverses);
}

/** Independent reference of one instance: a SkinnedMesh with the given bone matrices, the mesh bind matrix and its inverse, and its instance transform. */
export function reference(mesh: InstancedMesh2, id: number, boneMatrices: Float32Array, geometry: BufferGeometry = mesh.geometry, material: Material | Material[] = mesh.material): FixedSkinnedMesh {
  mesh.updateWorldMatrix(true, false);
  const skinned = new FixedSkinnedMesh(geometry, material);
  skinned.skeleton = poseSkeleton(boneMatrices);
  skinned.bindMatrix.copy(mesh.bindMatrix);
  skinned.bindMatrixInverse.copy(mesh.bindMatrix).invert();
  skinned.matrixAutoUpdate = false;
  skinned.matrix.multiplyMatrices(mesh.matrixWorld, mesh.getMatrixAt(id, new Matrix4()));
  skinned.matrixWorld.copy(skinned.matrix);
  skinned.frustumCulled = false;
  skinned.castShadow = mesh.castShadow;
  return skinned;
}

export function createBake(skeleton: Skeleton, root: Object3D, clips: readonly AnimationClip[], precision: 'full' | 'half' = 'full'): SkeletalAnimationBake {
  const bake = new SkeletalAnimationBake(skeleton, { precision });
  for (const clip of clips) bake.addClip(clip, FPS, root);
  return bake;
}

export interface Play { clip: number; time: number; speed: number; loop: AnimationActionLoopStyles }

export const CLIPS = [WAVE, REACH];

/** Clip time of a play at `elapsed` seconds after its start, after the loop style. */
export function clipTime(play: Play, elapsed: number): number {
  const duration = CLIPS[play.clip].duration;
  const time = play.time + elapsed * play.speed;
  if (play.loop === LoopOnce) return Math.min(Math.max(time, 0), duration);
  if (play.loop === LoopRepeat) return ((time % duration) + duration) % duration;
  const phase = ((time % (2 * duration)) + 2 * duration) % (2 * duration);
  return duration - Math.abs(phase - duration);
}

export const PLAYS: Play[] = [
  { clip: 0, time: 0.25, speed: 1, loop: LoopRepeat },
  { clip: 1, time: 0.5, speed: -1, loop: LoopPingPong },
  { clip: 0, time: 0, speed: 2, loop: LoopOnce }
];

export interface BakedResult extends ComparisonResult {
  /** Uploads of the playback records after the first frame. */
  recordUploads: number;
}

export type BakedVariant = 'frames' | 'interpolated' | 'detached' | 'mixed' | 'crossfade' | 'nested' | 'levels' | 'clock' | 'growth' | 'lod' | 'shared' | 'clips' | 'blend' | 'disposed' | 'half';

/** Baked pose of `clip` at clip time `time` (loop already applied), interpolated or of the nearest frame (ties round up, as the shaders). */
function framePose(clip: AnimationClip, time: number, nearest: boolean): Float32Array {
  if (!nearest) return bakedPose(clip, time);
  return clipPose(clip, Math.min(Math.floor(time * FPS + 0.5), Math.round(clip.duration * FPS)) / FPS);
}

/**
 * Crossfade level 2 on three instances, from clock 1: 0 fades WAVE → REACH and, at 1.25, back to WAVE (two clips, three rows);
 * 1 fades from the bind pose to REACH and, at 1.25, back to the bind pose; 2 interrupts twice, at 1.125 and at 1.25, when both
 * fades run (the inner weight is 0.5, so REACH, the previous clip, stays).
 */
function nestedPlays(mesh: InstancedMesh2): void {
  mesh.animationTime = 1;
  mesh.playAnimationAt(0, 0, 0, 1, LoopRepeat);
  mesh.playAnimationAt(0, 1, 0.25, 1, LoopOnce, 0.5);
  mesh.playAnimationAt(1, 1, 0.5, 1, LoopOnce, 0.5);
  mesh.playAnimationAt(2, 0, 0, 1, LoopRepeat);
  mesh.playAnimationAt(2, 1, 0, 1, LoopOnce, 0.5);
  mesh.animationTime = 1.125;
  mesh.playAnimationAt(2, 0, 0.25, 1, LoopOnce, 0.5);
  mesh.animationTime = 1.25;
  mesh.playAnimationAt(0, 0, 0.5, 1, LoopOnce, 0.5);
  mesh.stopAnimationAt(1, 0.5);
  mesh.playAnimationAt(2, 1, 0.75, 1, LoopOnce, 0.5);
}

/** Pose of instance `id` of `nestedPlays` at `time`: `current · wo + (1 - wo) · (previous · wi + oldest · (1 - wi))`. */
function nestedReference(id: number, time: number, nearest: boolean): Float32Array {
  const ramp = (start: number): number => Math.min(Math.max((time - start) / 0.5, 0), 1);
  const pose = (clip: AnimationClip, at: number): Float32Array => framePose(clip, Math.min(at, clip.duration), nearest);
  if (id === 0) {
    return lerpPoses(lerpPoses(pose(WAVE, time - 1), pose(REACH, 0.25 + time - 1), ramp(1)), pose(WAVE, 0.5 + time - 1.25), ramp(1.25));
  }
  if (id === 1) return lerpPoses(lerpPoses(identityPose(), pose(REACH, 0.5 + time - 1), ramp(1)), identityPose(), ramp(1.25));
  return lerpPoses(lerpPoses(pose(REACH, time - 1), pose(WAVE, 0.25 + time - 1.125), ramp(1.125)), pose(REACH, 0.75 + time - 1.25), ramp(1.25));
}

interface RecordState { _animationBuffer: { uploadedVersion: number } | null }

/** Variants that build their own meshes; the others go through {@link playedCase}. */
const ownMeshCases: Partial<Record<BakedVariant, (test: BakedCase) => Promise<void>>> = { shared: sharedCase, levels: levelsCase, lod: lodCase };

/** Played variants with their own steps; the others go through {@link timedCase}. */
const playedCases: Partial<Record<BakedVariant, (test: PlayedCase) => Promise<void>>> = {
  growth: growthCase, mixed: mixedCase, clips: clipsCase, blend: blendCase, half: halfCase, disposed: disposedCase, crossfade: crossFadeCase, nested: nestedCase
};

/**
 * Baked instances compared with SkinnedMesh references posed by mixer frames.
 * 'frames': transformed parent, three plays (repeat, ping-pong backwards, once at double speed) at exact frames, at two clock
 * values. 'interpolated': clock values halfway between frames, across the repeat wrap. 'detached': a bind matrix under the
 * transformed parent. 'mixed': baked, captured and bind-pose instances in one draw. 'crossfade': a fade between clips, a fade to the bind pose
 * and a plain play, halfway. 'nested': crossfade level 2 (`nestedPlays`) between frames, also once the inner fades of 0 and 1 ended while the outer ones run (one faded-out row), then with nearest frames. 'levels': levels
 * 0, 1 and 2 in one scene, the level 2 records grown across texture rows and storage chunks. 'clock': advancing `animationTime` only moves the poses and uploads no record. 'growth': records kept
 * across texture rows and storage chunks, new play on a new ID. 'lod': baked distance levels. 'shared': two meshes with
 * different geometries sharing one bake. 'clips': a clip added to the bake after the first draw replaces its texture, and its
 * frames reach the bounds. 'blend': held blends between clips and from the bind pose, then a weight change. 'disposed': a
 * disposed bake drawn again recreates its texture. 'half': a half-float bake at frames, between frames and through a fade, against
 * the poses the CPU reconstructs from the rounded frames (unit tests certify those against the nearest halves of mixer frames).
 */
export async function bakedProbe(kind: SkinBackend, variant: BakedVariant): Promise<BakedResult> {
  return withHarness(kind, false, async (harness) => {
    const resources = new Resources();
    const bakes: SkeletalAnimationBake[] = [];
    try {
      const result: BakedResult = { backend: harness.backend, mismatches: [], coverage: [], recordUploads: 0 };
      const camera = variant === 'lod' ? lodCamera() : camera2D();
      const compare = async (scene: Scene, expected: Scene): Promise<void> => {
        const actual = await harness.render(scene, camera);
        const pixels = await harness.render(expected, camera);
        result.mismatches.push(mismatches(actual, pixels));
        result.coverage.push(covered(pixels));
      };

      const rig = createRig();
      const geometry = stripGeometry(resources);
      const material = resources.add(new MeshBasicMaterial({ color: 0xffffff }));
      const bake = createBake(rig.skeleton, rig.armature, CLIPS, variant === 'half' ? 'half' : 'full');
      bakes.push(bake);
      const test: BakedCase = { variant, resources, result, rig, geometry, material, bake, compare };
      await (ownMeshCases[variant] ?? playedCase)(test);
      return result;
    } finally {
      for (const bake of bakes) bake.dispose();
      resources.dispose();
    }
  });
}

/** One run of {@link bakedProbe}: `compare` renders a scene and its expected scene and records the result. */
interface BakedCase {
  readonly variant: BakedVariant;
  readonly resources: Resources;
  readonly result: BakedResult;
  readonly rig: Rig;
  readonly geometry: BoxGeometry;
  readonly material: MeshBasicMaterial;
  readonly bake: SkeletalAnimationBake;
  readonly compare: (scene: Scene, expected: Scene) => Promise<void>;
}

/** A variant played by one mesh under a transformed parent (untransformed for 'growth'). */
interface PlayedCase extends BakedCase {
  readonly mesh: InstancedMesh2;
  readonly scene: Scene;
}

function lodCamera(): PerspectiveCamera {
  const camera = new PerspectiveCamera(60, 1, 0.1, 50);
  camera.position.set(0, 0, 4);
  camera.updateMatrixWorld();
  return camera;
}

async function sharedCase({ resources, rig, geometry, material, bake, compare }: BakedCase): Promise<void> {
  const wide = stripGeometry(resources, 0.5);
  const red = resources.add(new MeshBasicMaterial({ color: 0xff0000 }));
  const meshes = [geometry, wide].map((source, index) => {
    const mesh = resources.mesh(new InstancedMesh2(source, index === 0 ? material : red, { capacity: 1 }));
    mesh.addInstances(1, (instance) => instance.position.x = index === 0 ? -1 : 1);
    mesh.initSkeleton(rig.skeleton);
    mesh.setAnimationBake(bake);
    mesh.playAnimationAt(0, index, 0.5, 1, LoopOnce);
    return mesh;
  });
  await compare(sceneOf(...meshes), sceneOf(...meshes.map((mesh, index) => reference(mesh, 0, clipPose(CLIPS[index], 0.5)))));
}

async function levelsCase({ resources, rig, geometry, material, bake, compare }: BakedCase): Promise<void> {
  const meshes = ([0, 1, 2] as const).map((level) => {
    const count = level === 2 ? 3 : 1;
    const mesh = resources.mesh(new InstancedMesh2(geometry, material, { capacity: count }));
    mesh.addInstances(count, (instance, id) => instance.position.x = id === 0 ? level - 1.5 : 20);
    mesh.initSkeleton(rig.skeleton);
    mesh.setAnimationBake(bake, level);
    return mesh;
  });
  meshes[0].playAnimationAt(0, 1, 0.5, 1, LoopOnce);
  meshes[1].animationTime = 1;
  meshes[1].playAnimationAt(0, 0, 0.25, 1, LoopOnce);
  meshes[1].playAnimationAt(0, 1, 0.25, 1, LoopOnce, 0.5);
  meshes[1].animationTime = 1.25;
  nestedPlays(meshes[2]);
  meshes[2].resizeCapacity(130);
  meshes[2].addInstances(127, (instance, id) => instance.position.x = id === 129 ? 1.5 : 20);
  meshes[2].playAnimationAt(129, 0, 0.25, 1, LoopRepeat);
  meshes[2].animationTime = 1.375;
  const expected = sceneOf(
    reference(meshes[0], 0, clipPose(REACH, 0.5)),
    reference(meshes[1], 0, lerpPoses(clipPose(WAVE, 0.5), clipPose(REACH, 0.5), 0.5)),
    reference(meshes[2], 0, nestedReference(0, 1.375, false)),
    reference(meshes[2], 129, bakedPose(WAVE, 0.375))
  );
  await compare(sceneOf(...meshes), expected);
}

async function lodCase({ resources, rig, geometry, bake, compare }: BakedCase): Promise<void> {
  const red = resources.add(new MeshBasicMaterial({ color: 0xff0000 }));
  const green = resources.add(new MeshBasicMaterial({ color: 0x00ff00 }));
  const levelGeometry = stripGeometry(resources, 0.5);
  const mesh = resources.mesh(new InstancedMesh2(geometry, red, { capacity: 3 }));
  mesh.addInstances(2, (instance, id) => instance.position.set(id === 0 ? -0.8 : 3, 0, id === 0 ? 0 : -8));
  mesh.addLOD(levelGeometry, green, 6);
  mesh.initSkeleton(rig.skeleton);
  mesh.setAnimationBake(bake);
  mesh.playAnimationAt(0, 0, 0.75, 1, LoopOnce);
  mesh.playAnimationAt(1, 1, 0.25, 1, LoopOnce);
  const expected = (): Scene => sceneOf(
    reference(mesh, 0, clipPose(WAVE, 0.75), geometry, red),
    reference(mesh, 1, clipPose(REACH, 0.25), levelGeometry, green)
  );
  await compare(sceneOf(mesh), expected());
  await compare(sceneOf(mesh), expected());
}

function crossFadeLevel(variant: BakedVariant): 0 | 1 | 2 {
  if (variant === 'nested') return 2;
  return variant === 'crossfade' || variant === 'blend' || variant === 'half' ? 1 : 0;
}

async function playedCase(test: BakedCase): Promise<void> {
  const { variant, resources, rig, geometry, material, bake } = test;
  const grown = variant === 'growth';
  const parent = new Group();
  if (!grown) {
    parent.position.set(0.1, -0.2, 0);
    parent.rotation.z = 0.15;
    parent.scale.set(0.9, 1.1, 1);
  }
  const mesh = resources.mesh(new InstancedMesh2(geometry, material, { capacity: grown ? 1 : 3 }));
  parent.add(mesh);
  mesh.addInstances(grown ? 1 : 3, (instance, id) => instance.position.set(X[id], 0, 0));
  const detached = variant === 'detached';
  mesh.initSkeleton(rig.skeleton, true, detached ? new Matrix4().makeRotationZ(0.3).setPosition(0.2, 0.1, 0) : undefined);
  mesh.setAnimationBake(bake, crossFadeLevel(variant));
  parent.updateMatrixWorld(true);
  await (playedCases[variant] ?? timedCase)({ ...test, mesh, scene: sceneOf(parent) });
}

async function growthCase({ compare, mesh, scene }: PlayedCase): Promise<void> {
  mesh.playAnimationAt(0, 0, 0.5, 1, LoopOnce);
  for (const capacity of [2, 3, 17, 65]) {
    mesh.resizeCapacity(capacity);
    await compare(scene, sceneOf(reference(mesh, 0, clipPose(WAVE, 0.5))));
  }
  mesh.addInstances(69, (instance, id) => instance.position.set(id === 69 ? X[2] : 20, 0, 0));
  mesh.playAnimationAt(69, 1, 0.75, 1, LoopOnce);
  await compare(scene, sceneOf(reference(mesh, 0, clipPose(WAVE, 0.5)), reference(mesh, 69, clipPose(REACH, 0.75))));
}

async function mixedCase({ rig, compare, mesh, scene }: PlayedCase): Promise<void> {
  mesh.playAnimationAt(0, 1, 0.5, 1, LoopOnce);
  rig.chain[1].rotation.z = -0.7;
  rig.chain[2].rotation.z = 0.4;
  mesh.expandSkinBoundingBox();
  mesh.setBonesAt(1);
  const captured = createRig();
  captured.chain[1].rotation.z = -0.7;
  captured.chain[2].rotation.z = 0.4;
  captured.armature.updateMatrixWorld(true);
  captured.skeleton.update();
  await compare(scene, sceneOf(
    reference(mesh, 0, clipPose(REACH, 0.5)), reference(mesh, 1, (captured.skeleton.boneMatrices as Float32Array).slice()), reference(mesh, 2, identityPose())
  ));
}

async function clipsCase({ rig, bake, compare, mesh, scene }: PlayedCase): Promise<void> {
  mesh.playAnimationAt(0, 0, 0.5, 1, LoopOnce);
  await compare(scene, sceneOf(reference(mesh, 0, clipPose(WAVE, 0.5)), reference(mesh, 1, identityPose()), reference(mesh, 2, identityPose())));
  const nod = bake.addClip(NOD, FPS, rig.armature);
  mesh.playAnimationAt(1, nod, 0.75, 1, LoopOnce);
  await compare(scene, sceneOf(reference(mesh, 0, clipPose(WAVE, 0.5)), reference(mesh, 1, clipPose(NOD, 0.75)), reference(mesh, 2, identityPose())));
}

async function blendCase({ compare, mesh, scene }: PlayedCase): Promise<void> {
  mesh.playAnimationAt(0, 0, 0.25, 1, LoopOnce);
  mesh.blendAnimationAt(0, 1, 0.5, 0.5, 1, LoopOnce);
  mesh.playAnimationAt(1, 1, 0.75, 1, LoopOnce);
  mesh.blendAnimationAt(1, 0, 0.25, 0.5, 1, LoopOnce);
  mesh.blendAnimationAt(2, 1, 0.5, 0.75, 1, LoopOnce);
  await compare(scene, sceneOf(
    reference(mesh, 0, lerpPoses(clipPose(WAVE, 0.25), clipPose(REACH, 0.5), 0.5)),
    reference(mesh, 1, lerpPoses(clipPose(REACH, 0.75), clipPose(WAVE, 0.5), 0.25)),
    reference(mesh, 2, lerpPoses(identityPose(), clipPose(REACH, 0.75), 0.5))
  ));
  mesh.setAnimationBlendWeightAt(1, 0.75);
  await compare(scene, sceneOf(
    reference(mesh, 0, lerpPoses(clipPose(WAVE, 0.25), clipPose(REACH, 0.5), 0.5)),
    reference(mesh, 1, lerpPoses(clipPose(REACH, 0.75), clipPose(WAVE, 0.5), 0.75)),
    reference(mesh, 2, lerpPoses(identityPose(), clipPose(REACH, 0.75), 0.5))
  ));
}

async function halfCase({ rig, compare, mesh, scene }: PlayedCase): Promise<void> {
  mesh.playAnimationAt(0, 0, 0.25, 1, LoopOnce);
  mesh.playAnimationAt(1, 1, 0.3, 1, LoopOnce);
  mesh.playAnimationAt(2, 0, 0.5, 1, LoopOnce);
  mesh.playAnimationAt(2, 1, 0.1, 1, LoopOnce, 0.5);
  mesh.animationTime = 0.2;
  const expected = (): Scene => sceneOf(...[0, 1, 2].map((id) => reference(mesh, id, mesh.getBoneMatricesAt(id, new Float32Array(rig.skeleton.bones.length * 16)))));
  await compare(scene, expected());
  mesh.animationTime = 0.35;
  await compare(scene, expected());
}

async function disposedCase({ bake, compare, mesh, scene }: PlayedCase): Promise<void> {
  for (let id = 0; id < 3; id++) mesh.playAnimationAt(id, id % 2, 0.25 * (id + 1), 1, LoopOnce);
  const expected = (): Scene => sceneOf(...[0, 1, 2].map((id) => reference(mesh, id, clipPose(CLIPS[id % 2], 0.25 * (id + 1)))));
  await compare(scene, expected());
  bake.dispose();
  await compare(scene, expected());
}

async function crossFadeCase({ compare, mesh, scene }: PlayedCase): Promise<void> {
  mesh.animationTime = 1;
  mesh.playAnimationAt(0, 0, 0, 1, LoopRepeat);
  mesh.playAnimationAt(0, 1, 0.25, 1, LoopOnce, 0.5);
  mesh.playAnimationAt(1, 0, 0.5, 1, LoopOnce);
  mesh.stopAnimationAt(1, 0.5);
  mesh.playAnimationAt(2, 1, 0.75, 1, LoopOnce);
  mesh.animationTime = 1.25;
  await compare(scene, sceneOf(
    reference(mesh, 0, lerpPoses(clipPose(WAVE, 0.25), clipPose(REACH, 0.5), 0.5)),
    reference(mesh, 1, lerpPoses(clipPose(WAVE, 0.75), identityPose(), 0.5)),
    reference(mesh, 2, clipPose(REACH, 1))
  ));
  mesh.animationTime = 1.625;
  await compare(scene, sceneOf(reference(mesh, 0, bakedPose(REACH, 0.875)), reference(mesh, 1, identityPose()), reference(mesh, 2, clipPose(REACH, 1))));
}

async function nestedCase({ compare, mesh, scene }: PlayedCase): Promise<void> {
  nestedPlays(mesh);
  const nested = (time: number, nearest: boolean): Scene => sceneOf(...[0, 1, 2].map((id) => reference(mesh, id, nestedReference(id, time, nearest))));
  mesh.animationTime = 1.375;
  await compare(scene, nested(1.375, false));
  mesh.animationTime = 1.5625;
  await compare(scene, nested(1.5625, false));
  mesh.interpolateFrames = false;
  mesh.animationTime = 1.4375;
  await compare(scene, nested(1.4375, true));
}

/** Plays of {@link PLAYS} at two clock values; 'clock' then advances only the clock and counts record uploads. */
async function timedCase({ variant, result, compare, mesh, scene }: PlayedCase): Promise<void> {
  mesh.animationTime = 2;
  for (let id = 0; id < 3; id++) mesh.playAnimationAt(id, PLAYS[id].clip, PLAYS[id].time, PLAYS[id].speed, PLAYS[id].loop);
  const expected = (elapsed: number): Scene => sceneOf(...PLAYS.map((play, id) => reference(mesh, id, bakedPose(CLIPS[play.clip], clipTime(play, elapsed)))));
  const times = variant === 'interpolated' ? [0.125, 0.875] : [0, 0.25];
  for (const elapsed of times) {
    mesh.animationTime = 2 + elapsed;
    await compare(scene, expected(elapsed));
    if (variant === 'clock' && elapsed === times[0]) {
      const records = (mesh as unknown as RecordState)._animationBuffer;
      const uploaded = records === null ? -1 : records.uploadedVersion;
      mesh.animationTime = 2.5;
      await compare(scene, expected(0.5));
      result.recordUploads = records === null || records.uploadedVersion !== uploaded ? 1 : 0;
      return;
    }
  }
}
/**
 * Lit normals of baked instances: the strip bends toward the camera, lit by a directional light. Tolerance 2/255 per channel, as
 * for captured poses: normals reach the light through different float32 matrix chains.
 */
export async function bakedNormalsProbe(kind: SkinBackend): Promise<ComparisonResult> {
  return withHarness(kind, false, async (harness) => {
    const resources = new Resources();
    const rig = createRig();
    const bake = createBake(rig.skeleton, rig.armature, [NOD]);
    try {
      const geometry = stripGeometry(resources, 0.6);
      const material = resources.add(new MeshLambertMaterial({ color: 0xffffff }));
      const mesh = resources.mesh(new InstancedMesh2(geometry, material, { capacity: 2 }));
      mesh.addInstances(2, (instance, id) => instance.position.x = id === 0 ? -0.8 : 0.8);
      mesh.initSkeleton(rig.skeleton);
      mesh.setAnimationBake(bake);
      mesh.playAnimationAt(0, 0, 0.5, 1, LoopOnce);
      mesh.playAnimationAt(1, 0, 1, 1, LoopOnce);
      const light = (): DirectionalLight => {
        const source = resources.add(new DirectionalLight(0xffffff, 2));
        source.position.set(0.3, 1, 1);
        return source;
      };
      const camera = camera2D();
      const actual = await harness.render(sceneOf(mesh, light()), camera);
      const expected = await harness.render(sceneOf(reference(mesh, 0, clipPose(NOD, 0.5)), reference(mesh, 1, clipPose(NOD, 1)), light()), camera);
      return { backend: harness.backend, mismatches: [mismatches(actual, expected, 2)], coverage: [covered(expected)] };
    } finally {
      bake.dispose();
      resources.dispose();
    }
  });
}

export type BakedShadowLight = 'directional' | 'spot' | 'point';

/**
 * Baked casters compared with SkinnedMesh casters in the same frames; with `shadowLevel`, a baked shadow LOD level casts. With
 * `nearestShadowLevel`, clip times fall between frames: the visible owner interpolates, the shadow level casts the nearest frames.
 */
export async function bakedShadowProbe(kind: SkinBackend, light: BakedShadowLight, shadowLevel = false, nearestShadowLevel = false): Promise<ComparisonResult> {
  return withHarness(kind, true, async (harness) => {
    const resources = new Resources();
    const rig = createRig();
    const bake = createBake(rig.skeleton, rig.armature, CLIPS);
    try {
      const geometry = stripGeometry(resources, 0.2);
      const levelGeometry = stripGeometry(resources, 0.5);
      const material = resources.add(new MeshLambertMaterial({ color: 0x000000, emissive: 0xffffff, shadowSide: DoubleSide }));
      const invisible = resources.add(new MeshBasicMaterial({ colorWrite: false, depthWrite: false, shadowSide: DoubleSide }));
      const groundGeometry = resources.add(new PlaneGeometry(8, 8));
      const groundMaterial = resources.add(new MeshLambertMaterial({ color: 0xffffff }));
      const mesh = resources.mesh(new InstancedMesh2(geometry, material, { capacity: 3, useDistanceForLOD: false }));
      mesh.castShadow = true;
      mesh.addInstances(3, (instance, id) => instance.position.set(X[id] * 0.6, 0, -0.5));
      if (shadowLevel) mesh.addShadowLOD(levelGeometry, undefined, 0, { interpolateFrames: !nearestShadowLevel });
      mesh.initSkeleton(rig.skeleton);
      mesh.setAnimationBake(bake);
      const plays: Array<[number, number]> = nearestShadowLevel ? [[0, 0.5625], [1, 0.9375], [0, 0.3125]] : [[0, 0.5], [1, 1], [0, 0.25]];
      const poses = plays.map(([clip, time]) => bakedPose(CLIPS[clip], time));
      const casterPoses = nearestShadowLevel ? [clipPose(WAVE, 0.5), clipPose(REACH, 1), clipPose(WAVE, 0.25)] : poses;
      plays.forEach(([clip, time], id) => {
        mesh.playAnimationAt(id, clip, time, 1, LoopOnce);
      });

      const build = (casters: Object3D[]): Scene => {
        const scene = sceneOf(...casters);
        const ground = new Mesh(groundGeometry, groundMaterial);
        ground.position.z = -1.5;
        ground.receiveShadow = true;
        scene.add(ground, new AmbientLight(0xffffff, 0.2));
        let source: DirectionalLight | SpotLight | PointLight;
        if (light === 'directional') {
          source = resources.add(new DirectionalLight(0xffffff, 2));
          source.position.set(0.6, 0.3, 3);
          const shadowCamera = source.shadow.camera;
          shadowCamera.left = -3;
          shadowCamera.right = 3;
          shadowCamera.top = 3;
          shadowCamera.bottom = -3;
          shadowCamera.near = 0.1;
          shadowCamera.far = 10;
          shadowCamera.updateProjectionMatrix();
        } else if (light === 'spot') {
          source = resources.add(new SpotLight(0xffffff, 8, 10, Math.PI / 3, 0, 0));
          source.position.set(-0.4, 0.2, 2);
          source.shadow.camera.near = 0.1;
        } else {
          source = resources.add(new PointLight(0xffffff, 4, 10, 0));
          source.position.set(0, 0, -0.9);
          source.shadow.camera.near = 0.05;
        }
        source.castShadow = true;
        source.shadow.mapSize.set(128, 128);
        scene.add(source);
        if (light !== 'point') scene.add((source as DirectionalLight | SpotLight).target);
        return scene;
      };

      const camera = camera2D();
      const actual = await harness.render(build([mesh]), camera);
      const casters = poses.flatMap((pose, id) => {
        const visible = reference(mesh, id, pose, geometry, material);
        if (!shadowLevel) return [visible];
        visible.castShadow = false;
        const caster = reference(mesh, id, casterPoses[id], levelGeometry, invisible);
        caster.castShadow = true;
        return [visible, caster];
      });
      const expected = await harness.render(build(casters), camera);
      return { backend: harness.backend, mismatches: [mismatches(actual, expected)], coverage: [covered(expected)] };
    } finally {
      bake.dispose();
      resources.dispose();
    }
  });
}

export interface AllFeaturesResult {
  backend: string;
  /** Device validation errors and console errors raised while rendering. */
  errors: string[];
  /** Non-black pixels of the output. */
  coverage: number;
}

/**
 * Node renderers: every per-instance input at once in one vertex stage (colors, vertex per-instance uniforms, morph weights,
 * captured poses, baked playback with crossfade, previous matrices for a velocity MRT). On native WebGPU this is the largest
 * set of storage bindings a draw can use.
 */
export async function allFeaturesProbe(kind: Exclude<SkinBackend, 'webgl'>): Promise<AllFeaturesResult> {
  const renderer = new WebGPURenderer({ forceWebGL: kind === 'fallback', antialias: false });
  renderer.debug.onShaderError = shaderError;
  const resources = new Resources();
  const target = new WebGLRenderTarget(32, 32, { count: 2, type: FloatType });
  target.textures[0].name = 'output';
  target.textures[1].name = 'velocity';
  const camera = new OrthographicCamera(-2, 2, 2, -2, 0.1, 10);
  camera.position.z = 5;
  const errors: string[] = [];
  const error = console.error;
  console.error = (...data: unknown[]): void => {
    errors.push(data.map(String).join(' '));
    error(...data);
  };
  const rig = createRig();
  const bake = createBake(rig.skeleton, rig.armature, CLIPS);
  try {
    if (renderer instanceof WebGPURenderer) await renderer.init();
    prepareInstancedRenderer(renderer);
    const backend = (renderer as unknown as { backend: { isWebGPUBackend?: boolean; device?: GPUDevice } }).backend;
    backend.device?.addEventListener('uncapturederror', (event) => errors.push(event.error.message));
    renderer.setSize(32, 32);
    renderer.setRenderTarget(target);
    renderer.setMRT(mrt({ output, velocity }));

    const geometry = stripGeometry(resources);
    geometry.morphAttributes.position = [new Float32BufferAttribute(new Float32Array(geometry.getAttribute('position').count * 3).fill(0.05), 3)];
    const material = resources.add(new MeshBasicNodeMaterial({ color: 0xffffff }));
    material.positionNode = positionLocal.add(vec3(instancedUniform('offset', 'float'), 0, 0));
    const mesh = resources.mesh(new InstancedMesh2(geometry, material, { capacity: 3 }));
    mesh.addInstances(3, (instance, id) => instance.position.x = X[id]);
    const { offset } = mesh.initUniformsPerInstance({ vertex: { offset: 'float' } });
    const morph = new Mesh(geometry);
    morph.morphTargetInfluences = [0.5];
    for (let id = 0; id < 3; id++) {
      mesh.setColorAt(id, [0xff0000, 0x00ff00, 0x0000ff][id]);
      mesh.setUniformAt(id, offset, 0.1 * id);
      mesh.setMorphAt(id, morph);
    }
    mesh.initSkeleton(rig.skeleton);
    rig.chain[1].rotation.z = 0.5;
    mesh.setBonesAt(0);
    mesh.setAnimationBake(bake, 1);
    mesh.playAnimationAt(1, 0, 0.5, 1, LoopRepeat);
    mesh.playAnimationAt(2, 0, 0, 1, LoopRepeat);
    mesh.playAnimationAt(2, 1, 0, 1, LoopRepeat, 0.5);
    mesh.animationTime = 0.25;
    const scene = sceneOf(mesh);
    await renderer.compileAsync(scene, camera);
    renderer.render(scene, camera);
    mesh.animationTime = 0.5;
    renderer.render(scene, camera);
    const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 32, 32, 0) as Float32Array;
    let coverage = 0;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 0.05 || pixels[i + 1] > 0.05 || pixels[i + 2] > 0.05) coverage++;
    return { backend: backend.device === undefined ? 'fallback' : 'webgpu', errors, coverage };
  } finally {
    console.error = error;
    bake.dispose();
    resources.dispose();
    uninstallInstancedRenderer();
    renderer.setMRT(null);
    renderer.setRenderTarget(null);
    target.dispose();
    await renderer.dispose();
  }
}
