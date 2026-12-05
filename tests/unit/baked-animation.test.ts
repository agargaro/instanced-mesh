import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AnimationClip, AnimationMixer, Bone, Box3, BoxGeometry, DataUtils, FloatType, Group, HalfFloatType, LoopOnce, LoopPingPong,
  LoopRepeat, Matrix4,
  BufferAttribute, MeshBasicMaterial, OrthographicCamera, Quaternion, QuaternionKeyframeTrack, Raycaster, Skeleton, SkinnedMesh, Vector3, VectorKeyframeTrack
} from 'three';
import type { AnimationActionLoopStyles, BufferGeometry, Material } from 'three';
import { InstancedMesh2, SkeletalAnimationBake, uninstallInstancedRenderer } from '../../src/index.js';
import type { TemporaryEntity } from '../../src/index.js';
import type { InstancedMesh2Params } from '../../src/index.js';
import type { InstanceBuffer } from '../../src/core/InstanceBuffer.js';
import { prepareBufferContext } from '../helpers/prepareBufferContext.js';
import { expectListed, listedIds } from '../helpers/changeList.js';
import {
  createRig, createSkinnedGeometry, expectBoxClose, expectClose as expectCloseTo, expectContains, expectSkinSphereHits, expectSpheresContain, identityPose, poseAt, poseSkeleton,
  skinnedVertices, snapshotBones
} from '../helpers/skinning.js';
import type { Rig } from '../helpers/skinning.js';

const TOLERANCE = 1e-4;
const meshes: InstancedMesh2[] = [];
const resources: Array<BufferGeometry | Material | SkeletalAnimationBake> = [];

beforeEach(prepareBufferContext);
afterEach(() => {
  for (const mesh of meshes) {
    for (const object of mesh.LODInfo?.objects ?? [mesh]) {
      object._adapter.dispose();
      object._indexBuffer.adapter.dispose();
    }
    mesh._matrixBuffer.adapter.dispose();
    mesh._colorBuffer?.adapter.dispose();
    mesh._boneBuffer?.adapter.dispose();
    mesh._animationBuffer?.adapter.dispose();
  }
  for (const resource of resources) resource.dispose();
  meshes.length = 0;
  resources.length = 0;
  vi.restoreAllMocks();
  uninstallInstancedRenderer();
});

/** Box strip from y = -1 to 1 blending root/mid on the lower half and mid/tip on the upper half. */
function skinnedGeometry(width = 0.2): BoxGeometry {
  const geometry = createSkinnedGeometry(createRig(), width);
  resources.push(geometry);
  return geometry;
}

function expectClose(actual: ArrayLike<number>, expected: ArrayLike<number>, tolerance = TOLERANCE): void {
  expectCloseTo(actual, expected, tolerance);
}

function material(): MeshBasicMaterial {
  const result = new MeshBasicMaterial();
  resources.push(result);
  return result;
}

function create(geometry: BufferGeometry, options: InstancedMesh2Params = {}, count = 0): InstancedMesh2 {
  const mesh = new InstancedMesh2(geometry, material(), { capacity: 4, ...options });
  meshes.push(mesh);
  if (count > 0) mesh.addInstances(count);
  return mesh;
}

function bake(skeleton: Skeleton): SkeletalAnimationBake {
  const result = new SkeletalAnimationBake(skeleton);
  resources.push(result);
  return result;
}

function records(mesh: InstancedMesh2): InstanceBuffer {
  const buffer = mesh._animationBuffer;
  if (buffer === null) throw new Error('Missing animation records');
  return buffer;
}

/** Mid bends by 2 rad about z over 1 s; tip rotates about x. */
function bendClip(): AnimationClip {
  return new AnimationClip('bend', 1, [
    new QuaternionKeyframeTrack('mid.quaternion', [0, 1], [...new Quaternion().toArray(), ...new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 2).toArray()]),
    new QuaternionKeyframeTrack('tip.quaternion', [0, 0.5, 1], [
      ...new Quaternion().toArray(), ...new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 0.8).toArray(), ...new Quaternion().toArray()
    ])
  ]);
}

/** Tip moves out of the bind bounds over 0.6 s; root scales nonuniformly and negatively. */
function stretchClip(): AnimationClip {
  return new AnimationClip('stretch', 0.6, [
    new VectorKeyframeTrack('tip.position', [0, 0.6], [0, 1, 0, 3, 4, 0]),
    new VectorKeyframeTrack('root.scale', [0, 0.6], [1, 1, 1, -1.2, 0.7, 1.5])
  ]);
}

/**
 * `Skeleton.boneMatrices` of `clip` at `time` on a dedicated rig driven alone by an AnimationMixer (clamped at the end);
 * `setup` poses the rig first, as bones the clip does not animate keep their values.
 */
function mixerPose(clip: AnimationClip, time: number, transformedArmature = false, setup: (rig: Rig) => void = () => undefined): Float32Array {
  const rig = createRig([0, 1, 2], transformedArmature);
  setup(rig);
  const mixer = new AnimationMixer(rig.armature);
  const action = mixer.clipAction(clip);
  action.setLoop(LoopOnce, 1);
  action.clampWhenFinished = true;
  action.play();
  mixer.setTime(time);
  rig.armature.updateMatrixWorld(true);
  rig.skeleton.update();
  return (rig.skeleton.boneMatrices as Float32Array).slice();
}

function lerpPoses(a: ArrayLike<number>, b: ArrayLike<number>, t: number): Float32Array {
  const result = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) result[i] = a[i] * (1 - t) + b[i] * t;
  return result;
}

/** Frame count and spacing declared by the contract: `max(2, round(duration · fps) + 1)` frames over `[0, duration]`. */
function frameCountOf(duration: number, fps: number): number {
  return Math.max(2, Math.round(duration * fps) + 1);
}

/**
 * Independent float64 reference of baked playback: clip time from the play call, loop style applied on the clip time, then
 * linear interpolation of the two nearest mixer poses at the uniformly spaced frame times.
 */
function referencePose(clip: AnimationClip, fps: number, clipTime: number, loop: AnimationActionLoopStyles, transformedArmature = false): Float32Array {
  const duration = clip.duration;
  const frames = frameCountOf(duration, fps);
  let time = clipTime;
  if (duration === 0) time = 0;
  else if (loop === LoopOnce) time = Math.min(Math.max(time, 0), duration);
  else if (loop === LoopRepeat) time = ((time % duration) + duration) % duration;
  else {
    const period = 2 * duration;
    const phase = ((time % period) + period) % period;
    time = duration - Math.abs(phase - duration);
  }
  const position = duration === 0 ? 0 : time / duration * (frames - 1);
  const first = Math.min(Math.floor(position), frames - 2);
  const step = duration / (frames - 1);
  return lerpPoses(mixerPose(clip, first * step, transformedArmature), mixerPose(clip, (first + 1) * step, transformedArmature), position - first);
}

/** A skinned mesh with `count` instances and a bake of the bend (fps 4) and stretch (fps 10) clips, set with `crossFade`. */
function baked(crossFade: 0 | 1 | 2 = 0, count = 3, options: InstancedMesh2Params = {}, bindMatrix?: Matrix4): { mesh: InstancedMesh2; rig: Rig; library: SkeletalAnimationBake; geometry: BufferGeometry } {
  const rig = createRig();
  const geometry = skinnedGeometry();
  const mesh = create(geometry, options, count);
  mesh.initSkeleton(rig.skeleton, true, bindMatrix);
  const library = bake(rig.skeleton);
  library.addClip(bendClip(), 4, rig.armature);
  library.addClip(stretchClip(), 10, rig.armature);
  mesh.setAnimationBake(library, crossFade);
  return { mesh, rig, library, geometry };
}

describe('SkeletalAnimationBake', () => {
  it('samples clips at uniformly spaced frames equal to mixer poses, restoring the bones', () => {
    const rig = createRig();
    const setup = (target: Rig): void => {
      target.mid.rotation.z = 0.3;
      target.tip.position.x = 0.2;
      target.root.scale.set(1, 1.5, 1);
    };
    setup(rig);
    const before = snapshotBones(rig);
    const library = bake(rig.skeleton);
    expect(library.skeleton).toBe(rig.skeleton);
    expect(library.clipCount).toBe(0);
    const bend = bendClip();
    const stretch = stretchClip();
    expect(library.addClip(bend, 4, rig.armature)).toBe(0);
    expect(library.addClip(stretch, 4, rig.armature)).toBe(1);
    expect(snapshotBones(rig)).toEqual(before);
    expect(library.clipCount).toBe(2);
    expect(library.getClipDuration(0)).toBe(1);
    expect(library.getClipDuration(1)).toBeCloseTo(0.6, 6);
    expect(library.getClipFrameCount(0)).toBe(5);
    expect(library.getClipFrameCount(1)).toBe(frameCountOf(0.6, 4));
    expect(library.frameCount).toBe(5 + frameCountOf(0.6, 4));

    const mesh = create(skinnedGeometry(), {}, 1);
    mesh.initSkeleton(rig.skeleton);
    mesh.setAnimationBake(library);
    for (const [clip, index] of [[bend, 0], [stretch, 1]] as Array<[AnimationClip, number]>) {
      const frames = library.getClipFrameCount(index);
      const step = clip.duration / (frames - 1);
      for (let k = 0; k < frames; k++) {
        mesh.animationTime = 0;
        mesh.playAnimationAt(0, index, k * step, 1, LoopOnce);
        expectClose(poseAt(mesh, 0), mixerPose(clip, k * step, false, setup));
      }
    }
  });

  it('bakes a clip of zero duration as two equal frames', () => {
    const rig = createRig();
    const still = new AnimationClip('still', 0, [new VectorKeyframeTrack('mid.position', [0], [0.5, 1, 0])]);
    const library = bake(rig.skeleton);
    expect(library.addClip(still)).toBe(0);
    expect(library.getClipFrameCount(0)).toBe(2);
    const mesh = create(skinnedGeometry(), {}, 1);
    mesh.initSkeleton(rig.skeleton);
    mesh.setAnimationBake(library);
    mesh.playAnimationAt(0, 0, 0, 1, LoopRepeat);
    mesh.animationTime = 3.7;
    expectClose(poseAt(mesh, 0), mixerPose(still, 0));
    expect(mesh.getAnimationTimeAt(0)).toBe(0);
  });

  it('adds frames in the Skeleton.boneMatrices layout and stores them in a 2048-wide float texture', () => {
    const rig = createRig();
    const library = bake(rig.skeleton);
    const frames = new Float32Array(16 * 3 * 3 + 5);
    const poses = [mixerPose(bendClip(), 0.1), mixerPose(stretchClip(), 0.4), mixerPose(bendClip(), 0.9)];
    for (let k = 0; k < 3; k++) frames.set(poses[k], 5 + k * 48);
    expect(library.addFrames(frames.subarray(5), 3, 2)).toBe(0);
    expect(library.getClipDuration(0)).toBe(2);
    const texture = library.texture;
    expect(texture.image.width).toBe(2048);
    expect(texture.image.height).toBe(1);
    const data = texture.image.data as Float32Array;
    for (let k = 0; k < 3; k++) {
      for (let bone = 0; bone < 3; bone++) {
        const m = poses[k].subarray(bone * 16, bone * 16 + 16);
        const o = (k * 3 + bone) * 12;
        expect(Array.from(data.subarray(o, o + 12))).toEqual(Array.from(new Float32Array([m[0], m[4], m[8], m[12], m[1], m[5], m[9], m[13], m[2], m[6], m[10], m[14]])));
      }
    }

    const mesh = create(skinnedGeometry(), {}, 1);
    mesh.initSkeleton(rig.skeleton);
    mesh.setAnimationBake(library);
    mesh.playAnimationAt(0, 0, 1, 1, LoopOnce);
    expectClose(poseAt(mesh, 0), poses[1]);
    mesh.playAnimationAt(0, 0, 1.5, 1, LoopOnce);
    expectClose(poseAt(mesh, 0), lerpPoses(poses[1], poses[2], 0.5));
  });

  it('replaces its texture when clips are added and disposes the previous one', () => {
    const rig = createRig();
    const library = bake(rig.skeleton);
    library.addClip(bendClip());
    const first = library.texture;
    const disposed = vi.fn();
    first.addEventListener('dispose', disposed);
    const height = first.image.height;
    library.addClip(stretchClip(), 2000, rig.armature);
    expect(library.texture).not.toBe(first);
    expect(disposed).toHaveBeenCalledTimes(1);
    expect(library.texture.image.height).toBe(Math.ceil(library.frameCount * 9 / 2048));
    expect(library.texture.image.height).toBeGreaterThan(height);
    const current = vi.fn();
    library.texture.addEventListener('dispose', current);
    library.dispose();
    expect(current).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid clips, frames and sizes beyond the texture limit, leaving state intact', () => {
    const rig = createRig();
    const library = bake(rig.skeleton);
    library.addClip(bendClip());
    const texture = library.texture;
    for (const fps of [0, -1, Number.NaN, Infinity]) expect(() => library.addClip(bendClip(), fps, rig.armature)).toThrow(RangeError);
    expect(() => library.addFrames(identityPose(), 1, 1)).toThrow(RangeError);
    expect(() => library.addFrames(identityPose(), 2.5, 1)).toThrow(RangeError);
    expect(() => library.addFrames(new Float32Array(16 * 3 * 2), 2, -1)).toThrow(RangeError);
    expect(() => library.addFrames(new Float32Array(16 * 3 * 2), 2, Number.NaN)).toThrow(RangeError);
    expect(() => library.addFrames(new Float32Array(16 * 3 * 2 - 1), 2, 1)).toThrow(RangeError);
    expect(() => library.addFrames(new Float32Array(16), 2048 * 2048, 1)).toThrow(/texture/);
    expect(() => library.getClipDuration(1)).toThrow(RangeError);
    expect(() => library.getClipFrameCount(-1)).toThrow(RangeError);
    expect(library.clipCount).toBe(1);
    expect(library.texture).toBe(texture);
    expect(() => new SkeletalAnimationBake(new Skeleton([]))).toThrow(RangeError);
  });
});

