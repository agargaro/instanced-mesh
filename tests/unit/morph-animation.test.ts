import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Bone, Box3, Float32BufferAttribute, Group, LoopOnce, LoopPingPong, LoopRepeat, MathUtils, Matrix4, Mesh, MeshBasicMaterial, OrthographicCamera, PerspectiveCamera,
  Raycaster, Skeleton, Sphere, Uint16BufferAttribute, Vector3
} from 'three';
import type { AnimationActionLoopStyles, AnimationClip, BufferGeometry, Intersection, Material } from 'three';
import { InstancedMesh2, MorphAnimationBake, SkeletalAnimationBake, uninstallInstancedRenderer } from '../../src/index.js';
import type { InstancedMesh2Params } from '../../src/index.js';
import type { InstanceBuffer } from '../../src/core/InstanceBuffer.js';
import { prepareBufferContext } from '../helpers/prepareBufferContext.js';
import { expectListed, listedIds } from '../helpers/changeList.js';
import {
  lerp, loopedTime, mixerWeights, pulseClip, reachClip, referenceWeights, sourceMesh, stripGeometry, swayClip
} from '../helpers/morphAnimation.js';
import type { StripOptions } from '../helpers/morphAnimation.js';

const TOLERANCE = 1e-5;
const meshes: InstancedMesh2[] = [];
const resources: Array<BufferGeometry | Material | MorphAnimationBake | SkeletalAnimationBake> = [];

beforeEach(prepareBufferContext);
afterEach(() => {
  for (const mesh of meshes) {
    for (const object of mesh.LODInfo?.objects ?? [mesh]) {
      object._adapter.dispose();
      object._indexBuffer.adapter.dispose();
    }
    mesh._matrixBuffer.adapter.dispose();
    mesh._morphBuffer?.adapter.dispose();
    mesh._boneBuffer?.adapter.dispose();
    mesh._animationBuffer?.adapter.dispose();
  }
  for (const resource of resources) resource.dispose();
  meshes.length = 0;
  resources.length = 0;
  vi.restoreAllMocks();
  uninstallInstancedRenderer();
});

function geometryOf(options: StripOptions = {}): BufferGeometry {
  const geometry = stripGeometry(options);
  resources.push(geometry);
  return geometry;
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

function bakeOf(geometry: BufferGeometry): MorphAnimationBake {
  const result = new MorphAnimationBake(sourceMesh(geometry));
  resources.push(result);
  return result;
}

function records(mesh: InstancedMesh2): InstanceBuffer {
  const buffer = mesh._animationBuffer;
  if (buffer === null) throw new Error('Missing animation records');
  return buffer;
}

/** A source mesh carrying the given influences. */
function source(weights: readonly number[]): Mesh {
  const result = new Mesh();
  result.morphTargetInfluences = weights.slice();
  return result;
}

/** Weights an instance shows, read into an array of `length` values. */
function shown(mesh: InstancedMesh2, id: number, length = 2): number[] {
  return mesh.getMorphAt(id, source(new Array<number>(length).fill(-1))).morphTargetInfluences as number[];
}

function expectClose(actual: readonly number[], expected: readonly number[], tolerance = TOLERANCE): void {
  expect(actual.length).toBe(expected.length);
  for (let i = 0; i < expected.length; i++) expect(Math.abs(actual[i] - expected[i]), `value ${String(i)}: ${String(actual[i])} vs ${String(expected[i])}`).toBeLessThanOrEqual(tolerance);
}

/** A mesh with `count` instances and a bake of the sway (4 fps) and pulse (10 fps) clips, set with `crossFade`. */
function baked(crossFade: 0 | 1 | 2 = 0, count = 3, options: InstancedMesh2Params = {}, strip: StripOptions = {}): { mesh: InstancedMesh2; library: MorphAnimationBake; geometry: BufferGeometry } {
  const geometry = geometryOf(strip);
  const mesh = create(geometry, options, count);
  const library = bakeOf(geometry);
  library.addClip(swayClip(), 4);
  library.addClip(pulseClip(), 10);
  mesh.setAnimationBake(library, crossFade);
  return { mesh, library, geometry };
}

/** Reference weights of a play of `clip` at `fps` started at clip time `offset` with `speed`, `elapsed` seconds later. */
function played(clip: AnimationClip, fps: number, offset: number, speed: number, elapsed: number, loop: AnimationActionLoopStyles, geometry: BufferGeometry): number[] {
  return referenceWeights(clip, fps, offset + elapsed * speed, loop, geometry);
}

describe('morph bake setup', () => {
  it('plays a morph bake without a skeleton, with 4, 12 and 16 floats per instance for crossfade levels 0, 1 and 2', () => {
    const { mesh, library } = baked(0, 2);
    expect(mesh.skeleton).toBeNull();
    expect(mesh.animationBake).toBe(library);
    expect(records(mesh).itemSize).toBe(4);
    expect(mesh.animationCrossFade).toBe(0);
    mesh.setAnimationBake(library, 1);
    expect(records(mesh).itemSize).toBe(12);
    expect(mesh.animationCrossFade).toBe(1);
    mesh.setAnimationBake(library, 2);
    expect(records(mesh).itemSize).toBe(16);
    expect(mesh.animationCrossFade).toBe(2);
    expect(mesh._morphBuffer).toBeNull();
    const boolean: unknown = true;
    expect(() => {
      mesh.setAnimationBake(library, boolean as 1);
    }).toThrow(RangeError);
    expect(mesh.animationCrossFade).toBe(2);
  });

  it('rejects a geometry without position targets and LOD levels, leaving state intact', () => {
    const library = bakeOf(geometryOf());
    library.addClip(swayClip(), 4);
    const plain = geometryOf();
    plain.morphAttributes = {};
    const mesh = create(plain, {}, 1);
    expect(() => {
      mesh.setAnimationBake(library);
    }).toThrow(Error);
    expect(mesh.animationBake).toBeNull();
    expect(mesh.animationsBuffer).toBeNull();

    const owner = create(geometryOf(), {}, 1);
    owner.addLOD(geometryOf({ width: 0.2 }), material(), 10);
    const level = (owner.LODInfo as NonNullable<typeof owner.LODInfo>).objects[1];
    expect(() => {
      level.setAnimationBake(library);
    }).toThrow(Error);
    expect(owner.animationBake).toBeNull();
  });

  it('invalidates the shaders of the owner and its levels when the bake, its kind or the crossfade changes', () => {
    const geometry = geometryOf();
    const count = geometry.getAttribute('position').count;
    geometry.setAttribute('skinIndex', new Uint16BufferAttribute(new Uint16Array(count * 4), 4));
    geometry.setAttribute('skinWeight', new Float32BufferAttribute(new Float32Array(count * 4).fill(0.25), 4));
    const mesh = create(geometry, {}, 2);
    mesh.addLOD(geometryOf({ width: 0.2 }), material(), 10);
    const skeleton = new Skeleton([new Bone()]);
    mesh.initSkeleton(skeleton);
    const skeletal = new SkeletalAnimationBake(skeleton);
    resources.push(skeletal);
    const identity = new Matrix4().toArray();
    skeletal.addFrames([...identity, ...identity], 2, 1);
    const morph = bakeOf(geometry);
    morph.addClip(swayClip(), 4);
    const objects = (mesh.LODInfo as NonNullable<typeof mesh.LODInfo>).objects;
    const spies = objects.map((object) => vi.spyOn(object._adapter, 'invalidateShader'));

    mesh.setAnimationBake(skeletal);
    mesh.playAnimationAt(0, 0);
    mesh.setAnimationBake(morph);
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(2);
    expect(mesh.animationBake).toBe(morph);
    expect(mesh.getAnimationClipAt(0)).toBe(-1);
    for (const object of objects) expect(object.animationsBuffer).toBe(mesh.animationsBuffer);
    mesh.playAnimationAt(1, 0);
    mesh.setAnimationBake(morph, 1);
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(3);
    expect(mesh.getAnimationClipAt(1)).toBe(0);
    mesh.setAnimationBake(skeletal);
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(4);
    expect(mesh.getAnimationClipAt(1)).toBe(-1);
    mesh.setAnimationBake(null);
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(5);
    expect(mesh.animationsBuffer).toBeNull();
  });

  it('never disposes a bake or its vertex frames shared by meshes', () => {
    const { mesh, library, geometry } = baked();
    const other = create(geometry, {}, 1);
    other.setAnimationBake(library);
    const disposed = vi.fn();
    library.getVertexTexture(geometry).addEventListener('dispose', disposed);
    mesh.setAnimationBake(null);
    mesh.dispose();
    expect(disposed).not.toHaveBeenCalled();
    other.playAnimationAt(0, 0, 0.5, 1, LoopOnce);
    expectClose(shown(other, 0), mixerWeights(swayClip(), 0.5, geometry));
  });
});

describe('morph baked playback', () => {
  const loops: Array<[string, AnimationActionLoopStyles]> = [['once', LoopOnce], ['repeat', LoopRepeat], ['ping-pong', LoopPingPong]];

  it.each(loops)('shows weights like the reference for %s', (_name, loop) => {
    const { mesh, geometry } = baked(0, 4);
    const sway = swayClip();
    const pulse = pulseClip();
    mesh.animationTime = 10;
    mesh.playAnimationAt(0, 0, 0, 1, loop);
    mesh.playAnimationAt(1, 0, 0.3, -0.75, loop);
    mesh.playAnimationAt(2, 1, 0.1, 2.5, loop);
    mesh.playAnimationAt(3, 1, 0.45, 0, loop);
    const starts: Array<[AnimationClip, number, number, number]> = [[sway, 4, 0, 1], [sway, 4, 0.3, -0.75], [pulse, 10, 0.1, 2.5], [pulse, 10, 0.45, 0]];
    for (const time of [10, 10.125, 10.25, 10.6, 11, 11.0625, 12.75, 9.5, 13.3]) {
      mesh.animationTime = time;
      for (let id = 0; id < 4; id++) {
        const [clip, fps, offset, speed] = starts[id];
        expectClose(shown(mesh, id), played(clip, fps, offset, speed, time - 10, loop, geometry));
        expect(mesh.getAnimationTimeAt(id)).toBeCloseTo(loopedTime(clip.duration, offset + (time - 10) * speed, loop), 4);
        expect(mesh.getAnimationClipAt(id)).toBe(id < 2 ? 0 : 1);
      }
    }
  });

  it('shows the interpolated weights on the CPU when frames are drawn nearest', () => {
    const { mesh, geometry } = baked(0, 1);
    mesh.interpolateFrames = false;
    mesh.playAnimationAt(0, 0, 0.3, 1, LoopOnce);
    expectClose(shown(mesh, 0), referenceWeights(swayClip(), 4, 0.3, LoopOnce, geometry));
  });

  it('shows the captured weights, or zero without them, when stopped; setMorphAt stops playback', () => {
    const { mesh, geometry } = baked(0, 3);
    mesh.morphTargetInfluences = [1, 0.5];
    for (let id = 0; id < 3; id++) mesh.playAnimationAt(id, 1, 0.3);
    mesh.stopAnimationAt(0);
    expect(mesh.getAnimationClipAt(0)).toBe(-1);
    expect(shown(mesh, 0)).toEqual([0, 0]);
    mesh.setMorphAt(1, source([0.25, 0.75]));
    expect(mesh.getAnimationClipAt(1)).toBe(-1);
    expect(shown(mesh, 1)).toEqual([0.25, 0.75]);
    expect(shown(mesh, 0)).toEqual([0, 0]);
    mesh.playAnimationAt(1, 0, 0.5, 1, LoopOnce);
    expectClose(shown(mesh, 1), mixerWeights(swayClip(), 0.5, geometry));
    mesh.stopAnimationAt(1);
    expect(shown(mesh, 1)).toEqual([0.25, 0.75]);
    expect(mesh.getAnimationClipAt(2)).toBe(1);
  });

  it('reads shown weights before setMorphAt, sized to the larger of the stored count and the bake targets', () => {
    const { mesh, geometry } = baked(0, 2);
    mesh.playAnimationAt(0, 0, 0.5, 1, LoopOnce);
    const temporary = mesh.getMorphAt(0);
    expectClose(temporary.morphTargetInfluences as number[], mixerWeights(swayClip(), 0.5, geometry));
    expect(mesh.getMorphAt(1)).toBe(temporary);
    expect(temporary.morphTargetInfluences).toEqual([0, 0]);
    const wide = shown(mesh, 0, 4);
    expectClose(wide, [...mixerWeights(swayClip(), 0.5, geometry), 0, 0]);
    const target = new Mesh();
    expect((mesh.getMorphAt(1, target).morphTargetInfluences as number[]).length).toBe(2);
    mesh.setMorphAt(1, source([0.1, 0.2, 0.3]));
    expect((mesh.getMorphAt(1).morphTargetInfluences as number[]).length).toBe(3);
    expectClose(mesh.getMorphAt(0).morphTargetInfluences as number[], [...mixerWeights(swayClip(), 0.5, geometry), 0]);
  });

  it('pads captured weights shorter than the bake targets with zeros', () => {
    const { mesh } = baked(0, 2);
    mesh.setMorphAt(0, source([0.5]));
    expect(mesh.getMorphAt(0).morphTargetInfluences).toEqual([0.5, 0]);
    expect(shown(mesh, 1, 3)).toEqual([0, 0, 0]);
  });

  it('keeps playback of a skeletal bake when weights are written', () => {
    const geometry = geometryOf();
    const count = geometry.getAttribute('position').count;
    geometry.setAttribute('skinIndex', new Uint16BufferAttribute(new Uint16Array(count * 4), 4));
    geometry.setAttribute('skinWeight', new Float32BufferAttribute(new Float32Array(count * 4).fill(0.25), 4));
    const mesh = create(geometry, {}, 1);
    const skeleton = new Skeleton([new Bone()]);
    mesh.initSkeleton(skeleton);
    const skeletal = new SkeletalAnimationBake(skeleton);
    resources.push(skeletal);
    const identity = new Matrix4().toArray();
    skeletal.addFrames([...identity, ...identity], 2, 1);
    mesh.setAnimationBake(skeletal);
    mesh.playAnimationAt(0, 0);
    mesh.setMorphAt(0, source([0.5, 0.5]));
    expect(mesh.getAnimationClipAt(0)).toBe(0);
    expect(shown(mesh, 0)).toEqual([0.5, 0.5]);
  });

  it('fades between clips and from and to the captured weights, as the reference', () => {
    const { mesh, geometry } = baked(1, 2);
    mesh.animationTime = 5;
    mesh.playAnimationAt(0, 0, 0.2, 1, LoopRepeat);
    mesh.animationTime = 5.4;
    mesh.playAnimationAt(0, 1, 0, 1, LoopOnce, 0.5);
    for (const [time, weight] of [[5.4, 0], [5.525, 0.25], [5.65, 0.5], [5.9, 1], [6.5, 1]]) {
      mesh.animationTime = time;
      const from = referenceWeights(swayClip(), 4, 0.2 + (time - 5), LoopRepeat, geometry);
      const to = referenceWeights(pulseClip(), 10, time - 5.4, LoopOnce, geometry);
      expectClose(shown(mesh, 0), lerp(from, to, weight));
    }

    const captured = [0.6, 0.2];
    mesh.setMorphAt(1, source(captured));
    mesh.animationTime = 1;
    mesh.playAnimationAt(1, 0, 0, 1, LoopOnce, 1);
    mesh.animationTime = 1.5;
    expectClose(shown(mesh, 1), lerp(captured, referenceWeights(swayClip(), 4, 0.5, LoopOnce, geometry), 0.5));
    mesh.animationTime = 3;
    mesh.stopAnimationAt(1, 2);
    mesh.animationTime = 3.5;
    expectClose(shown(mesh, 1), lerp(referenceWeights(swayClip(), 4, 2, LoopOnce, geometry), captured, 0.25));
    mesh.animationTime = 5;
    expectClose(shown(mesh, 1), captured);
  });

  it('holds blends of two clips and changes their weight, as the reference', () => {
    const { mesh, geometry } = baked(1, 1);
    mesh.playAnimationAt(0, 0, 0.25, 1, LoopOnce);
    mesh.blendAnimationAt(0, 1, 0.3, 0.2, 1, LoopOnce);
    const blend = (weight: number): number[] => lerp(referenceWeights(swayClip(), 4, 0.25, LoopOnce, geometry), referenceWeights(pulseClip(), 10, 0.2, LoopOnce, geometry), weight);
    expectClose(shown(mesh, 0), blend(0.3));
    mesh.setAnimationBlendWeightAt(0, 0.8);
    expectClose(shown(mesh, 0), blend(0.8));
  });

  it('keeps the shown weights when a fade is interrupted at level 2 (A → B → A) and completes both fades', () => {
    const { mesh, geometry } = baked(2, 1);
    const a = (time: number): number[] => referenceWeights(swayClip(), 4, time, LoopRepeat, geometry);
    const b = (time: number): number[] => referenceWeights(pulseClip(), 10, time - 1, LoopRepeat, geometry);
    const c = (time: number): number[] => referenceWeights(swayClip(), 4, 0.5 + time - 1.25, LoopRepeat, geometry);
    mesh.playAnimationAt(0, 0, 0, 1, LoopRepeat);
    mesh.animationTime = 1;
    mesh.playAnimationAt(0, 1, 0, 1, LoopRepeat, 1);
    mesh.animationTime = 1.25;
    const before = shown(mesh, 0);
    expectClose(before, lerp(a(1.25), b(1.25), 0.25));
    mesh.playAnimationAt(0, 0, 0.5, 1, LoopRepeat, 1);
    expectClose(shown(mesh, 0), before);
    for (const time of [1.5, 1.8, 2, 2.1, 2.25, 3]) {
      mesh.animationTime = time;
      const inner = Math.min(time - 1, 1);
      const outer = Math.min(time - 1.25, 1);
      expectClose(shown(mesh, 0), lerp(lerp(a(time), b(time), inner), c(time), outer));
    }
  });

  it('nests fades to and from captured weights and drops the weaker faded-out clip when both fades run', () => {
    const { mesh, geometry } = baked(2, 2);
    const captured = [0.6, 0.2];
    const sway = (time: number): number[] => referenceWeights(swayClip(), 4, time - 1, LoopOnce, geometry);
    mesh.setMorphAt(0, source(captured));
    mesh.animationTime = 1;
    mesh.playAnimationAt(0, 0, 0, 1, LoopOnce, 1);
    mesh.animationTime = 1.5;
    const before = shown(mesh, 0);
    mesh.stopAnimationAt(0, 1);
    expectClose(shown(mesh, 0), before);
    mesh.animationTime = 1.75;
    expectClose(shown(mesh, 0), lerp(lerp(captured, sway(1.75), 0.75), captured, 0.25));

    const a = (time: number): number[] => referenceWeights(swayClip(), 4, time, LoopRepeat, geometry);
    const b = (time: number): number[] => referenceWeights(pulseClip(), 10, time - 1, LoopRepeat, geometry);
    const c = (time: number): number[] => referenceWeights(swayClip(), 4, 0.3 + time - 1.2, LoopRepeat, geometry);
    const d = (time: number): number[] => referenceWeights(pulseClip(), 10, 0.1 + time - 1.7, LoopOnce, geometry);
    mesh.animationTime = 0;
    mesh.playAnimationAt(1, 0, 0, 1, LoopRepeat);
    mesh.animationTime = 1;
    mesh.playAnimationAt(1, 1, 0, 1, LoopRepeat, 1);
    mesh.animationTime = 1.2;
    mesh.playAnimationAt(1, 0, 0.3, 1, LoopRepeat, 1);
    mesh.animationTime = 1.7;
    mesh.playAnimationAt(1, 1, 0.1, 1, LoopOnce, 1);
    for (const time of [1.7, 2, 2.5]) {
      mesh.animationTime = time;
      expectClose(shown(mesh, 1), lerp(lerp(b(time), c(time), Math.min(time - 1.2, 1)), d(time), time - 1.7));
    }
    expect(a(1.7)).not.toEqual(b(1.7));
  });

  it('keeps a nested fade running when the blend weight changes', () => {
    const { mesh, geometry } = baked(2, 1);
    const a = (time: number): number[] => referenceWeights(swayClip(), 4, time, LoopRepeat, geometry);
    const b = (time: number): number[] => referenceWeights(pulseClip(), 10, time - 1, LoopRepeat, geometry);
    const c = (time: number): number[] => referenceWeights(swayClip(), 4, 0.5 + time - 1.25, LoopRepeat, geometry);
    mesh.playAnimationAt(0, 0, 0, 1, LoopRepeat);
    mesh.animationTime = 1;
    mesh.playAnimationAt(0, 1, 0, 1, LoopRepeat, 1);
    mesh.animationTime = 1.25;
    mesh.playAnimationAt(0, 0, 0.5, 1, LoopRepeat, 1);
    mesh.animationTime = 1.5;
    mesh.setAnimationBlendWeightAt(0, 0.4);
    for (const time of [1.5, 1.8, 2.5]) {
      mesh.animationTime = time;
      expectClose(shown(mesh, 0), lerp(lerp(a(time), b(time), Math.min(time - 1, 1)), c(time), 0.6));
    }
  });

  it('plays and reads shown weights through entities, with and without the entity array', () => {
    for (const createEntityArray of [false, true]) {
      const { mesh, geometry } = baked(0, 2, { createEntityArray });
      if (createEntityArray) {
        const instances = mesh.instances as NonNullable<typeof mesh.instances>;
        instances[1].playAnimation(0, 0.5, 1, LoopOnce);
        expectClose(instances[1].morph.morphTargetInfluences as number[], mixerWeights(swayClip(), 0.5, geometry));
        instances[1].morph = source([0.5, 0.25]);
        expect(mesh.getAnimationClipAt(1)).toBe(-1);
      } else {
        mesh.updateInstances((instance) => {
          instance.playAnimation(1, 0.3, 1, LoopOnce);
        });
        mesh.updateInstances((instance) => {
          expectClose(instance.morph.morphTargetInfluences as number[], mixerWeights(pulseClip(), 0.3, geometry));
        });
      }
    }
  });
});

describe('morph baked records lifecycle and uploads', () => {
  it.each([1, 2] as const)('starts new, reused and grown IDs stopped and preserves records across growth (crossFade=%s)', (crossFade) => {
    const { mesh, geometry } = baked(crossFade, 1, { capacity: 1 });
    mesh.playAnimationAt(0, 1, 0.3, 1, LoopOnce);
    const weights = mixerWeights(pulseClip(), 0.3, geometry);
    for (const capacity of [2, 3, 17, 65, 200]) {
      mesh.resizeCapacity(capacity);
      expectClose(shown(mesh, 0), weights);
      expect(mesh.getAnimationClipAt(capacity - 1)).toBe(-1);
      expect(shown(mesh, capacity - 1)).toEqual([0, 0]);
    }
    mesh.addInstances(150);
    mesh.playAnimationAt(150, 0);
    mesh.playAnimationAt(150, 1, 0, 1, LoopRepeat, 1);
    mesh.removeInstances(150);
    mesh.addInstances(1);
    expect(mesh.getAnimationClipAt(150)).toBe(-1);
    expect(shown(mesh, 150)).toEqual([0, 0]);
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
      [199, () => { mesh.setMorphAt(199, source([0.5, 0.5])); }]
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

  it('shares records, bake and clock of the owner with its LOD levels', () => {
    const { mesh, geometry } = baked(0, 1);
    mesh.addLOD(geometryOf({ width: 0.2 }), material(), 10);
    mesh.addShadowLOD(geometryOf({ width: 0.1, targets: 1 }));
    const objects = (mesh.LODInfo as NonNullable<typeof mesh.LODInfo>).objects;
    mesh.playAnimationAt(0, 0, 0, 1, LoopOnce);
    mesh.animationTime = 0.25;
    for (const level of objects) {
      expect(level.animationTime).toBe(0.25);
      expect(level.animationBake).toBe(mesh.animationBake);
      expect(level.animationsBuffer).toBe(mesh.animationsBuffer);
      expectClose(shown(level, 0), mixerWeights(swayClip(), 0.25, geometry));
    }
  });
});

describe('morph baked bounds', () => {
  /** Positions of every vertex of `geometry` morphed with `weights`, by Mesh.getVertexPosition. */
  function morphedVertices(geometry: BufferGeometry, weights: readonly number[]): Vector3[] {
    const mesh = new Mesh(geometry);
    mesh.morphTargetInfluences = weights.slice();
    const result: Vector3[] = [];
    for (let i = 0, l = geometry.getAttribute('position').count; i < l; i++) result.push(mesh.getVertexPosition(i, new Vector3()));
    return result;
  }

  /** Every vertex at every frame of `clip`, between frames and blended with a second clip. */
  function sampledVertices(geometry: BufferGeometry, clips: Array<[AnimationClip, number]>): Vector3[] {
    const result: Vector3[] = [];
    for (const [clip, fps] of clips) {
      for (let t = 0; t <= clip.duration + 1e-9; t += clip.duration / 17) result.push(...morphedVertices(geometry, referenceWeights(clip, fps, t, LoopOnce, geometry)));
    }
    const [a, b] = clips;
    for (const weight of [0.2, 0.5, 0.9]) {
      result.push(...morphedVertices(geometry, lerp(referenceWeights(a[0], a[1], 0.37, LoopOnce, geometry), referenceWeights(b[0], b[1], 0.41, LoopOnce, geometry), weight)));
    }
    return result;
  }

  function expectContains(box: Box3, points: Vector3[]): void {
    const expanded = box.clone().expandByScalar(1e-5);
    const outside = points.filter((point) => !expanded.containsPoint(point));
    expect(outside.length).toBe(0);
  }

  it.each([true, false])('culling box contains the geometry box and every frame, also beyond the weight contract (relative=%s)', (relative) => {
    const geometry = geometryOf({ relative });
    geometry.computeBoundingBox();
    const mesh = create(geometry, {}, 1);
    const library = bakeOf(geometry);
    library.addClip(reachClip(), 4);
    library.addClip(swayClip(), 4);
    mesh.setAnimationBake(library);
    const box = mesh.getCullingBox();
    expect(box.containsBox(geometry.boundingBox as Box3)).toBe(true);
    const reach = morphedVertices(geometry, mixerWeights(reachClip(), 1, geometry));
    expect(reach.some((point) => !(geometry.boundingBox as Box3).containsPoint(point))).toBe(true);
    expectContains(box, sampledVertices(geometry, [[reachClip(), 4], [swayClip(), 4]]));
    mesh.computeBoundingBox();
    const instanceBox = new Box3().setFromPoints(reach).applyMatrix4(mesh.getMatrixAt(0, new Matrix4()));
    expect((mesh.boundingBox as Box3).containsBox(instanceBox)).toBe(true);
  });

  it('skips level geometries without position targets and bounds an owner geometry without them by the geometry alone', () => {
    const geometry = geometryOf();
    const plain = geometryOf({ width: 0.2 });
    plain.morphAttributes = {};
    const mesh = create(geometry, {}, 1);
    mesh.addLOD(plain, material(), 10);
    const library = bakeOf(geometry);
    library.addClip(reachClip(), 4);
    mesh.setAnimationBake(library);
    const rigid = geometryOf({ width: 0.1 });
    rigid.morphAttributes = {};
    mesh.addShadowLOD(rigid);
    expect(library.getVertexFramesByteLength(plain)).toBe(0);
    expect(mesh.getCullingBox().max.x).toBeGreaterThan(3);
    const replacement = geometryOf({ width: 0.3 });
    replacement.morphAttributes = {};
    replacement.computeBoundingBox();
    replacement.computeBoundingSphere();
    mesh.geometry = replacement;
    expect(mesh.getCullingBox().equals(replacement.boundingBox as Box3)).toBe(true);
    expect(mesh.getCullingSphere().equals(replacement.boundingSphere as Sphere)).toBe(true);
  });

  it('includes frames added later when they are added, shared by LOD levels', () => {
    const geometry = geometryOf();
    const mesh = create(geometry, {}, 1);
    mesh.addLOD(geometryOf({ width: 0.2 }), material(), 10);
    const library = bakeOf(geometry);
    library.addClip(swayClip(), 4);
    mesh.setAnimationBake(library);
    library.addClip(reachClip(), 4);
    expectContains(mesh.getCullingBox(), morphedVertices(geometry, mixerWeights(reachClip(), 1, geometry)));
    for (const level of mesh.LODInfo?.objects ?? []) expect(level.getCullingBox().equals(mesh.getCullingBox())).toBe(true);
  });

  /** Orthographic camera looking down -z at a 0.5 x 2 window centered at (x, y). */
  function window(x: number, y = 0.5): OrthographicCamera {
    const camera = new OrthographicCamera(-0.25, 0.25, 1, -1, 0.1, 20);
    camera.position.set(x, y, 5);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    return camera;
  }

  it.each([false, true])('culls instances by the baked bounds (BVH=%s)', (bvh) => {
    const geometry = geometryOf();
    const mesh = create(geometry, { capacity: 8 }, 2);
    const library = bakeOf(geometry);
    library.addClip(reachClip(), 4);
    mesh.setAnimationBake(library);
    mesh.updateMatrixWorld();
    mesh.playAnimationAt(1, 0, 1, 1, LoopOnce);
    if (bvh) mesh.computeBVH();
    mesh.performFrustumCulling(window(3.75));
    expect(Array.from(mesh._indexBuffer.array.subarray(0, mesh.count)).sort()).toEqual([0, 1]);
    mesh.performFrustumCulling(window(-3.75));
    expect(mesh.count).toBe(0);
  });

  function leafOf(mesh: InstancedMesh2, id = 0): Box3 {
    const node = (mesh.bvh as NonNullable<InstancedMesh2['bvh']>).nodes[id];
    if (node === undefined) throw new Error(`Missing leaf of ${String(id)}`);
    const box = node.box as Float32Array;
    return new Box3(new Vector3(box[0], box[2], box[4]), new Vector3(box[1], box[3], box[5]));
  }

  it.each([false, true])('culls and raycasts an off-center bake without rebuilding the BVH or warning again (sphere=%s)', (getBBoxFromBSphere) => {
    const geometry = geometryOf();
    const mesh = create(geometry, { capacity: 8 }, 2);
    mesh.setMatrixAt(1, new Matrix4().makeTranslation(3, 0, 0));
    const library = bakeOf(geometry);
    library.addClip(reachClip(), 4);
    mesh.setAnimationBake(library);
    mesh.updateMatrixWorld();
    expect(mesh.getCullingSphere().center.length()).toBeGreaterThan(0);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mesh.computeBVH({ getBBoxFromBSphere });
    const rebuild = vi.spyOn(mesh.bvh as NonNullable<InstancedMesh2['bvh']>, 'create');
    for (const x of [3.75, -3.75, 0, 3.75]) mesh.performFrustumCulling(window(x));
    expect(Array.from(mesh._indexBuffer.array.subarray(0, mesh.count)).sort()).toEqual([0, 1]);
    mesh.raycast(new Raycaster(new Vector3(0, 0.5, 5), new Vector3(0, 0, -1)), []);
    expect(rebuild).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(getBBoxFromBSphere ? 1 : 0);
  });

  it('rebuilds the BVH once when frames are added to the bake, and follows replaced and removed bakes', () => {
    const geometry = geometryOf();
    geometry.computeBoundingBox();
    const mesh = create(geometry, { capacity: 8 }, 1);
    const library = bakeOf(geometry);
    library.addClip(swayClip(), 4);
    mesh.setAnimationBake(library);
    mesh.updateMatrixWorld();
    mesh.computeBVH();
    const rebuild = vi.spyOn(mesh.bvh as NonNullable<InstancedMesh2['bvh']>, 'create');
    const reach = morphedVertices(geometry, mixerWeights(reachClip(), 1, geometry));
    expect(reach.some((point) => !leafOf(mesh).containsPoint(point))).toBe(true);
    library.addClip(reachClip(), 4);
    expect(rebuild).toHaveBeenCalledOnce();
    expectContains(leafOf(mesh), reach);
    mesh.performFrustumCulling(window(3.75));
    mesh.performFrustumCulling(window(3.75, 1));
    expect(mesh.count).toBe(1);
    expect(rebuild).toHaveBeenCalledOnce();

    const other = bakeOf(geometry);
    other.addClip(swayClip(), 4);
    mesh.setAnimationBake(other);
    expect(rebuild).toHaveBeenCalledTimes(2);
    expect(leafOf(mesh).max.x).toBeLessThan(3);
    library.addClip(pulseClip(), 10);
    expect(rebuild).toHaveBeenCalledTimes(2);
    other.addClip(reachClip(), 4);
    expect(rebuild).toHaveBeenCalledTimes(3);
    expectContains(leafOf(mesh), reach);
    mesh.setAnimationBake(null);
    expect(rebuild).toHaveBeenCalledTimes(4);
    expect(leafOf(mesh).containsBox(geometry.boundingBox as Box3)).toBe(true);
    expect(leafOf(mesh).max.x).toBeLessThan((geometry.boundingBox as Box3).max.x + 1e-5);
  });

  it('keeps the bounds of copies and of replaced geometries up to date', () => {
    const geometry = geometryOf();
    const mesh = create(geometry, {}, 1);
    const library = bakeOf(geometry);
    library.addClip(swayClip(), 4);
    mesh.setAnimationBake(library);
    const copy = mesh.clone();
    meshes.push(copy);
    expect(copy.getCullingBox().equals(mesh.getCullingBox())).toBe(true);
    library.addClip(reachClip(), 4);
    expect(copy.getCullingBox().equals(mesh.getCullingBox())).toBe(true);
    expectContains(copy.getCullingBox(), morphedVertices(geometry, mixerWeights(reachClip(), 1, geometry)));

    const target = create(geometry, {}, 1);
    const own = bakeOf(geometry);
    own.addClip(swayClip(), 4);
    target.setAnimationBake(own);
    target.copy(mesh);
    expect(target.getCullingBox().equals(mesh.getCullingBox())).toBe(true);
    const version = target._selectionVersion;
    own.addClip(pulseClip(), 10);
    expect(target._selectionVersion).toBe(version);
    library.addClip(pulseClip(), 10);
    expect(target._selectionVersion).toBeGreaterThan(version);

    const wide = geometryOf({ width: 3 });
    const reference = create(wide, {}, 1);
    reference.setAnimationBake(library);
    mesh.geometry = wide;
    expect(mesh.getCullingBox().equals(reference.getCullingBox())).toBe(true);
    expect(mesh.getCullingSphere().equals(reference.getCullingSphere())).toBe(true);
  });

  it('stops updating a disposed mesh and its released geometry until setAnimationBake registers it again', () => {
    const geometry = geometryOf();
    const mesh = create(geometry, {}, 1);
    const library = bakeOf(geometry);
    library.addClip(swayClip(), 4);
    mesh.setAnimationBake(library);
    const other = geometryOf({ width: 0.2 });
    const live = create(other, {}, 1);
    live.setAnimationBake(library);
    const built = (library as unknown as { _built: Array<{ geometry: BufferGeometry }> })._built;
    mesh.dispose();
    geometry.dispose();
    const version = mesh._selectionVersion;
    library.addClip(reachClip(), 4);
    expect(mesh._selectionVersion).toBe(version);
    expect(built.map((frames) => frames.geometry)).toEqual([other]);
    expectContains(live.getCullingBox(), morphedVertices(other, mixerWeights(reachClip(), 1, other)));

    mesh.setAnimationBake(library);
    const reach = morphedVertices(geometry, mixerWeights(reachClip(), 1, geometry));
    expectContains(mesh.getCullingBox(), reach);
    const registered = mesh._selectionVersion;
    library.addClip(pulseClip(), 10);
    expect(mesh._selectionVersion).toBeGreaterThan(registered);
  });

  /** Perspective camera looking down -z whose frustum crosses z = 0 in a 0.5 x 2 window centered at (x, 0.5). */
  function perspectiveWindow(x: number): PerspectiveCamera {
    const camera = new PerspectiveCamera(2 * MathUtils.radToDeg(Math.atan(0.2)), 0.25, 0.1, 20);
    camera.position.set(x, 0.5, 5);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    return camera;
  }

  it.each([false, true])('culls LOD levels by frames added later through the BVH (shadow=%s)', (shadow) => {
    const geometry = geometryOf();
    const mesh = create(geometry, { capacity: 8 }, 2);
    mesh.addLOD(geometryOf({ width: 0.2 }), material(), 10);
    mesh.addShadowLOD(geometryOf({ width: 0.1 }));
    const library = bakeOf(geometry);
    library.addClip(swayClip(), 4);
    mesh.setAnimationBake(library);
    mesh.updateMatrixWorld();
    mesh.computeBVH();
    const camera = perspectiveWindow(3.75);
    const cameraLOD = shadow ? perspectiveWindow(3.75) : camera;
    const info = mesh.LODInfo as NonNullable<InstancedMesh2['LODInfo']>;
    const levels = (shadow ? info.shadowRender : info.render)?.levels ?? [];
    const drawn = (): number => levels.reduce((sum, level) => sum + level.object.count, 0);
    expect(levels.length).toBeGreaterThan(0);
    mesh.performFrustumCulling(camera, cameraLOD);
    expect(drawn()).toBe(0);
    library.addClip(reachClip(), 4);
    const bvh = mesh.bvh as NonNullable<InstancedMesh2['bvh']>;
    const rebuild = vi.spyOn(bvh, 'create');
    const culling = vi.spyOn(bvh, 'frustumCullingLOD');
    mesh.performFrustumCulling(camera, cameraLOD);
    expect(drawn()).toBe(2);
    expect(culling).toHaveBeenCalledOnce();
    expect(rebuild).not.toHaveBeenCalled();
  });
});

describe('morph baked raycasting', () => {
  interface Hit { id: number | undefined; distance: number; point: number[]; faceIndex: number | null | undefined }

  function sortHits(hits: Hit[]): Hit[] {
    return hits.sort((a, b) => a.distance - b.distance || (a.id ?? -1) - (b.id ?? -1) || (a.faceIndex ?? -1) - (b.faceIndex ?? -1));
  }

  /**
   * `Mesh.raycast` per visible instance with independently computed weights. `Mesh.raycast` rejects rays that miss the geometry
   * bounds before reading triangles, and baked weights may move vertices outside them: the reference tests every triangle.
   */
  function reference(mesh: InstancedMesh2, raycaster: Raycaster, weightsOf: (id: number) => number[]): Hit[] {
    const hits: Hit[] = [];
    const geometry = mesh.geometry;
    const box = geometry.boundingBox;
    const sphere = geometry.boundingSphere;
    geometry.boundingBox = new Box3(new Vector3(-1e6, -1e6, -1e6), new Vector3(1e6, 1e6, 1e6));
    geometry.boundingSphere = new Sphere(new Vector3(), 2e6);
    try {
      for (let id = 0; id < mesh._instanceIdEnd; id++) {
        if (!mesh.getActiveAndVisibilityAt(id)) continue;
        const ordinary = new Mesh(geometry, mesh.material);
        ordinary.morphTargetInfluences = weightsOf(id);
        ordinary.matrixWorld.multiplyMatrices(mesh.matrixWorld, mesh.getMatrixAt(id, new Matrix4()));
        for (const hit of raycaster.intersectObject(ordinary, false)) hits.push({ id, distance: hit.distance, point: hit.point.toArray(), faceIndex: hit.faceIndex });
      }
    } finally {
      geometry.boundingBox = box;
      geometry.boundingSphere = sphere;
    }
    return sortHits(hits);
  }

  function actual(mesh: InstancedMesh2, raycaster: Raycaster): Hit[] {
    const hits: Intersection[] = [];
    mesh.raycast(raycaster, hits);
    for (const hit of hits) expect(hit.object).toBe(mesh);
    return sortHits(hits.map((hit) => ({ id: hit.instanceId, distance: hit.distance, point: hit.point.toArray(), faceIndex: hit.faceIndex })));
  }

  /** Rays along z over every instance slot; returns the hits outside the unmorphed strip (|x| > 0.2 in instance space). */
  function compareRays(mesh: InstancedMesh2, weightsOf: (id: number) => number[]): number {
    let morphedOnly = 0;
    for (let id = 0; id < mesh._instanceIdEnd; id++) {
      for (const x of [-0.31, 0.04, 0.29, 0.58, 0.87, 1.6, 2.9, 3.7]) {
        for (const y of [-0.6, 0.1, 0.55, 0.85]) {
          const origin = new Vector3(x, y, 5).applyMatrix4(mesh.getMatrixAt(id, new Matrix4())).applyMatrix4(mesh.matrixWorld);
          const target = new Vector3(x, y, 0).applyMatrix4(mesh.getMatrixAt(id, new Matrix4())).applyMatrix4(mesh.matrixWorld);
          const ray = new Raycaster(origin, target.sub(origin).normalize());
          const expected = reference(mesh, ray, weightsOf);
          if (Math.abs(x) > 0.2) morphedOnly += expected.length;
          const hits = actual(mesh, ray);
          expect(hits.map((hit) => [hit.id, hit.faceIndex])).toEqual(expected.map((hit) => [hit.id, hit.faceIndex]));
          for (let i = 0; i < expected.length; i++) {
            expect(hits[i].distance).toBeCloseTo(expected[i].distance, 4);
            for (let k = 0; k < 3; k++) expect(hits[i].point[k]).toBeCloseTo(expected[i].point[k], 4);
          }
        }
      }
    }
    return morphedOnly;
  }

  it.each([false, true])('hits the shown shape like Mesh.raycast (BVH=%s)', (bvh) => {
    const geometry = geometryOf();
    const parent = new Group();
    parent.position.set(0.5, -0.5, 1);
    parent.rotation.set(0, 0.2, 0.1);
    parent.scale.set(1.5, 1.5, -1.5);
    const mesh = create(geometry, { capacity: 8 }, 5);
    parent.add(mesh);
    for (let id = 0; id < 5; id++) mesh.setMatrixAt(id, new Matrix4().makeTranslation(id * 6 - 12, 0, 0));
    parent.updateMatrixWorld(true);
    const library = bakeOf(geometry);
    library.addClip(swayClip(), 4);
    library.addClip(reachClip(), 4);
    mesh.setAnimationBake(library, 1);
    mesh.animationTime = 2;
    mesh.playAnimationAt(0, 0, 0.3, 1, LoopOnce);
    mesh.playAnimationAt(1, 1, 0.9, 1, LoopOnce);
    mesh.playAnimationAt(2, 0, 0.1, 1, LoopRepeat);
    mesh.playAnimationAt(2, 1, 1, 1, LoopOnce, 0.5);
    mesh.setMorphAt(3, source([0.5, 1]));
    mesh.playAnimationAt(4, 1, 1, 1, LoopOnce);
    mesh.setVisibilityAt(4, false);
    mesh.animationTime = 2.25;
    const weights = [
      referenceWeights(swayClip(), 4, 0.55, LoopOnce, geometry),
      referenceWeights(reachClip(), 4, 1, LoopOnce, geometry),
      lerp(referenceWeights(swayClip(), 4, 0.35, LoopRepeat, geometry), referenceWeights(reachClip(), 4, 1, LoopOnce, geometry), 0.5),
      [0.5, 1],
      [0, 0]
    ];
    if (bvh) mesh.computeBVH();
    expect(compareRays(mesh, (id) => weights[id])).toBeGreaterThan(8);
    mesh.removeInstances(1);
    expect(compareRays(mesh, (id) => weights[id])).toBeGreaterThan(4);
  });

  it('hits the shape of a nested fade like Mesh.raycast', () => {
    const geometry = geometryOf();
    const mesh = create(geometry, {}, 2);
    mesh.setMatrixAt(1, new Matrix4().makeTranslation(6, 0, 0));
    mesh.updateMatrixWorld();
    const library = bakeOf(geometry);
    library.addClip(swayClip(), 4);
    library.addClip(reachClip(), 4);
    mesh.setAnimationBake(library, 2);
    for (let id = 0; id < 2; id++) {
      mesh.animationTime = 0;
      mesh.playAnimationAt(id, 1, 0.2, 1, LoopOnce);
      mesh.animationTime = 1;
      mesh.playAnimationAt(id, 0, 0.1, 1, LoopRepeat, 1);
      mesh.animationTime = 1.4;
      mesh.playAnimationAt(id, 1, 0.9, 1, LoopOnce, 1);
    }
    mesh.animationTime = 1.7;
    const weights = lerp(
      lerp(referenceWeights(reachClip(), 4, 1.9, LoopOnce, geometry), referenceWeights(swayClip(), 4, 0.8, LoopRepeat, geometry), 0.7),
      referenceWeights(reachClip(), 4, 1.2, LoopOnce, geometry), 0.3
    );
    expect(compareRays(mesh, () => weights)).toBeGreaterThan(4);
  });

  it('ignores mesh-level influences once a morph bake is set', () => {
    const geometry = geometryOf();
    const mesh = create(geometry, {}, 2);
    mesh.setMatrixAt(1, new Matrix4().makeTranslation(6, 0, 0));
    mesh.morphTargetInfluences = [1, 1];
    const library = bakeOf(geometry);
    library.addClip(swayClip(), 4);
    mesh.setAnimationBake(library);
    mesh.updateMatrixWorld();
    mesh.playAnimationAt(1, 0, 0.5, 1, LoopOnce);
    expect(compareRays(mesh, (id) => id === 0 ? [0, 0] : mixerWeights(swayClip(), 0.5, geometry))).toBeGreaterThan(0);
  });
});