describe('animation bake setup', () => {
  it('starts without bake, at time 0, with no record storage', () => {
    const rig = createRig();
    const mesh = create(skinnedGeometry(), {}, 1);
    mesh.initSkeleton(rig.skeleton);
    expect(mesh.animationBake).toBeNull();
    expect(mesh.animationCrossFade).toBe(0);
    expect(mesh.animationTime).toBe(0);
    expect(mesh.animationsBuffer).toBeNull();
  });

  it('rejects bakes without skeleton, on LOD levels and with another bone count', () => {
    const rig = createRig();
    const library = bake(rig.skeleton);
    library.addClip(bendClip());
    const mesh = create(skinnedGeometry(), {}, 1);
    expect(() => {
      mesh.setAnimationBake(library);
    }).toThrow(/initSkeleton/);
    mesh.addLOD(skinnedGeometry(0.1), material(), 10);
    mesh.initSkeleton(rig.skeleton);
    const level = (mesh.LODInfo as NonNullable<typeof mesh.LODInfo>).objects[1];
    expect(() => {
      level.setAnimationBake(library);
    }).toThrow(Error);
    const other = new Skeleton([new Bone(), new Bone()]);
    const mismatched = bake(other);
    expect(() => {
      mesh.setAnimationBake(mismatched);
    }).toThrow(Error);
    expect(mesh.animationBake).toBeNull();
  });

  it('accepts a bake of another skeleton with the same bone count', () => {
    const rig = createRig();
    const twin = createRig();
    const library = bake(twin.skeleton);
    library.addClip(bendClip(), 4, twin.armature);
    const mesh = create(skinnedGeometry(), {}, 1);
    mesh.initSkeleton(rig.skeleton);
    mesh.setAnimationBake(library);
    mesh.playAnimationAt(0, 0, 0.5, 1, LoopOnce);
    expectClose(poseAt(mesh, 0), mixerPose(bendClip(), 0.5));
  });

  it('invalidates shaders of the owner and its levels when the bake or the crossfade setting changes', () => {
    const rig = createRig();
    const mesh = create(skinnedGeometry(), {}, 2);
    mesh.addLOD(skinnedGeometry(0.1), material(), 10);
    mesh.initSkeleton(rig.skeleton);
    const library = bake(rig.skeleton);
    library.addClip(bendClip());
    const objects = (mesh.LODInfo as NonNullable<typeof mesh.LODInfo>).objects;
    const spies = objects.map((object) => vi.spyOn(object._adapter, 'invalidateShader'));
    mesh.setAnimationBake(library);
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
    for (const object of objects) expect(object.animationsBuffer).toBe(mesh.animationsBuffer);
    mesh.setAnimationBake(library);
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
    mesh.setAnimationBake(library, 1);
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(2);
    expect(mesh.animationCrossFade).toBe(1);
    mesh.setAnimationBake(library, 2);
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(3);
    expect(mesh.animationCrossFade).toBe(2);
    for (const object of objects) expect(object.animationCrossFade).toBe(2);
    mesh.setAnimationBake(null);
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(4);
    expect(mesh.animationCrossFade).toBe(0);
    expect(mesh.animationBake).toBeNull();
    expect(mesh.animationsBuffer).toBeNull();
    for (const object of objects) expect(object.animationsBuffer).toBeNull();
  });

  it('invalidates only the shaders of the mesh whose interpolateFrames changes, keeping interpolated poses on the CPU', () => {
    const { mesh, rig } = baked(0, 2);
    mesh.addLOD(skinnedGeometry(0.1), material(), 10);
    mesh.addShadowLOD(skinnedGeometry(0.05), 5);
    const objects = (mesh.LODInfo as NonNullable<typeof mesh.LODInfo>).objects;
    const spies = objects.map((object) => vi.spyOn(object._adapter, 'invalidateShader'));
    mesh.playAnimationAt(0, 0, 0.3, 1, LoopOnce);
    const interpolated = referencePose(bendClip(), 4, 0.3, LoopOnce);
    expectClose(poseAt(mesh, 0), interpolated);

    objects[1].interpolateFrames = false;
    expect(spies.map((spy) => spy.mock.calls.length)).toEqual([0, 1, 0]);
    objects[1].interpolateFrames = false;
    objects[2].interpolateFrames = true;
    expect(spies.map((spy) => spy.mock.calls.length)).toEqual([0, 1, 0]);
    mesh.interpolateFrames = false;
    expect(spies.map((spy) => spy.mock.calls.length)).toEqual([1, 1, 0]);
    expect(objects.map((object) => object.interpolateFrames)).toEqual([false, false, true]);
    expectClose(poseAt(mesh, 0), interpolated);
    expectClose(objects[1].getBoneMatricesAt(0, new Float32Array(rig.skeleton.bones.length * 16)), interpolated);
  });

  it('allocates 4, 12 and 16 floats per instance for crossfade levels 0, 1 and 2, keeping the playing clip when the level changes', () => {
    const { mesh } = baked(0, 3);
    expect(records(mesh).itemSize).toBe(4);
    mesh.playAnimationAt(1, 1, 0.2, 1, LoopOnce);
    const before = poseAt(mesh, 1);
    for (const [level, itemSize] of [[1, 12], [2, 16], [1, 12], [0, 4], [2, 16], [0, 4]] as const) {
      mesh.setAnimationBake(mesh.animationBake, level);
      expect(records(mesh).itemSize).toBe(itemSize);
      expect(mesh.animationCrossFade).toBe(level);
      expect(mesh.getAnimationClipAt(1)).toBe(1);
      expectClose(poseAt(mesh, 1), before);
    }
  });

  it('clears running fades and keeps the current clip when the same bake changes crossfade level', () => {
    for (const [from, to] of [[2, 1], [1, 2], [2, 0]] as const) {
      const { mesh } = baked(from, 1);
      mesh.playAnimationAt(0, 0, 0, 1, LoopRepeat);
      mesh.animationTime = 1;
      mesh.playAnimationAt(0, 1, 0, 1, LoopRepeat, 1);
      mesh.animationTime = 1.25;
      if (from === 2) mesh.playAnimationAt(0, 0, 0.5, 1, LoopRepeat, 1);
      mesh.animationTime = 1.5;
      mesh.setAnimationBake(mesh.animationBake, to);
      const current = from === 2 ? referencePose(bendClip(), 4, 0.75, LoopRepeat) : referencePose(stretchClip(), 10, 0.5, LoopRepeat);
      expectClose(poseAt(mesh, 0), current);
    }
  });

  it('rejects crossfade levels other than 0, 1 and 2, leaving bake and records intact', () => {
    const { mesh, library, rig } = baked(2, 1);
    mesh.playAnimationAt(0, 1, 0.2, 1, LoopOnce);
    const buffer = mesh.animationsBuffer;
    const values = Array.from(records(mesh).array);
    const fresh = create(skinnedGeometry(), {}, 1);
    fresh.initSkeleton(rig.skeleton);
    for (const value of [true, false, 3, -1, 1.5, Number.NaN, '1', null]) {
      expect(() => {
        mesh.setAnimationBake(library, value as unknown as 0);
      }).toThrow(RangeError);
      expect(() => {
        fresh.setAnimationBake(library, value as unknown as 0);
      }).toThrow(RangeError);
    }
    expect(mesh.animationsBuffer).toBe(buffer);
    expect(mesh.animationCrossFade).toBe(2);
    expect(Array.from(records(mesh).array)).toEqual(values);
    expect(fresh.animationBake).toBeNull();
    expect(fresh.animationsBuffer).toBeNull();
    expect(() => {
      fresh.setAnimationBake(null, 3 as unknown as 0);
    }).toThrow(RangeError);
  });

  it('resets every record for another bake and removes the bake when initSkeleton changes skeleton', () => {
    const { mesh, rig } = baked(0, 2);
    mesh.playAnimationAt(0, 1);
    const other = bake(rig.skeleton);
    other.addClip(stretchClip());
    mesh.setAnimationBake(other);
    expect(mesh.getAnimationClipAt(0)).toBe(-1);
    mesh.playAnimationAt(0, 0);
    mesh.initSkeleton(createRig().skeleton);
    expect(mesh.animationBake).toBeNull();
    expect(mesh.animationsBuffer).toBeNull();
    expectClose(poseAt(mesh, 0), identityPose());
  });

  it('never disposes a bake shared by meshes', () => {
    const { mesh, library } = baked();
    const other = create(mesh.geometry, {}, 1);
    other.initSkeleton(mesh.skeleton as Skeleton);
    other.setAnimationBake(library);
    const disposed = vi.fn();
    library.texture.addEventListener('dispose', disposed);
    mesh.setAnimationBake(null);
    mesh.dispose();
    expect(disposed).not.toHaveBeenCalled();
    other.playAnimationAt(0, 0, 0.5, 1, LoopOnce);
    expectClose(poseAt(other, 0), mixerPose(bendClip(), 0.5));
  });
});

describe('baked playback', () => {
  const loops: Array<[string, AnimationActionLoopStyles]> = [['once', LoopOnce], ['repeat', LoopRepeat], ['ping-pong', LoopPingPong]];

  it.each(loops)('reconstructs poses like the reference for %s', (_name, loop) => {
    const { mesh } = baked(0, 4);
    const bend = bendClip();
    const stretch = stretchClip();
    mesh.animationTime = 10;
    mesh.playAnimationAt(0, 0, 0, 1, loop);
    mesh.playAnimationAt(1, 0, 0.3, -0.75, loop);
    mesh.playAnimationAt(2, 1, 0.1, 2.5, loop);
    mesh.playAnimationAt(3, 1, 0.45, 0, loop);
    const starts: Array<[AnimationClip, number, number, number]> = [[bend, 4, 0, 1], [bend, 4, 0.3, -0.75], [stretch, 10, 0.1, 2.5], [stretch, 10, 0.45, 0]];
    for (const time of [10, 10.125, 10.25, 10.6, 11, 11.0625, 12.75, 9.5, 13.3]) {
      mesh.animationTime = time;
      for (let id = 0; id < 4; id++) {
        const [clip, fps, offset, speed] = starts[id];
        const clipTime = offset + (time - 10) * speed;
        expectClose(poseAt(mesh, id), referencePose(clip, fps, clipTime, loop));
        const expectedTime = referenceClipTime(clip.duration, clipTime, loop);
        expect(mesh.getAnimationTimeAt(id)).toBeCloseTo(expectedTime, 4);
        expect(mesh.getAnimationClipAt(id)).toBe(id < 2 ? 0 : 1);
      }
    }
  });

  it('keeps the clip time when the speed changes', () => {
    const { mesh } = baked(0, 1);
    mesh.animationTime = 2;
    mesh.playAnimationAt(0, 0, 0.1, 1, LoopPingPong);
    mesh.animationTime = 3.3;
    const time = mesh.getAnimationTimeAt(0);
    const pose = poseAt(mesh, 0);
    mesh.setAnimationSpeedAt(0, -2);
    expect(mesh.getAnimationTimeAt(0)).toBeCloseTo(time, 4);
    expectClose(poseAt(mesh, 0), pose);
    mesh.animationTime = 3.4;
    expect(time).toBeCloseTo(referenceClipTime(1, 1.4, LoopPingPong), 4);
    expect(mesh.getAnimationTimeAt(0)).toBeCloseTo(referenceClipTime(1, 1.4 - 0.2, LoopPingPong), 4);
  });

  it.each([['once', LoopOnce], ['repeat', LoopRepeat]] as Array<[string, AnimationActionLoopStyles]>)('keeps the shown frame when the speed changes (%s)', (_name, loop) => {
    const { mesh } = baked(0, 1);
    mesh.playAnimationAt(0, 1, 0.1, 1, loop);
    mesh.animationTime = 1.35;
    const pose = poseAt(mesh, 0);
    const time = mesh.getAnimationTimeAt(0);
    mesh.setAnimationSpeedAt(0, -0.5);
    expectClose(poseAt(mesh, 0), pose);
    mesh.animationTime = 1.55;
    expect(mesh.getAnimationTimeAt(0)).toBeCloseTo(referenceClipTime(0.6, time - 0.1, loop), 4);
  });

  it('ignores speed changes of instances without playback and holds clips of zero duration', () => {
    const { mesh, library } = baked(0, 2);
    const before = Array.from(records(mesh).array.subarray(0, 8));
    mesh.setAnimationSpeedAt(1, 3);
    expect(Array.from(records(mesh).array.subarray(0, 8))).toEqual(before);
    const still = library.addClip(new AnimationClip('still', 0, [new VectorKeyframeTrack('mid.position', [0], [0.4, 1, 0])]));
    mesh.playAnimationAt(0, still);
    mesh.setAnimationSpeedAt(0, 2);
    mesh.animationTime = 7;
    expectClose(poseAt(mesh, 0), mixerPose(new AnimationClip('still', 0, [new VectorKeyframeTrack('mid.position', [0], [0.4, 1, 0])]), 0));
  });

  it('returns to the captured or bind pose when stopped or when a pose is written', () => {
    const { mesh, rig } = baked(0, 3);
    for (let id = 0; id < 3; id++) mesh.playAnimationAt(id, 1, 0.3);
    mesh.stopAnimationAt(0);
    expect(mesh.getAnimationClipAt(0)).toBe(-1);
    expect(mesh.getAnimationTimeAt(0)).toBe(0);
    expectClose(poseAt(mesh, 0), identityPose());
    rig.mid.rotation.z = 0.7;
    mesh.setBonesAt(1);
    expect(mesh.getAnimationClipAt(1)).toBe(-1);
    const captured = poseAt(mesh, 1);
    mesh.setBoneMatricesAt(2, captured);
    expect(mesh.getAnimationClipAt(2)).toBe(-1);
    mesh.playAnimationAt(1, 0, 0.5, 1, LoopOnce);
    mesh.stopAnimationAt(1);
    expectClose(poseAt(mesh, 1), captured);
  });

  it('copies captured poses and playback with copyBonesAt', () => {
    const { mesh, rig } = baked(0, 3);
    mesh.playAnimationAt(0, 1, 0.2, 1.5, LoopRepeat);
    mesh.copyBonesAt(1, 0);
    expect(mesh.getAnimationClipAt(1)).toBe(1);
    mesh.animationTime = 0.7;
    expectClose(poseAt(mesh, 1), poseAt(mesh, 0));
    rig.tip.position.x = 0.4;
    mesh.setBonesAt(2);
    mesh.copyBonesAt(1, 2);
    expect(mesh.getAnimationClipAt(1)).toBe(-1);
    expectClose(poseAt(mesh, 1), poseAt(mesh, 2));
  });

  it('places objects on baked bones with getBoneMatrixAt', () => {
    const { mesh } = baked(0, 1);
    mesh.playAnimationAt(0, 0, 0.75, 1, LoopOnce);
    const rig = createRig();
    const mixer = new AnimationMixer(rig.armature);
    const action = mixer.clipAction(bendClip());
    action.setLoop(LoopOnce, 1);
    action.play();
    mixer.setTime(0.75);
    rig.armature.updateMatrixWorld(true);
    expectClose(mesh.getBoneMatrixAt(0, 2, new Matrix4()).elements, rig.tip.matrixWorld.elements);
  });

  it('rejects playback without bake, on levels and with invalid arguments, leaving records intact', () => {
    const rig = createRig();
    const plain = create(skinnedGeometry(), { createEntityArray: true }, 1);
    plain.initSkeleton(rig.skeleton);
    const withoutBake: Array<() => unknown> = [
      () => { plain.playAnimationAt(0, 0); },
      () => { plain.setAnimationSpeedAt(0, 1); },
      () => { plain.stopAnimationAt(0); },
      () => plain.getAnimationClipAt(0),
      () => plain.getAnimationTimeAt(0),
      () => { (plain.instances as NonNullable<typeof plain.instances>)[0].playAnimation(0); },
      () => { (plain.instances as NonNullable<typeof plain.instances>)[0].stopAnimation(); }
    ];
    for (const call of withoutBake) expect(call).toThrow(/setAnimationBake/);

    const { mesh } = baked(0, 1);
    mesh.playAnimationAt(0, 1, 0.2, 2, LoopPingPong);
    const before = Array.from(records(mesh).array.subarray(0, 4));
    const invalid: Array<() => void> = [
      () => { mesh.playAnimationAt(0, 2); },
      () => { mesh.playAnimationAt(0, -1); },
      () => { mesh.playAnimationAt(0, 0.5); },
      () => { mesh.playAnimationAt(0, 0, Number.NaN); },
      () => { mesh.playAnimationAt(0, 0, 0, Infinity); },
      () => { mesh.playAnimationAt(0, 0, 0, 1, 1234 as AnimationActionLoopStyles); },
      () => { mesh.playAnimationAt(0, 0, 0, 1, LoopRepeat, -1); },
      () => { mesh.setAnimationSpeedAt(0, Number.NaN); },
      () => { mesh.stopAnimationAt(0, Number.NaN); }
    ];
    for (const call of invalid) expect(call).toThrow(RangeError);
    expect(() => {
      mesh.playAnimationAt(0, 0, 0, 1, LoopRepeat, 0.5);
    }).toThrow(/crossFade/);
    expect(() => {
      mesh.stopAnimationAt(0, 0.5);
    }).toThrow(/crossFade/);
    expect(Array.from(records(mesh).array.subarray(0, 4))).toEqual(before);

    mesh.addLOD(skinnedGeometry(0.1), material(), 10);
    const level = (mesh.LODInfo as NonNullable<typeof mesh.LODInfo>).objects[1];
    expect(() => {
      level.playAnimationAt(0, 0);
    }).toThrow(Error);
  });

  it('plays and stops through entities, with and without the entity array', () => {
    for (const createEntityArray of [false, true]) {
      const { mesh } = baked(0, 2, { createEntityArray });
      if (createEntityArray) {
        const instances = mesh.instances as NonNullable<typeof mesh.instances>;
        instances[1].playAnimation(1, 0.2, 1, LoopOnce);
        expect(mesh.getAnimationClipAt(1)).toBe(1);
        instances[1].stopAnimation();
      } else {
        mesh.updateInstances((instance) => {
          instance.playAnimation(0, 0.5, 1, LoopOnce);
        });
        expect(mesh.getAnimationClipAt(0)).toBe(0);
        expect(mesh.getAnimationClipAt(1)).toBe(0);
        mesh.updateInstances((instance) => {
          instance.stopAnimation();
        });
      }
      expect(mesh.getAnimationClipAt(1)).toBe(-1);
    }
  });
});

describe('baked crossfades', () => {
  it('blends from the previous clip over the fade, as the reference', () => {
    const { mesh } = baked(1, 1);
    const bend = bendClip();
    const stretch = stretchClip();
    mesh.animationTime = 5;
    mesh.playAnimationAt(0, 0, 0.2, 1, LoopRepeat);
    mesh.animationTime = 5.4;
    mesh.playAnimationAt(0, 1, 0, 1, LoopOnce, 0.5);
    for (const [time, weight] of [[5.4, 0], [5.525, 0.25], [5.65, 0.5], [5.9, 1], [6.5, 1]]) {
      mesh.animationTime = time;
      const from = referencePose(bend, 4, 0.2 + (time - 5), LoopRepeat);
      const to = referencePose(stretch, 10, time - 5.4, LoopOnce);
      expectClose(poseAt(mesh, 0), lerpPoses(from, to, weight));
      expect(mesh.getAnimationClipAt(0)).toBe(1);
    }
  });

  it('fades from and to the captured pose', () => {
    const { mesh, rig } = baked(1, 1);
    rig.mid.rotation.z = -0.6;
    mesh.setBonesAt(0);
    const captured = poseAt(mesh, 0);
    mesh.animationTime = 1;
    mesh.playAnimationAt(0, 0, 0, 1, LoopOnce, 1);
    mesh.animationTime = 1.5;
    expectClose(poseAt(mesh, 0), lerpPoses(captured, referencePose(bendClip(), 4, 0.5, LoopOnce), 0.5));
    mesh.animationTime = 3;
    mesh.stopAnimationAt(0, 2);
    mesh.animationTime = 3.5;
    expectClose(poseAt(mesh, 0), lerpPoses(referencePose(bendClip(), 4, 2, LoopOnce), captured, 0.25));
    mesh.animationTime = 5;
    expectClose(poseAt(mesh, 0), captured);
    expect(mesh.getAnimationClipAt(0)).toBe(-1);
  });

  it('starts a new fade from the current clip when a fade is interrupted', () => {
    const { mesh } = baked(1, 1);
    mesh.playAnimationAt(0, 0, 0, 1, LoopRepeat);
    mesh.animationTime = 1;
    mesh.playAnimationAt(0, 1, 0, 1, LoopRepeat, 1);
    mesh.animationTime = 1.5;
    mesh.playAnimationAt(0, 0, 0.25, 1, LoopRepeat, 1);
    mesh.animationTime = 1.75;
    const from = referencePose(stretchClip(), 10, 0.75, LoopRepeat);
    const to = referencePose(bendClip(), 4, 0.5, LoopRepeat);
    expectClose(poseAt(mesh, 0), lerpPoses(from, to, 0.25));
  });

  it('plays without fading when the duration is zero', () => {
    const { mesh } = baked(1, 1);
    mesh.playAnimationAt(0, 0, 0, 1, LoopRepeat);
    mesh.playAnimationAt(0, 1, 0.3, 1, LoopOnce, 0);
    expectClose(poseAt(mesh, 0), referencePose(stretchClip(), 10, 0.3, LoopOnce));
  });
});

/** Reference of crossfade level 2: `current · wo + (1 - wo) · (previous · wi + oldest · (1 - wi))`. */
function nestedPose(oldest: ArrayLike<number>, previous: ArrayLike<number>, current: ArrayLike<number>, inner: number, outer: number): Float32Array {
  return lerpPoses(lerpPoses(oldest, previous, inner), current, outer);
}

function ramp(time: number, start: number, duration: number): number {
  return Math.min(Math.max((time - start) / duration, 0), 1);
}

function maxDifference(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let result = 0;
  for (let i = 0; i < a.length; i++) result = Math.max(result, Math.abs(a[i] - b[i]));
  return result;
}

describe('nested crossfades (level 2)', () => {
  /** A → B over [1, 2] interrupted at 1.25 by A again from clip time 0.5 over [1.25, 2.25]: two clips, three rows. */
  function interrupted(): { mesh: InstancedMesh2; rig: Rig; geometry: BufferGeometry } {
    const result = baked(2, 2);
    const mesh = result.mesh;
    mesh.playAnimationAt(0, 0, 0, 1, LoopRepeat);
    mesh.animationTime = 1;
    mesh.playAnimationAt(0, 1, 0, 1, LoopRepeat, 1);
    mesh.animationTime = 1.25;
    return result;
  }

  function expectedInterrupted(time: number): Float32Array {
    const oldest = referencePose(bendClip(), 4, time, LoopRepeat);
    const previous = referencePose(stretchClip(), 10, time - 1, LoopRepeat);
    const current = referencePose(bendClip(), 4, 0.5 + time - 1.25, LoopRepeat);
    return nestedPose(oldest, previous, current, ramp(time, 1, 1), ramp(time, 1.25, 1));
  }

  it('keeps the shown pose when a fade is interrupted (A → B → A with two clips) and completes both fades on their own schedules', () => {
    const { mesh, geometry } = interrupted();
    const before = poseAt(mesh, 0);
    expectClose(before, lerpPoses(referencePose(bendClip(), 4, 1.25, LoopRepeat), referencePose(stretchClip(), 10, 0.25, LoopRepeat), 0.25));
    mesh.playAnimationAt(0, 0, 0.5, 1, LoopRepeat, 1);
    expectClose(poseAt(mesh, 0), before);
    for (const time of [1.25, 1.5, 1.8, 2, 2.1, 2.25, 3]) {
      mesh.animationTime = time;
      expectClose(poseAt(mesh, 0), expectedInterrupted(time));
      expect(mesh.getAnimationClipAt(0)).toBe(0);
      expectContains(mesh.skinBoundingBox, skinnedVertices(geometry, poseAt(mesh, 0)));
    }
    expectClose(poseAt(mesh, 0), referencePose(bendClip(), 4, 2.25, LoopRepeat));
  });

  it('reconstructs single bones of a nested fade equal to the whole pose', () => {
    const { mesh, rig } = interrupted();
    mesh.playAnimationAt(0, 0, 0.5, 1, LoopRepeat, 1);
    mesh.animationTime = 1.6;
    const pose = expectedInterrupted(1.6);
    expectClose(poseAt(mesh, 0), pose);
    const inverse = new Matrix4();
    for (let bone = 0; bone < 3; bone++) {
      const expected = new Matrix4().fromArray(pose, bone * 16).multiply(inverse.copy(rig.skeleton.boneInverses[bone]).invert()).premultiply(mesh.bindMatrixInverse);
      expectClose(mesh.getBoneMatrixAt(0, bone, new Matrix4()).elements, expected.elements);
    }
  });

  it('nests fades to and from the captured pose', () => {
    const { mesh, rig } = baked(2, 1);
    rig.mid.rotation.z = -0.6;
    mesh.setBonesAt(0);
    const captured = poseAt(mesh, 0);
    mesh.animationTime = 1;
    mesh.playAnimationAt(0, 0, 0, 1, LoopOnce, 1);
    mesh.animationTime = 1.5;
    const before = poseAt(mesh, 0);
    mesh.stopAnimationAt(0, 1);
    expectClose(poseAt(mesh, 0), before);
    for (const time of [1.5, 1.75, 2.2, 2.5]) {
      mesh.animationTime = time;
      const clip = referencePose(bendClip(), 4, time - 1, LoopOnce);
      expectClose(poseAt(mesh, 0), nestedPose(captured, clip, captured, ramp(time, 1, 1), ramp(time, 1.5, 1)));
    }
    expect(mesh.getAnimationClipAt(0)).toBe(-1);
  });

  it('clears both fades with a zero duration, after which a fade starts from the current clip alone', () => {
    const { mesh } = interrupted();
    mesh.playAnimationAt(0, 0, 0.5, 1, LoopRepeat, 1);
    mesh.animationTime = 1.5;
    mesh.playAnimationAt(0, 1, 0.1, 1, LoopRepeat, 0);
    expectClose(poseAt(mesh, 0), referencePose(stretchClip(), 10, 0.1, LoopRepeat));
    mesh.animationTime = 1.7;
    mesh.playAnimationAt(0, 0, 0, 1, LoopOnce, 0.4);
    mesh.animationTime = 1.8;
    expectClose(poseAt(mesh, 0), lerpPoses(referencePose(stretchClip(), 10, 0.4, LoopRepeat), referencePose(bendClip(), 4, 0.1, LoopOnce), 0.25));
  });

  it.each([[1.4, 'oldest'], [1.7, 'previous']] as const)(
    'drops the weaker faded-out clip when both fades run (interrupted at %s, keeps the %s clip)', (interruption, kept) => {
      const { mesh } = baked(2, 1);
      const a = (time: number): Float32Array => referencePose(bendClip(), 4, time, LoopRepeat);
      const b = (time: number): Float32Array => referencePose(stretchClip(), 10, time - 1, LoopRepeat);
      const c = (time: number): Float32Array => referencePose(bendClip(), 4, 0.3 + time - 1.2, LoopRepeat);
      const d = (time: number): Float32Array => referencePose(stretchClip(), 10, 0.1 + time - interruption, LoopOnce);
      mesh.playAnimationAt(0, 0, 0, 1, LoopRepeat);
      mesh.animationTime = 1;
      mesh.playAnimationAt(0, 1, 0, 1, LoopRepeat, 1);
      mesh.animationTime = 1.2;
      mesh.playAnimationAt(0, 0, 0.3, 1, LoopRepeat, 1);
      mesh.animationTime = interruption;
      const before = poseAt(mesh, 0);
      expectClose(before, nestedPose(a(interruption), b(interruption), c(interruption), ramp(interruption, 1, 1), ramp(interruption, 1.2, 1)));
      mesh.playAnimationAt(0, 1, 0.1, 1, LoopOnce, 1);
      const inner = ramp(interruption, 1, 1);
      const outer = ramp(interruption, 1.2, 1);
      const bound = 0.5 * (1 - outer) * maxDifference(a(interruption), b(interruption));
      expect(maxDifference(poseAt(mesh, 0), before)).toBeLessThanOrEqual(bound + TOLERANCE);
      expect(kept === 'previous').toBe(inner >= 0.5);
      for (const time of [interruption, interruption + 0.3, 2.2, interruption + 1, 3]) {
        mesh.animationTime = time;
        const faded = kept === 'previous' ? b(time) : a(time);
        expectClose(poseAt(mesh, 0), nestedPose(faded, c(time), d(time), ramp(time, 1.2, 1), ramp(time, interruption, 1)));
      }
    }
  );

  it('replaces running fades with a held blend, whose weight changes keep a nested fade running', () => {
    const { mesh } = interrupted();
    mesh.playAnimationAt(0, 0, 0.5, 1, LoopRepeat, 1);
    mesh.animationTime = 1.5;
    mesh.setAnimationBlendWeightAt(0, 0.4);
    for (const time of [1.5, 1.8, 2.5]) {
      mesh.animationTime = time;
      const oldest = referencePose(bendClip(), 4, time, LoopRepeat);
      const previous = referencePose(stretchClip(), 10, time - 1, LoopRepeat);
      const current = referencePose(bendClip(), 4, 0.5 + time - 1.25, LoopRepeat);
      expectClose(poseAt(mesh, 0), nestedPose(oldest, previous, current, ramp(time, 1, 1), 0.6));
    }
    mesh.blendAnimationAt(0, 1, 0.3, 0.2, 1, LoopRepeat);
    const blended = (time: number): Float32Array => lerpPoses(
      referencePose(bendClip(), 4, 0.5 + time - 1.25, LoopRepeat), referencePose(stretchClip(), 10, 0.2 + time - 2.5, LoopRepeat), 0.3
    );
    expectClose(poseAt(mesh, 0), blended(2.5));
    mesh.animationTime = 2.7;
    expectClose(poseAt(mesh, 0), blended(2.7));
    const before = poseAt(mesh, 0);
    mesh.playAnimationAt(0, 1, 0, 1, LoopOnce, 1);
    expectClose(poseAt(mesh, 0), before);
    mesh.animationTime = 3.2;
    expectClose(poseAt(mesh, 0), lerpPoses(blended(3.2), referencePose(stretchClip(), 10, 0.5, LoopOnce), 0.5));
  });

  it('copies, grows and shares nested records, marking only the changed record', () => {
    const { mesh } = interrupted();
    mesh.playAnimationAt(0, 0, 0.5, 1, LoopRepeat, 1);
    mesh.animationTime = 1.5;
    mesh.copyBonesAt(1, 0);
    expectClose(poseAt(mesh, 1), expectedInterrupted(1.5));
    mesh.resizeCapacity(70);
    expectClose(poseAt(mesh, 0), expectedInterrupted(1.5));
    mesh.addInstances(1);
    expect(mesh.getAnimationClipAt(2)).toBe(-1);
    expectClose(poseAt(mesh, 2), identityPose());
    mesh.addLOD(skinnedGeometry(0.1), material(), 10);
    const level = (mesh.LODInfo as NonNullable<typeof mesh.LODInfo>).objects[1];
    expect(level.animationsBuffer).toBe(mesh.animationsBuffer);
    expect(level.animationCrossFade).toBe(2);

    const marked = baked(2, 200, { capacity: 20000 }).mesh;
    const buffer = records(marked);
    buffer.partialUpdate = true;
    marked.playAnimationAt(7, 0);
    marked.playAnimationAt(7, 1, 0, 1, LoopOnce, 0.5);
    const writes = [
      () => {
        marked.playAnimationAt(7, 0, 0.2, 1, LoopOnce, 0.5);
      },
      () => {
        marked.setAnimationBlendWeightAt(7, 0.3);
      }
    ];
    for (const write of writes) {
      const logged = listedIds(buffer);
      const version = buffer.version;
      write();
      expect(buffer.version).toBe(version + 1);
      expectListed(buffer, logged, 7);
    }
  });
});

describe('baked records lifecycle and uploads', () => {
  it('starts new, reused and grown IDs not baked and preserves records across growth', () => {
    for (const crossFade of [0, 1, 2] as const) {
      const { mesh } = baked(crossFade, 1, { capacity: 1 });
      mesh.playAnimationAt(0, 1, 0.3, 1, LoopOnce);
      const pose = poseAt(mesh, 0);
      for (const capacity of [2, 3, 17, 65, 200]) {
        mesh.resizeCapacity(capacity);
        expect(mesh.getAnimationClipAt(0)).toBe(1);
        expectClose(poseAt(mesh, 0), pose);
        expect(mesh.getAnimationClipAt(capacity - 1)).toBe(-1);
      }
      mesh.addInstances(150);
      mesh.playAnimationAt(150, 0);
      mesh.removeInstances(150);
      mesh.addInstances(1);
      expect(mesh.getAnimationClipAt(150)).toBe(-1);
      expectClose(poseAt(mesh, 150), identityPose());
      mesh.resizeCapacity(151);
      expect(mesh.getAnimationClipAt(0)).toBe(1);
    }
  });

  it('marks only the changed record and nothing when the clock advances', () => {
    const { mesh } = baked(1, 200, { capacity: 20000 });
    mesh.computeBVH();
    const move = vi.spyOn(mesh.bvh as NonNullable<typeof mesh.bvh>, 'move');
    const buffer = records(mesh);
    buffer.partialUpdate = true;
    for (const [id, write] of [
      [150, () => { mesh.playAnimationAt(150, 1); }],
      [3, () => { mesh.playAnimationAt(3, 0, 0, 1, LoopRepeat, 0.5); }],
      [3, () => { mesh.setAnimationSpeedAt(3, 2); }],
      [150, () => { mesh.stopAnimationAt(150); }],
      [199, () => { mesh.copyBonesAt(199, 3); }]
    ] as Array<[number, () => void]>) {
      const logged = listedIds(buffer);
      const version = buffer.version;
      write();
      expect(buffer.version).toBe(version + 1);
      expectListed(buffer, logged, id);
    }
    const version = buffer.version;
    mesh.animationTime = 42;
    expect(buffer.version).toBe(version);
    expect(move).not.toHaveBeenCalled();
  });

  it('shares the clock of the owner with its LOD levels', () => {
    const { mesh } = baked(0, 1);
    mesh.addLOD(skinnedGeometry(0.1), material(), 10);
    const level = (mesh.LODInfo as NonNullable<typeof mesh.LODInfo>).objects[1];
    mesh.animationTime = 3.25;
    expect(level.animationTime).toBe(3.25);
    expect(level.animationBake).toBe(mesh.animationBake);
    expect(() => {
      level.animationTime = 1;
    }).toThrow(Error);
  });
});

describe('lazy pose storage', () => {
  it('sizes pose storage on the first captured write without invalidating shaders', () => {
    const rig = createRig();
    const mesh = create(skinnedGeometry(), {}, 2);
    mesh.addLOD(skinnedGeometry(0.1), material(), 10);
    mesh.initSkeleton(rig.skeleton);
    expect(mesh.bonesBuffer).toBeNull();
    expectClose(poseAt(mesh, 1), identityPose());
    expect(mesh.getBoneMatrixAt(1, 1, new Matrix4()).equals(rig.mid.matrixWorld)).toBe(true);
    mesh.copyBonesAt(1, 0);
    expect(mesh.bonesBuffer).toBeNull();
    const objects = (mesh.LODInfo as NonNullable<typeof mesh.LODInfo>).objects;
    const spies = objects.map((object) => vi.spyOn(object._adapter, 'invalidateShader'));
    rig.mid.rotation.z = 0.4;
    mesh.setBonesAt(1);
    expect(mesh.bonesBuffer).not.toBeNull();
    for (const object of objects) expect(object.bonesBuffer).toBe(mesh.bonesBuffer);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expectClose(poseAt(mesh, 0), identityPose());
    mesh.setBonesAt(0);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it('never creates pose storage for a mesh driven only by the bake', () => {
    const { mesh } = baked(1, 3);
    for (let id = 0; id < 3; id++) mesh.playAnimationAt(id, id % 2, 0.1 * id, 1, LoopRepeat, 0.2);
    mesh.animationTime = 0.5;
    mesh.stopAnimationAt(1, 0.25);
    mesh.copyBonesAt(2, 0);
    mesh.resizeCapacity(40);
    expect(mesh.bonesBuffer).toBeNull();
  });
});

describe('baked bounds', () => {
  /** Vertices of `geometry` skinned (pose space) with every pose sampled along every clip, between frames and through fades. */
  function sampledVertices(geometry: BufferGeometry, clips: Array<[AnimationClip, number]>): Vector3[] {
    const result: Vector3[] = [];
    for (const [clip, fps] of clips) {
      for (let t = 0; t <= clip.duration + 1e-9; t += clip.duration / 23) {
        result.push(...skinnedVertices(geometry, referencePose(clip, fps, t, LoopOnce)));
      }
    }
    const [a, b] = clips;
    for (const weight of [0.2, 0.5, 0.9]) {
      result.push(...skinnedVertices(geometry, lerpPoses(referencePose(a[0], a[1], 0.37, LoopOnce), referencePose(b[0], b[1], 0.41, LoopOnce), weight)));
    }
    return result;
  }

  /** Box of the owner geometry skinned with every stored frame of `library`, and the rest pose. */
  function framesBox(geometry: BufferGeometry, library: SkeletalAnimationBake): Box3 {
    const points = skinnedVertices(geometry, identityPose());
    for (let clip = 0; clip < library.clipCount; clip++) {
      const frames = library.getClipFrames(clip);
      for (let f = 0; f < library.getClipFrameCount(clip); f++) points.push(...skinnedVertices(geometry, frames.slice(f * 48, f * 48 + 48)));
    }
    return new Box3().setFromPoints(points);
  }

  it.each([false, true])('contains every baked frame, interpolated pose and fade of the owner geometry (highPrecision=%s)', (highPrecision) => {
    const rig = createRig();
    const geometry = skinnedGeometry();
    const mesh = create(geometry, {}, 1);
    mesh.addLOD(skinnedGeometry(1.5), material(), 10);
    mesh.addShadowLOD(skinnedGeometry(0.1));
    mesh.initSkeleton(rig.skeleton);
    const library = bake(rig.skeleton);
    library.addClip(bendClip(), 4, rig.armature);
    library.addClip(stretchClip(), 10, rig.armature);
    mesh.setAnimationBake(library, 1, highPrecision);
    const clips: Array<[AnimationClip, number]> = [[bendClip(), 4], [stretchClip(), 10]];
    expectContains(mesh.skinBoundingBox, sampledVertices(geometry, clips));
    if (highPrecision) expectBoxClose(mesh.skinBoundingBox, framesBox(geometry, library));
    for (const level of mesh.LODInfo?.objects ?? []) expect(level.skinBoundingBox?.equals(mesh.skinBoundingBox as Box3)).toBe(true);
    mesh.computeSkinBoundingBox();
    expectContains(mesh.skinBoundingBox, sampledVertices(geometry, clips));
    mesh.computeSkinBoundingBoxFromClips([], 30, highPrecision);
    expectContains(mesh.skinBoundingBox, sampledVertices(geometry, clips));
  });

  it('bounds baked frames with per-bone hulls by default: conservative, close to the exact box, without reading the geometry for other bakes', () => {
    const rig = createRig();
    const geometry = skinnedGeometry();
    const exact = create(geometry, {}, 1);
    const hull = create(geometry, {}, 1);
    exact.initSkeleton(rig.skeleton);
    hull.initSkeleton(rig.skeleton);
    const library = bake(rig.skeleton);
    library.addClip(bendClip(), 4, rig.armature);
    library.addClip(stretchClip(), 10, rig.armature);
    exact.setAnimationBake(library, 0, true);
    hull.setAnimationBake(library);
    const exactBox = (exact.skinBoundingBox as Box3).clone();
    const hullBox = (hull.skinBoundingBox as Box3).clone();
    expect(hullBox.clone().expandByScalar(1e-6).containsBox(exactBox)).toBe(true);
    expect(hullBox.getSize(new Vector3()).length()).toBeLessThan(exactBox.getSize(new Vector3()).length() * 1.1);

    const reads = vi.spyOn(geometry.getAttribute('skinWeight'), 'getComponent');
    const other = bake(rig.skeleton);
    other.addClip(new AnimationClip('reach', 1, [new VectorKeyframeTrack('mid.position', [0, 1], [0, 1, 0, 3, 1, 0])]), 2, rig.armature);
    hull.setAnimationBake(other);
    library.addClip(new AnimationClip('up', 1, [new VectorKeyframeTrack('tip.position', [0, 1], [0, 1, 0, 0, 3, 0])]), 2, rig.armature);
    expect(reads).toHaveBeenCalled();
    expectContains(exact.skinBoundingBox, skinnedVertices(geometry, library.getClipFrames(2).slice(48, 96)));
    reads.mockClear();
    hull.setAnimationBake(library);
    expect(reads).not.toHaveBeenCalled();
    expectContains(hull.skinBoundingBox, skinnedVertices(geometry, library.getClipFrames(2).slice(48, 96)));
    hull.computeSkinBoundingBoxFromClips([stretchClip()]);
    expectContains(hull.skinBoundingBox, skinnedVertices(geometry, mixerPose(stretchClip(), 0.6)));

    (geometry.getAttribute('skinWeight') as BufferAttribute).needsUpdate = true;
    reads.mockClear();
    hull.setAnimationBake(other);
    expect(reads).toHaveBeenCalled();
    reads.mockClear();
    hull.setAnimationBake(library);
    expect(reads).not.toHaveBeenCalled();
    hull.initSkeleton(new Skeleton(rig.skeleton.bones, rig.skeleton.boneInverses), true, new Matrix4().makeTranslation(0, 1, 0));
    reads.mockClear();
    hull.setAnimationBake(other);
    expect(reads).toHaveBeenCalled();
    expectContains(hull.skinBoundingBox, skinnedVertices(geometry, other.getClipFrames(0).slice(48, 96), hull.bindMatrix));
  });

  it('recomputes the box when the same bake changes method, and keeps it when only the crossfade changes', () => {
    const rig = createRig();
    const geometry = skinnedGeometry();
    const mesh = create(geometry, {}, 1);
    mesh.initSkeleton(rig.skeleton);
    const library = bake(rig.skeleton);
    library.addClip(bendClip(), 4, rig.armature);
    library.addClip(stretchClip(), 10, rig.armature);
    mesh.setAnimationBake(library);
    rig.mid.position.x = 20;
    mesh.expandSkinBoundingBox();
    rig.mid.position.x = 0;
    const expanded = (mesh.skinBoundingBox as Box3).clone();
    mesh.setAnimationBake(library, 1);
    expect(mesh.skinBoundingBox?.equals(expanded)).toBe(true);
    mesh.setAnimationBake(library, 1, true);
    expectBoxClose(mesh.skinBoundingBox, framesBox(geometry, library));
    expect(mesh.animationCrossFade).toBe(1);
    mesh.setAnimationBake(library, 0, true);
    expectBoxClose(mesh.skinBoundingBox, framesBox(geometry, library));
    library.addClip(new AnimationClip('reach', 1, [new VectorKeyframeTrack('mid.position', [0, 1], [0, 1, 0, 3, 1, 0])]), 2, rig.armature);
    expectBoxClose(mesh.skinBoundingBox, framesBox(geometry, library));
  });

  it('samples clips exactly with highPrecision and conservatively with hulls', () => {
    const rig = createRig();
    const geometry = skinnedGeometry();
    const mesh = create(geometry, {}, 1);
    mesh.initSkeleton(rig.skeleton);
    mesh.computeSkinBoundingBoxFromClips([bendClip(), stretchClip()], 4, true);
    const exact = (mesh.skinBoundingBox as Box3).clone();
    const sampled = [0, 0.25, 0.5, 0.75, 1].flatMap((t) => skinnedVertices(geometry, mixerPose(bendClip(), t)));
    sampled.push(...[0, 0.25, 0.5, 0.6].flatMap((t) => skinnedVertices(geometry, mixerPose(stretchClip(), t))));
    sampled.push(...skinnedVertices(geometry, identityPose()));
    expectBoxClose(exact, new Box3().setFromPoints(sampled));
    mesh.computeSkinBoundingBoxFromClips([bendClip(), stretchClip()], 4);
    expect((mesh.skinBoundingBox as Box3).clone().expandByScalar(1e-6).containsBox(exact)).toBe(true);
  });

  it.each([true, false])('contains the morph ranges with hulls and rebuilds them when a target changes (relative=%s)', (relative) => {
    const rig = createRig();
    const geometry = skinnedGeometry();
    const position = geometry.getAttribute('position');
    const target = new Float32Array(position.count * 3);
    for (let i = 0; i < target.length; i++) target[i] = (relative ? 0 : position.array[i]) + (i % 3 === 0 ? 0.4 : -0.2);
    geometry.morphAttributes.position = [new BufferAttribute(target, 3)];
    geometry.morphTargetsRelative = relative;
    const exact = create(geometry, {}, 1);
    const hull = create(geometry, {}, 1);
    exact.initSkeleton(rig.skeleton);
    hull.initSkeleton(rig.skeleton);
    const library = bake(rig.skeleton);
    library.addClip(stretchClip(), 10, rig.armature);
    exact.setAnimationBake(library, 0, true);
    hull.setAnimationBake(library);
    expect((hull.skinBoundingBox as Box3).clone().expandByScalar(1e-6).containsBox(exact.skinBoundingBox as Box3)).toBe(true);
    const reads = vi.spyOn(geometry.getAttribute('skinWeight'), 'getComponent');
    (geometry.morphAttributes.position[0] as BufferAttribute).needsUpdate = true;
    hull.setAnimationBake(bake(rig.skeleton));
    hull.setAnimationBake(library);
    expect(reads).toHaveBeenCalled();
  });

  it('keeps exact bounds for geometries with negative weights', () => {
    const rig = createRig();
    const geometry = skinnedGeometry();
    const weights = geometry.getAttribute('skinWeight') as BufferAttribute;
    weights.setXY(0, 1.2, -0.2);
    const mesh = create(geometry, {}, 1);
    mesh.initSkeleton(rig.skeleton);
    const library = bake(rig.skeleton);
    library.addClip(stretchClip(), 10, rig.armature);
    mesh.setAnimationBake(library);
    expectBoxClose(mesh.skinBoundingBox, framesBox(geometry, library));
  });

  it('keeps the baked bounds without reading the geometry again when only the crossfade setting changes (highPrecision)', () => {
    const rig = createRig();
    const geometry = skinnedGeometry();
    const mesh = create(geometry, {}, 1);
    mesh.initSkeleton(rig.skeleton);
    const library = bake(rig.skeleton);
    library.addClip(bendClip(), 4, rig.armature);
    mesh.setAnimationBake(library, 0, true);
    const box = (mesh.skinBoundingBox as NonNullable<typeof mesh.skinBoundingBox>).clone();
    const reads = vi.spyOn(geometry.getAttribute('skinWeight'), 'getComponent');
    mesh.setAnimationBake(library, 1, true);
    mesh.setAnimationBake(library, 0, true);
    expect(reads).not.toHaveBeenCalled();
    expect(mesh.skinBoundingBox?.equals(box)).toBe(true);
    mesh.setAnimationBake(bake(rig.skeleton), 0, true);
    expect(reads).not.toHaveBeenCalled();
    const other = bake(rig.skeleton);
    other.addClip(stretchClip(), 10, rig.armature);
    mesh.setAnimationBake(other, 0, true);
    expect(reads).toHaveBeenCalled();
  });

  it('includes frames added to a bake already in use', () => {
    const rig = createRig();
    const geometry = skinnedGeometry();
    const mesh = create(geometry, {}, 1);
    mesh.initSkeleton(rig.skeleton);
    const library = bake(rig.skeleton);
    library.addClip(bendClip(), 4, rig.armature);
    mesh.setAnimationBake(library);
    library.addClip(stretchClip(), 10, rig.armature);
    expectContains(mesh.skinBoundingBox, skinnedVertices(geometry, mixerPose(stretchClip(), 0.6)));
  });

  /** Orthographic camera looking down -z at a 1 x 2 window centered at (x, y). */
  function window(x: number, y = 0.5): OrthographicCamera {
    const camera = new OrthographicCamera(-0.5, 0.5, 1, -1, 0.1, 20);
    camera.position.set(x, y, 5);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    return camera;
  }

  it.each([false, true])('culls baked instances by the baked bounds (BVH=%s)', (bvh) => {
    const rig = createRig();
    const mesh = create(skinnedGeometry(), { capacity: 8 }, 2);
    mesh.initSkeleton(rig.skeleton);
    const library = bake(rig.skeleton);
    library.addClip(new AnimationClip('reach', 1, [new VectorKeyframeTrack('mid.position', [0, 1], [0, 1, 0, 3, 1, 0])]), 2, rig.armature);
    mesh.setAnimationBake(library);
    mesh.updateMatrixWorld();
    mesh.playAnimationAt(1, 0, 1, 1, LoopOnce);
    if (bvh) mesh.computeBVH();
    mesh.performFrustumCulling(window(3));
    expect(Array.from(mesh._indexBuffer.array.subarray(0, mesh.count)).sort()).toEqual([0, 1]);
    mesh.performFrustumCulling(window(-3));
    expect(mesh.count).toBe(0);
  });
});

describe('half-float bakes', () => {
  /** Independent nearest half float: the truncated half and the next one away from zero, the closer kept, ties to the even one. */
  function nearestHalf(value: number): number {
    const truncated = DataUtils.toHalfFloat(value);
    const below = DataUtils.fromHalfFloat(truncated);
    const above = DataUtils.fromHalfFloat(truncated + 1);
    const low = Math.abs(value - below);
    const high = Math.abs(above - value);
    if (low < high || (low === high && (truncated & 1) === 0)) return below;
    return above;
  }

  function halfBake(rig: Rig): SkeletalAnimationBake {
    const result = new SkeletalAnimationBake(rig.skeleton, { precision: 'half' });
    resources.push(result);
    return result;
  }

  it('rounds every frame to the nearest half float and stores them in an RGBA16F texture of half the bytes', () => {
    const rig = createRig();
    const full = bake(rig.skeleton);
    const half = halfBake(rig);
    for (const target of [full, half]) {
      target.addClip(bendClip(), 4, rig.armature);
      target.addClip(stretchClip(), 10, rig.armature);
    }
    expect(full.precision).toBe('full');
    expect(half.precision).toBe('half');
    for (let clip = 0; clip < 2; clip++) {
      const exact = full.getClipFrames(clip);
      const rounded = half.getClipFrames(clip);
      expect(Array.from(rounded)).toEqual(Array.from(exact, (value) => nearestHalf(value)));
    }
    const texture = half.texture;
    expect(texture.type).toBe(HalfFloatType);
    expect(texture.image.data).toBeInstanceOf(Uint16Array);
    const data = texture.image.data as Uint16Array;
    const frames = half.frames;
    for (let i = 0; i < half.frameCount * half.boneCount * 12; i++) expect(DataUtils.fromHalfFloat(data[i])).toBe(frames[i]);
    expect(half.byteLength * 2).toBe(full.byteLength);
    expect(full.texture.type).toBe(FloatType);
  });

  it('rounds ties to even, keeps subnormals and the largest half, and rejects larger values leaving the bake intact', () => {
    const rig = createRig();
    const half = halfBake(rig);
    const pose = identityPose();
    const stored = [0, 1, 2, 4, 5, 6, 8, 9];
    const values = [1 + 2 ** -11, 1 + 3 * 2 ** -11, -(1 + 2 ** -11), 2 ** -20, 3 * 2 ** -25, 65504, -65504, 0.1];
    stored.forEach((index, k) => pose[index] = values[k]);
    half.addFrames(new Float32Array([...pose, ...pose]), 2, 1);
    const frames = half.getClipFrames(0);
    expect(stored.map((index) => frames[index])).toEqual([1, 1 + 2 ** -9, -1, 2 ** -20, 2 ** -23, 65504, -65504, nearestHalf(0.1)]);
    for (const value of [65505, -1e6]) {
      pose[4] = value;
      expect(() => half.addFrames(new Float32Array([...pose, ...pose]), 2, 1)).toThrow(RangeError);
    }
    const root = rig.root;
    const far = new AnimationClip('far', 1, [new VectorKeyframeTrack('root.position', [0, 1], [0, -1, 0, 1e5, 0, 0])]);
    expect(() => half.addClip(far, 2, root)).toThrow(RangeError);
    expect(half.clipCount).toBe(1);
    expect(half.frameCount).toBe(2);
  });

  it('plays, bounds and exports the rounded frames, and restores them with fromData', () => {
    const rig = createRig();
    const half = halfBake(rig);
    half.addClip(bendClip(), 4, rig.armature);
    half.addClip(stretchClip(), 10, rig.armature);
    const geometry = skinnedGeometry();
    const mesh = create(geometry, {}, 1);
    mesh.initSkeleton(rig.skeleton);
    mesh.setAnimationBake(half, 0, true);
    mesh.playAnimationAt(0, 1, 0.13, 1, LoopOnce);
    const frames = half.getClipFrames(1);
    const position = 0.13 * 10;
    const first = Math.floor(position);
    expectClose(poseAt(mesh, 0), lerpPoses(frames.slice(first * 48, first * 48 + 48), frames.slice(first * 48 + 48, first * 48 + 96), position - first), 1e-6);
    for (let f = 0; f < half.getClipFrameCount(1); f++) expectContains(mesh.skinBoundingBox, skinnedVertices(geometry, frames.slice(f * 48, f * 48 + 48)));

    const data = half.toData();
    const restored = SkeletalAnimationBake.fromData(createRig().skeleton, data, { precision: 'half' });
    const widened = SkeletalAnimationBake.fromData(createRig().skeleton, data);
    resources.push(restored, widened);
    expect(restored.precision).toBe('half');
    expect(Array.from(restored.frames.subarray(0, data.frames.length))).toEqual(Array.from(data.frames));
    expect(Array.from(widened.frames.subarray(0, data.frames.length))).toEqual(Array.from(data.frames));
    expect(Array.from(restored.texture.image.data as Uint16Array)).toEqual(Array.from(half.texture.image.data as Uint16Array));
    const full = bake(rig.skeleton);
    full.addClip(stretchClip(), 10, rig.armature);
    const rounded = SkeletalAnimationBake.fromData(createRig().skeleton, full.toData(), { precision: 'half' });
    resources.push(rounded);
    expect(Array.from(rounded.getClipFrames(0))).toEqual(Array.from(full.getClipFrames(0), (value) => nearestHalf(value)));
  });

  it('creates a half-float empty texture, recreates the texture after dispose and rejects other precisions', () => {
    const rig = createRig();
    const half = halfBake(rig);
    expect(half.texture.type).toBe(HalfFloatType);
    expect(bake(rig.skeleton).texture.type).toBe(FloatType);
    half.addClip(bendClip(), 4, rig.armature);
    const first = half.texture;
    half.dispose();
    const second = half.texture;
    expect(second).not.toBe(first);
    expect(Array.from(second.image.data as Uint16Array)).toEqual(Array.from(first.image.data as Uint16Array));
    for (const precision of ['double', ''] as never[]) {
      expect(() => new SkeletalAnimationBake(rig.skeleton, { precision })).toThrow(RangeError);
      expect(() => SkeletalAnimationBake.fromData(rig.skeleton, half.toData(), { precision })).toThrow(RangeError);
    }
  });
});

describe('SkeletalAnimationBake offline data', () => {
  function library(rig: Rig): SkeletalAnimationBake {
    const result = bake(rig.skeleton);
    result.addClip(bendClip(), 4, rig.armature);
    result.addClip(stretchClip(), 10, rig.armature);
    result.addFrames(new Float32Array([...identityPose(), ...identityPose()]), 2, 0, 'still');
    return result;
  }

  it('exports copies of the frames and the clip table, which fromData restores bit for bit', () => {
    const rig = createRig();
    const source = library(rig);
    const data = source.toData();
    expect(data.boneNames).toEqual(rig.skeleton.bones.map((bone) => bone.name));
    expect(data.clips).toEqual([
      { name: 'bend', frameCount: 5, duration: 1 }, { name: 'stretch', frameCount: 7, duration: 0.6 }, { name: 'still', frameCount: 2, duration: 0 }
    ]);
    expect(data.frames.length).toBe(14 * 3 * 12);
    const restored = SkeletalAnimationBake.fromData(createRig().skeleton, data);
    resources.push(restored);
    data.frames.fill(7);
    expect(restored.clipCount).toBe(3);
    expect(restored.frameCount).toBe(14);
    expect(restored.byteLength).toBe(source.byteLength);
    for (let clip = 0; clip < 3; clip++) {
      expect(restored.getClipName(clip)).toBe(source.getClipName(clip));
      expect(restored.getClipDuration(clip)).toBe(source.getClipDuration(clip));
      expect(Array.from(restored.getClipFrames(clip))).toEqual(Array.from(source.getClipFrames(clip)));
    }
    expect(Array.from(restored.texture.image.data as Float32Array)).toEqual(Array.from(source.texture.image.data as Float32Array));
    expect(source.toData().frames).not.toBe(source.toData().frames);
    expect(source.toData().frames[0]).not.toBe(7);
  });

  it('restores playback poses and, with the stored box set first, reads no geometry', () => {
    const rig = createRig();
    const source = library(rig);
    const geometry = skinnedGeometry();
    const original = create(geometry, {}, 1);
    original.initSkeleton(rig.skeleton);
    original.setAnimationBake(source);
    original.playAnimationAt(0, 1, 0.23);
    const twin = createRig();
    const restored = SkeletalAnimationBake.fromData(twin.skeleton, source.toData());
    resources.push(restored);
    const copy = create(geometry, {}, 1);
    copy.initSkeleton(twin.skeleton);
    const reads = vi.spyOn(geometry.getAttribute('skinWeight'), 'getComponent');
    copy.setSkinBoundingBox(original.skinBoundingBox as Box3);
    copy.setAnimationBake(restored);
    copy.playAnimationAt(0, 1, 0.23);
    expect(reads).not.toHaveBeenCalled();
    expect(Array.from(poseAt(copy, 0))).toEqual(Array.from(poseAt(original, 0)));
    expect(copy.skinBoundingBox?.equals(original.skinBoundingBox as Box3)).toBe(true);
  });

  it('rejects data of another rig, inconsistent lengths, invalid clips and non-finite frames', () => {
    const rig = createRig();
    const data = library(rig).toData();
    const renamed = createRig();
    renamed.mid.name = 'other';
    expect(() => SkeletalAnimationBake.fromData(renamed.skeleton, data)).toThrow(Error);
    expect(() => SkeletalAnimationBake.fromData(createRig([0, 1, 2], false, 4).skeleton, data)).toThrow(Error);
    const invalid = [
      { ...data, frames: data.frames.slice(1) },
      { ...data, frames: Object.assign(data.frames.slice(), { 5: Number.NaN }) },
      { ...data, frames: Object.assign(data.frames.slice(), { 9: Infinity }) },
      { ...data, clips: [{ ...data.clips[0], frameCount: 1 }, ...data.clips.slice(1)] },
      { ...data, clips: [{ ...data.clips[0], frameCount: 4.5 }, ...data.clips.slice(1)] },
      { ...data, clips: [{ ...data.clips[0], duration: -1 }, ...data.clips.slice(1)] },
      { ...data, clips: [{ ...data.clips[0], duration: Number.NaN }, ...data.clips.slice(1)] }
    ];
    for (const entry of invalid) expect(() => SkeletalAnimationBake.fromData(createRig().skeleton, entry)).toThrow(RangeError);
  });

  it('restores an empty bake', () => {
    const rig = createRig();
    const restored = SkeletalAnimationBake.fromData(rig.skeleton, bake(rig.skeleton).toData());
    resources.push(restored);
    expect(restored.clipCount).toBe(0);
    expect(restored.frameCount).toBe(0);
  });
});

describe('baked raycasting', () => {
  it.each([[false, 'identity'], [true, 'translated']])('hits instance spheres containing every baked pose under a transformed parent (BVH=%s, %s bind matrix)', (bvh, bind) => {
    const rig = createRig([0, 1, 2], true);
    const geometry = skinnedGeometry();
    const parent = new Group();
    parent.position.set(0.5, -0.5, 1);
    parent.rotation.set(0, 0.2, 0.1);
    parent.scale.set(1.5, 1.5, -1.5);
    const mesh = create(geometry, { capacity: 8 }, 3);
    parent.add(mesh);
    parent.updateMatrixWorld(true);
    mesh.initSkeleton(rig.skeleton, true, bind === 'identity' ? undefined : new Matrix4().makeTranslation(0, 0.25, 0));
    const library = bake(rig.skeleton);
    library.addClip(bendClip(), 4, rig.armature);
    library.addClip(stretchClip(), 10, rig.armature);
    mesh.setAnimationBake(library, 1);
    mesh.animationTime = 1;
    const expected: Array<Float32Array | null> = [];
    for (let id = 0; id < 3; id++) mesh.setMatrixAt(id, new Matrix4().makeTranslation(id * 2 - 2, 0, 0));
    mesh.playAnimationAt(0, 0, 0.3, 1, LoopRepeat);
    mesh.playAnimationAt(1, 1, 0.55, 1, LoopOnce);
    mesh.playAnimationAt(2, 0, 0.1, 1, LoopRepeat);
    mesh.playAnimationAt(2, 1, 0, 1, LoopOnce, 0.5);
    mesh.animationTime = 1.125;
    expected.push(referencePose(bendClip(), 4, 0.425, LoopRepeat, true));
    expected.push(referencePose(stretchClip(), 10, 0.675, LoopOnce, true));
    expected.push(lerpPoses(referencePose(bendClip(), 4, 0.225, LoopRepeat, true), referencePose(stretchClip(), 10, 0.125, LoopOnce, true), 0.25));
    if (bvh) mesh.computeBVH();

    const index = geometry.getIndex() as BufferAttribute;
    const centroid = (id: number, triangle: number): Vector3 => {
      const vertices = skinnedVertices(geometry, expected[id] as Float32Array, mesh.bindMatrix, mesh.bindMatrixInverse);
      const point = new Vector3();
      for (let k = 0; k < 3; k++) point.add(vertices[index.getX(triangle * 3 + k)]);
      return point.divideScalar(3).applyMatrix4(mesh.getMatrixAt(id, new Matrix4())).applyMatrix4(mesh.matrixWorld);
    };
    let total = 0;
    for (const [id, triangle] of [[0, 0], [0, 16], [1, 16], [1, 4], [2, 16], [2, 30]]) {
      const offset = new Vector3(0.3, 0.4, 5);
      const ray = new Raycaster(centroid(id, triangle).add(offset), offset.clone().negate().normalize());
      const references: Array<{ id: number; distance: number }> = [];
      for (let other = 0; other < 3; other++) {
        const ordinary = new SkinnedMesh(geometry, mesh.material);
        ordinary.skeleton = poseSkeleton(expected[other] as Float32Array);
        ordinary.bindMatrix.copy(mesh.bindMatrix);
        ordinary.bindMatrixInverse.copy(mesh.bindMatrixInverse);
        ordinary.matrixWorld.multiplyMatrices(mesh.matrixWorld, mesh.getMatrixAt(other, new Matrix4()));
        for (const hit of ray.intersectObject(ordinary, false)) references.push({ id: other, distance: hit.distance });
      }
      expect(references.length).toBeGreaterThan(0);
      total += expectSkinSphereHits(mesh, ray);
      expectSpheresContain(mesh, ray, references);
    }
    expect(total).toBeGreaterThan(4);
  });
});

/** Frame `frame` (16 values per bone) of a `getClipFrames` result. */
function frameOf(frames: Float32Array, frame: number, boneCount = 3): Float32Array {
  return frames.subarray(frame * boneCount * 16, (frame + 1) * boneCount * 16);
}

describe('SkeletalAnimationBake sampling', () => {
  it('samples from the lowest common ancestor of the bones by default, never reaching same-named nodes of other models', () => {
    const scene = new Group();
    const decoy = createRig();
    const rig = createRig();
    scene.add(decoy.armature, rig.armature);
    scene.updateMatrixWorld(true);
    const decoyBefore = snapshotBones(decoy);
    const library = bake(rig.skeleton);
    expect(library.addClip(bendClip(), 4)).toBe(0);
    expect(library.addClip(bendClip(), 4, rig.armature)).toBe(1);
    expect(Array.from(library.getClipFrames(0))).toEqual(Array.from(library.getClipFrames(1)));
    for (let k = 0; k < 5; k++) expectClose(frameOf(library.getClipFrames(0), k), mixerPose(bendClip(), k * 0.25));
    expect(snapshotBones(decoy)).toEqual(decoyBefore);
    expect(() => library.addClip(bendClip(), 4, scene)).toThrow(/bone/);
    expect(library.clipCount).toBe(2);
  });

  it('rejects clips that animate no bone of the skeleton under the root, leaving state intact', () => {
    const rig = createRig();
    rig.armature.name = 'Armature';
    const library = bake(rig.skeleton);
    library.addClip(bendClip(), 4);
    const texture = library.texture;
    const frameCount = library.frameCount;
    const clone = createRig();
    const invalid: Array<() => unknown> = [
      () => library.addClip(bendClip(), 4, clone.armature),
      () => library.addClip(new AnimationClip('empty', 1, []), 4),
      () => library.addClip(new AnimationClip('armature', 1, [new VectorKeyframeTrack('Armature.position', [0, 1], [0, 0, 0, 1, 0, 0])]), 4, rig.armature),
      () => library.addClip(new AnimationClip('missing', 1, [new VectorKeyframeTrack('missing.position', [0, 1], [0, 0, 0, 1, 0, 0])]), 4)
    ];
    for (const call of invalid) expect(call).toThrow(/bone/);
    for (const duration of [-1, Number.NaN, Infinity]) {
      const clip = bendClip();
      clip.duration = duration;
      expect(() => library.addClip(clip, 4)).toThrow(RangeError);
    }
    for (const value of [Number.NaN, Infinity, -Infinity]) {
      const frames = new Float32Array([...identityPose(), ...identityPose()]);
      frames[17] = value;
      expect(() => library.addFrames(frames, 2, 1)).toThrow(RangeError);
    }
    expect(library.clipCount).toBe(1);
    expect(library.frameCount).toBe(frameCount);
    expect(library.texture).toBe(texture);
  });

  it('requires a root when the bones have no common ancestor', () => {
    const first = new Bone();
    const second = new Bone();
    first.name = 'first';
    second.name = 'second';
    const library = bake(new Skeleton([first, second]));
    const clip = new AnimationClip('move', 1, [new VectorKeyframeTrack('first.position', [0, 1], [0, 0, 0, 1, 0, 0])]);
    expect(() => library.addClip(clip, 4)).toThrow(/common ancestor/);
    expect(library.clipCount).toBe(0);
    expect(library.addClip(clip, 4, first)).toBe(0);
    expect(library.getClipFrames(0)[4 * 32 + 12]).toBe(1);
  });

  it('bakes bones as the mixer leaves them, without the tracks of parents outside the skeleton, and restores the scene', () => {
    const setup = (target: Rig): void => {
      target.tip.rotation.x = 0.4;
    };
    const rig = createRig([0, 1, 2], true);
    rig.armature.name = 'Armature';
    setup(rig);
    const tracks = [
      new VectorKeyframeTrack('root.position', [0, 1], [0, -1, 0, 2, -1, 0.5]),
      new QuaternionKeyframeTrack('mid.quaternion', [0, 1], [...new Quaternion().toArray(), ...new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 1.1).toArray()])
    ];
    const walk = new AnimationClip('walk', 1, [...tracks, new VectorKeyframeTrack('Armature.position', [0, 1], [0.3, -0.2, 0.1, 5, 5, 5])]);
    const inPlace = new AnimationClip('walk', 1, tracks);
    const bones = snapshotBones(rig);
    const armature = [...rig.armature.position.toArray(), ...rig.armature.matrixWorld.elements];
    const library = bake(rig.skeleton);
    library.addClip(walk, 4, rig.armature);
    library.addClip(walk, 4);
    expect(snapshotBones(rig)).toEqual(bones);
    expect([...rig.armature.position.toArray(), ...rig.armature.matrixWorld.elements]).toEqual(armature);
    for (let clip = 0; clip < 2; clip++) {
      for (let k = 0; k < 5; k++) expectClose(frameOf(library.getClipFrames(clip), k), mixerPose(inPlace, k * 0.25, true, setup));
    }
  });
});

describe('SkeletalAnimationBake clips and texture', () => {
  it('names clips, finds them by name and exports frames that addFrames reproduces exactly', () => {
    const rig = createRig();
    const library = bake(rig.skeleton);
    expect(library.boneCount).toBe(3);
    library.addClip(bendClip(), 4);
    library.addClip(stretchClip(), 10);
    const frames = library.getClipFrames(0);
    expect(frames.length).toBe(5 * 3 * 16);
    for (let k = 0; k < 5; k++) {
      const pose = frameOf(frames, k);
      expectClose(pose, mixerPose(bendClip(), k * 0.25));
      for (let bone = 0; bone < 3; bone++) expect([pose[bone * 16 + 3], pose[bone * 16 + 7], pose[bone * 16 + 11], pose[bone * 16 + 15]]).toEqual([0, 0, 0, 1]);
    }
    expect(library.addFrames(frames, 5, 1, 'copy')).toBe(2);
    expect(library.addFrames(library.getClipFrames(1), library.getClipFrameCount(1), library.getClipDuration(1))).toBe(3);
    expect(library.addClip(bendClip(), 2)).toBe(4);
    expect([0, 1, 2, 3, 4].map((clip) => library.getClipName(clip))).toEqual(['bend', 'stretch', 'copy', '', 'bend']);
    expect(['bend', 'stretch', 'copy', '', 'missing'].map((name) => library.getClipIndex(name))).toEqual([0, 1, 2, 3, -1]);
    expect(Array.from(library.getClipFrames(2))).toEqual(Array.from(frames));
    expect(Array.from(library.getClipFrames(3))).toEqual(Array.from(library.getClipFrames(1)));
    expect(library.getClipDuration(3)).toBe(library.getClipDuration(1));

    const target = new Float32Array(frames.length + 9).fill(9);
    expect(library.getClipFrames(0, target, 7)).toBe(target);
    expect(Array.from(target.subarray(0, 7))).toEqual([9, 9, 9, 9, 9, 9, 9]);
    expect(Array.from(target.subarray(7, 7 + frames.length))).toEqual(Array.from(frames));
    expect(Array.from(target.subarray(7 + frames.length))).toEqual([9, 9]);
    expect(() => library.getClipFrames(0, new Float32Array(frames.length - 1))).toThrow(RangeError);
    expect(() => library.getClipFrames(0, target, 10)).toThrow(RangeError);
    expect(() => library.getClipFrames(5)).toThrow(RangeError);
    expect(() => library.getClipName(-1)).toThrow(RangeError);
  });

  it('finds the clip of every frame among many clips', () => {
    const { mesh, rig, library } = baked(0, 9);
    for (const fps of [3, 7, 1, 12, 2, 5, 30]) library.addClip(fps % 2 === 0 ? bendClip() : stretchClip(), fps);
    let frame = 0;
    for (let clip = 0; clip < library.clipCount; clip++) {
      for (let k = 0, l = library.getClipFrameCount(clip); k < l; k++, frame++) {
        if (k === 0) expect(library._clips.getClipAtFrame(frame)).toBe(clip);
      }
      mesh.playAnimationAt(clip, clip, 0.1);
      expect(mesh.getAnimationClipAt(clip)).toBe(clip);
    }
    expect(frame).toBe(library.frameCount);
    expect(rig.skeleton.bones.length).toBe(library.boneCount);
  });

  it('creates its texture on read, once for clips added before it, and again after dispose', () => {
    const rig = createRig();
    const library = bake(rig.skeleton);
    expect(library.byteLength).toBe(0);
    const empty = library.texture;
    const emptyDisposed = vi.fn();
    empty.addEventListener('dispose', emptyDisposed);
    library.addClip(bendClip(), 4);
    library.addClip(stretchClip(), 10);
    library.addClip(bendClip(), 2000);
    const first = library.texture;
    expect(library.texture).toBe(first);
    expect(first.image.height).toBe(Math.ceil(library.frameCount * 9 / 2048));
    expect(library.byteLength).toBe(first.image.height * 2048 * 16);
    expect((first.image.data as Float32Array).byteLength).toBe(library.byteLength);
    const firstDisposed = vi.fn();
    first.addEventListener('dispose', firstDisposed);
    const before = library.getClipFrames(1);
    for (let i = 0; i < 12; i++) library.addClip(stretchClip(), 500);
    expect(firstDisposed).not.toHaveBeenCalled();
    expect(Array.from(library.getClipFrames(1))).toEqual(Array.from(before));
    const second = library.texture;
    expect(second).not.toBe(first);
    expect(firstDisposed).toHaveBeenCalledTimes(1);
    expect(second.image.height).toBe(Math.ceil(library.frameCount * 9 / 2048));

    const secondDisposed = vi.fn();
    second.addEventListener('dispose', secondDisposed);
    library.dispose();
    library.dispose();
    expect(secondDisposed).toHaveBeenCalledTimes(1);
    const third = library.texture;
    expect(third).not.toBe(second);
    expect(Array.from(third.image.data as Float32Array)).toEqual(Array.from(second.image.data as Float32Array));
    library.dispose();
    expect(secondDisposed).toHaveBeenCalledTimes(1);

    const unused = bake(rig.skeleton);
    expect(unused.texture).toBe(empty);
    unused.dispose();
    expect(emptyDisposed).not.toHaveBeenCalled();
  });
});

describe('baked clip ends', () => {
  it('reports the time left until LoopOnce clips end, as the reference', () => {
    const { mesh } = baked(0, 12);
    mesh.animationTime = 2;
    const plays: Array<[number, number, number, AnimationActionLoopStyles]> = [
      [0, 0.25, 1, LoopOnce], [0, 0.25, 2, LoopOnce], [0, 0.25, -0.5, LoopOnce], [0, -0.5, 1, LoopOnce], [0, 1.5, 1, LoopOnce],
      [0, 0.5, 0, LoopOnce], [0, 1, 0, LoopOnce], [0, 1.5, -1, LoopOnce], [0, -0.2, -1, LoopOnce], [1, 0.1, 1, LoopRepeat],
      [1, 0.1, 1, LoopPingPong]
    ];
    plays.forEach(([clip, time, speed, loop], id) => {
      mesh.playAnimationAt(id, clip, time, speed, loop);
    });
    const reference = (elapsed: number): number[] => plays.map(([clip, time, speed, loop]) => {
      if (loop !== LoopOnce) return Infinity;
      const duration = clip === 0 ? 1 : 0.6;
      const now = Math.min(Math.max(time + elapsed * speed, 0), duration);
      if (speed > 0) return (duration - now) / speed;
      if (speed < 0) return now / -speed;
      return now === duration ? 0 : Infinity;
    });
    for (const elapsed of [0, 0.5, 1.25]) {
      mesh.animationTime = 2 + elapsed;
      const expected = reference(elapsed);
      for (let id = 0; id < plays.length; id++) {
        const left = mesh.getAnimationTimeLeftAt(id);
        if (expected[id] === Infinity) expect(left).toBe(Infinity);
        else expect(left).toBeCloseTo(expected[id], 4);
        expect(mesh.isAnimationFinishedAt(id)).toBe(expected[id] === 0);
      }
    }
    expect(mesh.getAnimationTimeLeftAt(11)).toBe(0);
    expect(mesh.isAnimationFinishedAt(11)).toBe(true);
    mesh.stopAnimationAt(0);
    expect(mesh.getAnimationTimeLeftAt(0)).toBe(0);
    expect(mesh.isAnimationFinishedAt(0)).toBe(true);
  });

  it('reports the time left of the current clip while it fades in and for clips of zero duration', () => {
    const { mesh, rig, library } = baked(1, 2);
    const still = library.addClip(new AnimationClip('still', 0, [new VectorKeyframeTrack('mid.position', [0], [0.4, 1, 0])]));
    mesh.playAnimationAt(0, 1, 0, 1, LoopRepeat);
    mesh.animationTime = 1;
    mesh.playAnimationAt(0, 0, 0.5, 1, LoopOnce, 0.4);
    mesh.animationTime = 1.2;
    expect(mesh.getAnimationTimeLeftAt(0)).toBeCloseTo(0.3, 4);
    mesh.playAnimationAt(1, still, 0, 1, LoopOnce);
    expect(mesh.getAnimationTimeLeftAt(1)).toBe(0);
    expect(rig.skeleton.bones.length).toBe(3);
  });

  it('rejects clip-end queries without bake and on levels', () => {
    const rig = createRig();
    const plain = create(skinnedGeometry(), {}, 1);
    plain.initSkeleton(rig.skeleton);
    expect(() => plain.getAnimationTimeLeftAt(0)).toThrow(/setAnimationBake/);
    expect(() => plain.isAnimationFinishedAt(0)).toThrow(/setAnimationBake/);
    const { mesh } = baked(0, 1);
    mesh.addLOD(skinnedGeometry(0.1), material(), 10);
    const level = (mesh.LODInfo as NonNullable<typeof mesh.LODInfo>).objects[1];
    expect(() => level.getAnimationTimeLeftAt(0)).toThrow(Error);
  });
});

describe('held blends', () => {
  it('blends the playing clip with a second clip at a held weight, as the reference', () => {
    const { mesh, geometry } = baked(1, 1);
    const bend = bendClip();
    const stretch = stretchClip();
    mesh.animationTime = 1;
    mesh.playAnimationAt(0, 0, 0.2, 1, LoopRepeat);
    mesh.blendAnimationAt(0, 1, 0.3, 0.1, 0.5, LoopPingPong);
    const expected = (time: number, weight: number): Float32Array => lerpPoses(
      referencePose(bend, 4, 0.2 + (time - 1), LoopRepeat), referencePose(stretch, 10, 0.1 + (time - 1) * 0.5, LoopPingPong), weight
    );
    for (const time of [1, 1.4, 2.2]) {
      mesh.animationTime = time;
      expectClose(poseAt(mesh, 0), expected(time, 0.3));
      expect(mesh.getAnimationClipAt(0)).toBe(0);
      expectContains(mesh.skinBoundingBox, skinnedVertices(geometry, poseAt(mesh, 0)));
    }
    for (const weight of [0, 0.75, 1]) {
      mesh.setAnimationBlendWeightAt(0, weight);
      for (const time of [2.2, 2.65]) {
        mesh.animationTime = time;
        expectClose(poseAt(mesh, 0), expected(time, weight));
      }
    }
    mesh.blendAnimationAt(0, 1);
    expectClose(poseAt(mesh, 0), lerpPoses(referencePose(bend, 4, 0.2 + 1.65, LoopRepeat), referencePose(stretch, 10, 0, LoopRepeat), 0.5));
  });

  it('replaces the blend on the next play, stop or fade, and blends from the captured pose', () => {
    const { mesh, rig } = baked(1, 3);
    const bend = bendClip();
    const stretch = stretchClip();
    for (let id = 0; id < 3; id++) {
      mesh.playAnimationAt(id, 0, 0.2, 1, LoopRepeat);
      mesh.blendAnimationAt(id, 1, 0.6, 0.3, 1, LoopOnce);
    }
    mesh.playAnimationAt(0, 1, 0.1, 1, LoopOnce);
    expectClose(poseAt(mesh, 0), referencePose(stretch, 10, 0.1, LoopOnce));
    mesh.stopAnimationAt(1);
    expectClose(poseAt(mesh, 1), identityPose());
    mesh.playAnimationAt(2, 1, 0, 1, LoopOnce, 0.5);
    expectClose(poseAt(mesh, 2), referencePose(bend, 4, 0.2, LoopRepeat));
    mesh.animationTime = 0.5;
    expectClose(poseAt(mesh, 2), referencePose(stretch, 10, 0.5, LoopOnce));

    rig.mid.rotation.z = 0.5;
    mesh.setBonesAt(1);
    const captured = poseAt(mesh, 1);
    mesh.blendAnimationAt(1, 0, 0.25, 0.75, 1, LoopOnce);
    expectClose(poseAt(mesh, 1), lerpPoses(captured, referencePose(bend, 4, 0.75, LoopOnce), 0.25));
  });

  it('freezes a running fade at the given weight', () => {
    const { mesh } = baked(1, 1);
    mesh.animationTime = 5;
    mesh.playAnimationAt(0, 0, 0, 1, LoopRepeat);
    mesh.playAnimationAt(0, 1, 0, 1, LoopRepeat, 1);
    mesh.animationTime = 5.5;
    mesh.setAnimationBlendWeightAt(0, 0.8);
    for (const time of [5.5, 6.5]) {
      mesh.animationTime = time;
      expectClose(poseAt(mesh, 0), lerpPoses(referencePose(stretchClip(), 10, time - 5, LoopRepeat), referencePose(bendClip(), 4, time - 5, LoopRepeat), 0.8));
    }
  });

  it('marks only the blended record', () => {
    const { mesh } = baked(1, 200, { capacity: 20000 });
    const buffer = records(mesh);
    buffer.partialUpdate = true;
    mesh.playAnimationAt(7, 0);
    for (const [id, write] of [
      [7, () => { mesh.blendAnimationAt(7, 1, 0.5); }],
      [7, () => { mesh.setAnimationBlendWeightAt(7, 0.2); }]
    ] as Array<[number, () => void]>) {
      const logged = listedIds(buffer);
      const version = buffer.version;
      write();
      expect(buffer.version).toBe(version + 1);
      expectListed(buffer, logged, id);
    }
  });

  it('rejects blends without crossfade, without bake, on levels and with invalid arguments, leaving records intact', () => {
    const rig = createRig();
    const plain = create(skinnedGeometry(), {}, 1);
    plain.initSkeleton(rig.skeleton);
    expect(() => {
      plain.blendAnimationAt(0, 0);
    }).toThrow(/setAnimationBake/);
    expect(() => {
      plain.setAnimationBlendWeightAt(0, 0.5);
    }).toThrow(/setAnimationBake/);
    const single = baked(0, 1).mesh;
    expect(() => {
      single.blendAnimationAt(0, 0);
    }).toThrow(/crossFade/);
    expect(() => {
      single.setAnimationBlendWeightAt(0, 0.5);
    }).toThrow(/crossFade/);

    const { mesh } = baked(1, 1);
    mesh.playAnimationAt(0, 1, 0.2, 2, LoopPingPong);
    mesh.blendAnimationAt(0, 0, 0.4);
    const before = Array.from(records(mesh).array.subarray(0, 12));
    const invalid: Array<() => void> = [
      () => { mesh.blendAnimationAt(0, 2); },
      () => { mesh.blendAnimationAt(0, 0, -0.1); },
      () => { mesh.blendAnimationAt(0, 0, 1.1); },
      () => { mesh.blendAnimationAt(0, 0, Number.NaN); },
      () => { mesh.blendAnimationAt(0, 0, 0.5, Number.NaN); },
      () => { mesh.blendAnimationAt(0, 0, 0.5, 0, Infinity); },
      () => { mesh.blendAnimationAt(0, 0, 0.5, 0, 1, 1234 as AnimationActionLoopStyles); },
      () => { mesh.setAnimationBlendWeightAt(0, 2); },
      () => { mesh.setAnimationBlendWeightAt(0, Number.NaN); }
    ];
    for (const call of invalid) expect(call).toThrow(RangeError);
    expect(Array.from(records(mesh).array.subarray(0, 12))).toEqual(before);
    mesh.addLOD(skinnedGeometry(0.1), material(), 10);
    const level = (mesh.LODInfo as NonNullable<typeof mesh.LODInfo>).objects[1];
    expect(() => {
      level.blendAnimationAt(0, 0);
    }).toThrow(Error);
  });
});

describe('baked playback through entities and single bones', () => {
  it('forwards speed, queries and blends through entities, with and without the entity array', () => {
    const calls = (target: TemporaryEntity, results: unknown[]): void => {
      target.playAnimation(0, 0.25, 1, LoopOnce);
      target.setAnimationSpeed(2);
      results.push(target.getAnimationClip(), target.getAnimationTime(), target.getAnimationTimeLeft(), target.isAnimationFinished());
      target.blendAnimation(1, 0.4, 0.1);
      target.setAnimationBlendWeight(0.6);
    };
    const expected = baked(1, 1).mesh;
    expected.playAnimationAt(0, 0, 0.25, 1, LoopOnce);
    expected.setAnimationSpeedAt(0, 2);
    expected.blendAnimationAt(0, 1, 0.4, 0.1);
    expected.setAnimationBlendWeightAt(0, 0.6);
    const reference = Array.from(records(expected).array.subarray(0, 12));
    for (const createEntityArray of [false, true]) {
      const { mesh } = baked(1, 2, { createEntityArray });
      const results: unknown[] = [];
      if (createEntityArray) calls((mesh.instances as NonNullable<typeof mesh.instances>)[1], results);
      else {
        mesh.updateInstances((instance) => {
          calls(instance, results);
        });
      }
      expect(results.slice(0, 4)).toEqual([0, 0.25, 0.375, false]);
      expect(Array.from(records(mesh).array.subarray(12, 24))).toEqual(reference);
    }
  });

  it('reconstructs single bones equal to the whole pose for every playback state', () => {
    const { mesh, rig } = baked(1, 6, {}, new Matrix4().makeRotationZ(0.3).setPosition(0.2, 0.1, 0));
    mesh.animationTime = 1;
    mesh.playAnimationAt(0, 0, 0.3, 1, LoopRepeat);
    mesh.playAnimationAt(1, 0, 0.1, 1, LoopRepeat);
    mesh.playAnimationAt(1, 1, 0.2, 1, LoopOnce, 0.5);
    mesh.playAnimationAt(2, 1, 0.2, 1, LoopOnce);
    mesh.blendAnimationAt(2, 0, 0.35, 0.6);
    rig.mid.rotation.z = 0.6;
    mesh.setBonesAt(4);
    mesh.setBonesAt(5);
    mesh.playAnimationAt(5, 0, 0.4, 1, LoopOnce, 0.5);
    mesh.animationTime = 1.2;
    const inverse = new Matrix4();
    for (let id = 0; id < 6; id++) {
      const pose = poseAt(mesh, id);
      for (let bone = 0; bone < 3; bone++) {
        const expected = new Matrix4().fromArray(pose, bone * 16).multiply(inverse.copy(rig.skeleton.boneInverses[bone]).invert()).premultiply(mesh.bindMatrixInverse);
        expectClose(mesh.getBoneMatrixAt(id, bone, new Matrix4()).elements, expected.elements);
      }
    }
  });
});

/** Clip time after the loop style, as `getAnimationTimeAt` reports it. */
function referenceClipTime(duration: number, time: number, loop: AnimationActionLoopStyles): number {
  if (duration === 0) return 0;
  if (loop === LoopOnce) return Math.min(Math.max(time, 0), duration);
  if (loop === LoopRepeat) return ((time % duration) + duration) % duration;
  const period = 2 * duration;
  const phase = ((time % period) + period) % period;
  return duration - Math.abs(phase - duration);
}
