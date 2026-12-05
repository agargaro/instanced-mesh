import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AnimationClip, Bone, BufferGeometry, DataUtils, Float32BufferAttribute, FloatType, Group, HalfFloatType, Mesh, MeshBasicMaterial, NumberKeyframeTrack, Quaternion,
  QuaternionKeyframeTrack, Skeleton, Vector3
} from 'three';
import type { DataTexture, Material } from 'three';
import { InstancedMesh2, MorphAnimationBake, SkeletalAnimationBake, uninstallInstancedRenderer } from '../../src/index.js';
import type { MorphAnimationBakeData } from '../../src/index.js';
import { prepareBufferContext } from '../helpers/prepareBufferContext.js';
import {
  SOURCE_NAME, frameCountOf, frameTexels, mixerWeights, nearestHalf, pulseClip, sourceMesh, strideOf, stripGeometry, swayClip
} from '../helpers/morphAnimation.js';
import type { StripOptions } from '../helpers/morphAnimation.js';

const TEXTURE_WIDTH = 2048;
const MAX_TEXELS = 2048 * 2048;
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

function bakeOf(mesh: Mesh, precision?: 'full' | 'half'): MorphAnimationBake {
  const result = new MorphAnimationBake(mesh, precision === undefined ? undefined : { precision });
  resources.push(result);
  return result;
}

function create(geometry: BufferGeometry, count = 1): InstancedMesh2 {
  const material = new MeshBasicMaterial();
  resources.push(material);
  const mesh = new InstancedMesh2(geometry, material, { capacity: 4 });
  meshes.push(mesh);
  if (count > 0) mesh.addInstances(count);
  return mesh;
}

/** Geometry of `count` vertices without normals, with two zero position targets: one texel per vertex and frame. */
function wideGeometry(count: number): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(new Float32Array(count * 3), 3));
  geometry.morphAttributes.position = [new Float32BufferAttribute(new Float32Array(count * 3), 3), new Float32BufferAttribute(new Float32Array(count * 3), 3)];
  geometry.morphTargetsRelative = true;
  resources.push(geometry);
  return geometry;
}

function float32(values: readonly number[]): number[] {
  return values.map((value) => Math.fround(value));
}

/** Weights of every frame of `clip` at `fps`, sampled by an independent mixer. */
function sampledFrames(clip: AnimationClip, fps: number, geometry: BufferGeometry): number[] {
  const frames = frameCountOf(clip.duration, fps);
  const step = clip.duration / (frames - 1);
  const result: number[] = [];
  for (let k = 0; k < frames; k++) result.push(...mixerWeights(clip, k * step, geometry));
  return result;
}

function expectNear(actual: ArrayLike<number>, expected: ArrayLike<number>, tolerance = 1e-6): void {
  expect(actual.length).toBe(expected.length);
  const wrong: number[] = [];
  for (let i = 0; i < expected.length; i++) {
    if (Math.abs(actual[i] - expected[i]) > tolerance * Math.max(1, Math.abs(expected[i]))) wrong.push(i);
  }
  expect(wrong).toEqual([]);
}

/** Values of frame `frame` of the vertex frames of `geometry` in `texture`, decoded from half floats when needed. */
function textureFrame(texture: DataTexture, geometry: BufferGeometry, frame: number): number[] {
  const size = geometry.getAttribute('position').count * strideOf(geometry) * 4;
  const data = texture.image.data as Float32Array | Uint16Array;
  const values = Array.from(data.subarray(frame * size, (frame + 1) * size));
  return data instanceof Uint16Array ? values.map((value) => DataUtils.fromHalfFloat(value)) : values;
}

describe('MorphAnimationBake sampling', () => {
  it('samples clips at uniformly spaced frames equal to mixer influences, restoring the mesh', () => {
    const geometry = geometryOf();
    const source = sourceMesh(geometry);
    source.morphTargetInfluences = [0.3, 0.7];
    const library = bakeOf(source);
    expect(library.isMorphAnimationBake).toBe(true);
    expect(library.mesh).toBe(source);
    expect(library.targetCount).toBe(2);
    expect(library.precision).toBe('full');
    expect(library.clipCount).toBe(0);
    expect(library.frameCount).toBe(0);

    expect(library.addClip(swayClip(), 4)).toBe(0);
    expect(library.addClip(pulseClip(), 10)).toBe(1);
    expect(source.morphTargetInfluences).toEqual([0.3, 0.7]);
    expect(library.clipCount).toBe(2);
    expect(library.getClipDuration(0)).toBe(1);
    expect(library.getClipDuration(1)).toBeCloseTo(0.6, 6);
    expect(library.getClipFrameCount(0)).toBe(5);
    expect(library.getClipFrameCount(1)).toBe(frameCountOf(0.6, 10));
    expect(library.frameCount).toBe(5 + frameCountOf(0.6, 10));
    expect(Array.from(library.getClipFrames(0))).toEqual(float32(sampledFrames(swayClip(), 4, geometry)));
    expect(Array.from(library.getClipFrames(1))).toEqual(float32(sampledFrames(pulseClip(), 10, geometry)));
  });

  it('samples at 30 frames per second by default and bakes a clip of zero duration as two equal frames', () => {
    const geometry = geometryOf();
    const library = bakeOf(sourceMesh(geometry));
    library.addClip(swayClip());
    expect(library.getClipFrameCount(0)).toBe(31);
    const still = new AnimationClip('still', 0, [new NumberKeyframeTrack(`${SOURCE_NAME}.morphTargetInfluences`, [0], [0.5, 0.25])]);
    expect(library.addClip(still)).toBe(1);
    expect(library.getClipFrameCount(1)).toBe(2);
    expect(Array.from(library.getClipFrames(1))).toEqual([0.5, 0.25, 0.5, 0.25]);
  });

  it('samples from the mesh by default or from a root that contains it, ignoring tracks of other nodes', () => {
    const geometry = geometryOf();
    const source = sourceMesh(geometry);
    const root = new Group();
    root.name = 'model';
    root.add(source);
    const library = bakeOf(source);
    library.addClip(swayClip(), 4);
    library.addClip(swayClip(), 4, root);
    const mixed = new AnimationClip('mixed', 1, [
      ...swayClip().tracks,
      new QuaternionKeyframeTrack('mid.quaternion', [0, 1], [...new Quaternion().toArray(), ...new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 1).toArray()])
    ]);
    library.addClip(mixed, 4, root);
    const expected = Array.from(library.getClipFrames(0));
    expect(Array.from(library.getClipFrames(1))).toEqual(expected);
    expect(Array.from(library.getClipFrames(2))).toEqual(expected);
  });

  it('rejects clips that animate no influences of the mesh under the root, leaving state intact', () => {
    const geometry = geometryOf();
    const source = sourceMesh(geometry);
    const library = bakeOf(source);
    library.addClip(swayClip(), 4);
    const other = new Group();
    other.add(sourceMesh(geometry));
    const clips = [
      new AnimationClip('bones', 1, [new QuaternionKeyframeTrack(`${SOURCE_NAME}.quaternion`, [0, 1], [0, 0, 0, 1, 0, 0, 0, 1])]),
      new AnimationClip('ghost', 1, [new NumberKeyframeTrack('ghost.morphTargetInfluences', [0, 1], [0, 0, 1, 1])]),
      new AnimationClip('empty', 1, [])
    ];
    for (const clip of clips) expect(() => library.addClip(clip, 4)).toThrow(Error);
    expect(() => library.addClip(swayClip(), 4, other)).toThrow(Error);
    expect(library.clipCount).toBe(1);
    expect(library.frameCount).toBe(5);
  });
});

describe('MorphAnimationBake frames and offline data', () => {
  it('adds frames, names clips, finds them by name and exports frames that addFrames reproduces exactly', () => {
    const geometry = geometryOf();
    const library = bakeOf(sourceMesh(geometry));
    const weights = new Float32Array([9, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6]);
    expect(library.addFrames(weights.subarray(1), 3, 2, 'manual')).toBe(0);
    expect(library.addClip(swayClip(), 4)).toBe(1);
    expect(library.addFrames([1, 1, 0, 0], 2, 0)).toBe(2);
    expect(library.getClipName(0)).toBe('manual');
    expect(library.getClipName(1)).toBe('sway');
    expect(library.getClipName(2)).toBe('');
    expect(library.getClipIndex('sway')).toBe(1);
    expect(library.getClipIndex('missing')).toBe(-1);
    expect(library.getClipDuration(0)).toBe(2);
    expect(Array.from(library.getClipFrames(0))).toEqual(Array.from(weights.subarray(1)));

    const target = new Float32Array(3 + 10);
    expect(library.getClipFrames(1, target, 3)).toBe(target);
    expect(Array.from(target.subarray(3))).toEqual(Array.from(library.getClipFrames(1)));
    const copy = bakeOf(sourceMesh(geometry));
    for (let clip = 0; clip < library.clipCount; clip++) {
      copy.addFrames(library.getClipFrames(clip), library.getClipFrameCount(clip), library.getClipDuration(clip), library.getClipName(clip));
      expect(Array.from(copy.getClipFrames(clip))).toEqual(Array.from(library.getClipFrames(clip)));
    }
  });

  it('rejects invalid meshes, precisions, rates, frames and clip indices, leaving state intact', () => {
    const geometry = geometryOf();
    const source = sourceMesh(geometry);
    expect(() => new MorphAnimationBake(new Mesh())).toThrow(RangeError);
    const empty = new Mesh();
    empty.morphTargetInfluences = [];
    expect(() => new MorphAnimationBake(empty)).toThrow(RangeError);
    for (const precision of ['double', ''] as never[]) expect(() => new MorphAnimationBake(source, { precision })).toThrow(RangeError);

    const library = bakeOf(source);
    library.addClip(swayClip(), 4);
    for (const fps of [0, -1, Number.NaN, Infinity]) expect(() => library.addClip(swayClip(), fps)).toThrow(RangeError);
    for (const duration of [-1, Number.NaN, Infinity]) {
      const clip = swayClip();
      clip.duration = duration;
      expect(() => library.addClip(clip, 4)).toThrow(RangeError);
    }
    expect(() => library.addFrames([0, 0], 1, 1)).toThrow(RangeError);
    expect(() => library.addFrames([0, 0, 0, 0, 0, 0], 2.5, 1)).toThrow(RangeError);
    expect(() => library.addFrames([0, 0, 0, 0], 2, -1)).toThrow(RangeError);
    expect(() => library.addFrames([0, 0, 0, 0], 2, Number.NaN)).toThrow(RangeError);
    expect(() => library.addFrames([0, 0, 0], 2, 1)).toThrow('"frames" must contain targetCount weights per frame.');
    expect(() => library.addFrames([0, Number.NaN, 0, 0], 2, 1)).toThrow('"frames" must contain finite values.');
    expect(() => library.addFrames([0, 0, Infinity, 0], 2, 1)).toThrow(RangeError);
    for (const clip of [-1, 1, 0.5]) {
      expect(() => library.getClipDuration(clip)).toThrow(RangeError);
      expect(() => library.getClipFrameCount(clip)).toThrow(RangeError);
      expect(() => library.getClipName(clip)).toThrow(RangeError);
      expect(() => library.getClipFrames(clip)).toThrow(RangeError);
    }
    expect(() => library.getClipFrames(0, new Float32Array(9))).toThrow(RangeError);
    expect(() => library.getClipFrames(0, new Float32Array(10), 1)).toThrow(RangeError);
    expect(() => library.getClipFrames(0, new Float32Array(20), -1)).toThrow(RangeError);
    expect(() => library.getClipFrames(0, new Float32Array(20), 0.5)).toThrow(RangeError);
    expect(library.clipCount).toBe(1);
    expect(library.frameCount).toBe(5);
  });

  it('exports copies of the weights, target names and clip table, which fromData restores bit for bit', () => {
    const geometry = geometryOf();
    const source = sourceMesh(geometry);
    const library = bakeOf(source);
    library.addClip(swayClip(), 4);
    library.addClip(pulseClip(), 10);
    library.addFrames([0.5, 0.5, 0.25, 0.75], 2, 0, 'still');
    const data = library.toData();
    expect(data.targetNames).toEqual(['lean', 'widen']);
    expect(data.clips).toEqual([
      { name: 'sway', frameCount: 5, duration: 1 },
      { name: 'pulse', frameCount: frameCountOf(0.6, 10), duration: library.getClipDuration(1) },
      { name: 'still', frameCount: 2, duration: 0 }
    ]);
    expect(data.frames).toBeInstanceOf(Float32Array);
    expect(data.frames.length).toBe(library.frameCount * 2);
    const restored = MorphAnimationBake.fromData(sourceMesh(geometry), data);
    resources.push(restored);
    data.frames[0] = 42;
    expect(library.getClipFrames(0)[0]).toBe(0);
    expect(restored.getClipFrames(0)[0]).toBe(0);
    expect(restored.toData().clips).toEqual(library.toData().clips);
    for (let clip = 0; clip < 3; clip++) expect(Array.from(restored.getClipFrames(clip))).toEqual(Array.from(library.getClipFrames(clip)));
    expectNear(textureFrame(restored.getVertexTexture(geometry), geometry, 3), textureFrame(library.getVertexTexture(geometry), geometry, 3), 0);

    const unnamed = new Mesh();
    unnamed.morphTargetInfluences = [0, 0];
    const anonymous = bakeOf(unnamed);
    anonymous.addFrames([0, 0, 1, 1], 2, 1);
    expect(anonymous.toData().targetNames).toEqual(['', '']);

    const emptyData = bakeOf(source).toData();
    const emptyBake = MorphAnimationBake.fromData(source, emptyData);
    resources.push(emptyBake);
    expect(emptyBake.clipCount).toBe(0);
  });

  it('rejects data of other targets, inconsistent lengths, invalid clips and non-finite weights', () => {
    const geometry = geometryOf();
    const source = sourceMesh(geometry);
    const library = bakeOf(source);
    library.addClip(swayClip(), 4);
    const valid = library.toData();
    const variants: Array<[MorphAnimationBakeData, ErrorConstructor | RangeErrorConstructor]> = [
      [{ ...valid, targetNames: ['widen', 'lean'] }, Error],
      [{ ...valid, targetNames: ['lean'] }, Error],
      [{ ...valid, frames: valid.frames.slice(1) }, RangeError],
      [{ ...valid, clips: [{ name: 'sway', frameCount: 1, duration: 1 }] }, RangeError],
      [{ ...valid, clips: [{ name: 'sway', frameCount: 5, duration: -1 }] }, RangeError],
      [{ ...valid, clips: [{ name: 'sway', frameCount: 4.5, duration: 1 }] }, RangeError],
      [{ ...valid, frames: Float32Array.from(valid.frames, (value, i) => i === 3 ? Number.NaN : value) }, RangeError]
    ];
    for (const [data, error] of variants) expect(() => MorphAnimationBake.fromData(source, data)).toThrow(error);
  });

  it('flags both bake kinds with both flags', () => {
    const skeletal = new SkeletalAnimationBake(new Skeleton([new Bone()]));
    resources.push(skeletal);
    const morph = bakeOf(sourceMesh(geometryOf()));
    expect([skeletal.isSkeletalAnimationBake, skeletal.isMorphAnimationBake]).toEqual([true, false]);
    expect([morph.isSkeletalAnimationBake, morph.isMorphAnimationBake]).toEqual([false, true]);
  });
});

describe('vertex frames', () => {
  it.each([
    ['relative positions', { relative: true }],
    ['absolute positions', { relative: false }],
    ['normals', { relative: true, normals: true }],
    ['normals and colors', { relative: true, normals: true, colors: true }],
    ['absolute colors without normals', { relative: false, colors: true }]
  ] as Array<[string, StripOptions]>)('store the weighted target sums of every frame in a 2048-wide float texture (%s)', (_name, options) => {
    const geometry = geometryOf(options);
    const library = bakeOf(sourceMesh(geometry));
    library.addClip(swayClip(), 4);
    library.addClip(pulseClip(), 10);
    const texture = library.getVertexTexture(geometry);
    const stride = strideOf(geometry);
    const texels = library.frameCount * geometry.getAttribute('position').count * stride;
    expect(texture.type).toBe(FloatType);
    expect(texture.image.width).toBe(TEXTURE_WIDTH);
    expect(texture.image.height).toBe(Math.ceil(texels / TEXTURE_WIDTH));
    for (let clip = 0; clip < 2; clip++) {
      const frames = library.getClipFrames(clip);
      const first = clip === 0 ? 0 : 5;
      for (let k = 0; k < library.getClipFrameCount(clip); k++) {
        expectNear(textureFrame(texture, geometry, first + k), frameTexels(geometry, Array.from(frames.subarray(k * 2, k * 2 + 2))));
      }
    }
  });

  it('morph absolute targets with the stored weight sum as Mesh does', () => {
    const geometry = geometryOf({ relative: false });
    const library = bakeOf(sourceMesh(geometry));
    library.addClip(pulseClip(), 10);
    const texture = library.getVertexTexture(geometry);
    const position = geometry.getAttribute('position');
    const reference = new Mesh(geometry);
    const point = new Vector3();
    const frames = library.getClipFrames(0);
    for (let k = 0; k < library.frameCount; k++) {
      const values = textureFrame(texture, geometry, k);
      reference.morphTargetInfluences = Array.from(frames.subarray(k * 2, k * 2 + 2));
      for (let v = 0; v < position.count; v++) {
        const base = 1 - values[v * 4 + 3];
        reference.getVertexPosition(v, point);
        expectNear([position.getX(v) * base + values[v * 4], position.getY(v) * base + values[v * 4 + 1], position.getZ(v) * base + values[v * 4 + 2]], point.toArray(), 1e-5);
      }
    }
  });

  it('use only the targets both the geometry and the bake have', () => {
    const source = sourceMesh(geometryOf());
    const library = bakeOf(source);
    library.addClip(swayClip(), 4);
    for (const targets of [1, 4]) {
      const geometry = geometryOf({ targets, normals: true });
      const texture = library.getVertexTexture(geometry);
      const frames = library.getClipFrames(0);
      for (let k = 0; k < 5; k++) {
        const weights = Array.from(frames.subarray(k * 2, k * 2 + 2));
        expectNear(textureFrame(texture, geometry, k), frameTexels(geometry, weights));
        expect(textureFrame(texture, geometry, k)[3]).toBeCloseTo(targets === 1 ? weights[0] : weights[0] + weights[1], 6);
      }
    }
  });

  it('span texture rows frame after frame', () => {
    const geometry = geometryOf({ normals: true, segments: 64 });
    const library = bakeOf(sourceMesh(geometry));
    library.addClip(swayClip(), 4);
    const texels = geometry.getAttribute('position').count * 2;
    expect(texels * 2).toBeGreaterThan(TEXTURE_WIDTH);
    const texture = library.getVertexTexture(geometry);
    expect(texture.image.height).toBe(Math.ceil(texels * 5 / TEXTURE_WIDTH));
    const frames = library.getClipFrames(0);
    for (let k = 0; k < 5; k++) expectNear(textureFrame(texture, geometry, k), frameTexels(geometry, Array.from(frames.subarray(k * 2, k * 2 + 2))));
  });

  it('report their bytes in whole rows, half with precision half, and none without position targets', () => {
    const geometry = geometryOf({ normals: true, segments: 64 });
    const full = bakeOf(sourceMesh(geometry));
    const half = bakeOf(sourceMesh(geometry), 'half');
    for (const library of [full, half]) library.addClip(swayClip(), 4);
    const rows = Math.ceil(geometry.getAttribute('position').count * 2 * 5 / TEXTURE_WIDTH);
    expect(full.getVertexFramesByteLength(geometry)).toBe(rows * TEXTURE_WIDTH * 16);
    expect(half.getVertexFramesByteLength(geometry)).toBe(rows * TEXTURE_WIDTH * 8);
    expect(full.getVertexFramesByteLength(new BufferGeometry())).toBe(0);
  });

  it('round sums to the nearest half floats in an RGBA16F texture with precision half', () => {
    const geometry = geometryOf({ normals: true, colors: true });
    const full = bakeOf(sourceMesh(geometry));
    const half = bakeOf(sourceMesh(geometry), 'half');
    expect(half.precision).toBe('half');
    for (const library of [full, half]) library.addClip(pulseClip(), 10);
    const texture = half.getVertexTexture(geometry);
    expect(texture.type).toBe(HalfFloatType);
    expect(texture.image.data).toBeInstanceOf(Uint16Array);
    for (let k = 0; k < half.frameCount; k++) {
      expect(textureFrame(texture, geometry, k)).toEqual(textureFrame(full.getVertexTexture(geometry), geometry, k).map((value) => nearestHalf(value)));
    }
    expect(Array.from(half.getClipFrames(0))).toEqual(Array.from(full.getClipFrames(0)));
  });

  it('use an empty texture of the bake precision without frames or without position targets', () => {
    const geometry = geometryOf({ normals: true });
    const plain = geometryOf();
    plain.morphAttributes = {};
    for (const precision of ['full', 'half'] as const) {
      const library = bakeOf(sourceMesh(geometry), precision);
      for (const texture of [library.getVertexTexture(geometry), library.getVertexTexture(plain)]) {
        expect(texture.image.width).toBe(1);
        expect(texture.image.height).toBe(1);
        expect(texture.type).toBe(precision === 'half' ? HalfFloatType : FloatType);
      }
      expect(library.getVertexFramesByteLength(geometry)).toBe(0);
      library.addClip(swayClip(), 4);
      expect(library.getVertexTexture(geometry).image.width).toBe(TEXTURE_WIDTH);
      expect(library.getVertexTexture(plain).image.width).toBe(1);
    }
  });

  it.each(['full', 'half'] as const)('are replaced when frames are added, the previous texture disposed, and keep the earlier frames (%s)', (precision) => {
    const geometry = geometryOf({ normals: true });
    const library = bakeOf(sourceMesh(geometry), precision);
    library.addClip(swayClip(), 4);
    const first = library.getVertexTexture(geometry);
    expect(library.getVertexTexture(geometry)).toBe(first);
    const disposed = vi.fn();
    first.addEventListener('dispose', disposed);
    const before = textureFrame(first, geometry, 4);
    library.addClip(pulseClip(), 10);
    const second = library.getVertexTexture(geometry);
    expect(second).not.toBe(first);
    expect(disposed).toHaveBeenCalledTimes(1);
    expect(textureFrame(second, geometry, 4)).toEqual(before);
    expectNear(textureFrame(second, geometry, 5), frameTexels(geometry, Array.from(library.getClipFrames(1).subarray(0, 2))), precision === 'half' ? 1e-3 : 1e-6);
  });

  it('keep on the CPU only the whole rows of their frames, as float32 values or as half float bits', () => {
    const geometry = geometryOf({ normals: true, segments: 64 });
    for (const precision of ['full', 'half'] as const) {
      const library = bakeOf(sourceMesh(geometry), precision);
      library.addClip(swayClip(), 4);
      library.getVertexTexture(geometry);
      for (const fps of [10, 20, 40]) {
        library.addClip(pulseClip(), fps);
        const data = library.getVertexTexture(geometry).image.data as Float32Array | Uint16Array;
        expect(data.buffer.byteLength).toBe(library.getVertexFramesByteLength(geometry));
      }
      const stores = library.getVertexFrames(geometry) as unknown as { _floatData: Float32Array; _halfData: Uint16Array };
      expect(precision === 'half' ? stores._floatData.length : stores._halfData.length).toBe(0);
    }
  });

  it('stop tracking their geometries when the bake is disposed, and a later read builds them again', () => {
    const geometry = geometryOf({ normals: true });
    const listeners = (): number => ((geometry as unknown as { _listeners?: { dispose?: unknown[] } })._listeners?.dispose ?? []).length;
    const baseline = listeners();
    const library = bakeOf(sourceMesh(geometry));
    library.addClip(swayClip(), 4);
    const frames = library.getVertexFrames(geometry);
    const before = textureFrame(frames.getTexture(), geometry, 3);
    expect(listeners()).toBe(baseline + 1);
    library.dispose();
    expect(listeners()).toBe(baseline);
    const rebuilt = library.getVertexFrames(geometry);
    expect(rebuilt).not.toBe(frames);
    expect(listeners()).toBe(baseline + 1);
    expect(textureFrame(rebuilt.getTexture(), geometry, 3)).toEqual(before);
  });

  it('are rebuilt with every frame when their targets changed before frames were added', () => {
    const geometry = geometryOf();
    const library = bakeOf(sourceMesh(geometry));
    library.addClip(swayClip(), 4);
    library.getVertexTexture(geometry);
    geometry.morphAttributes.position = geometryOf({ width: 1 }).morphAttributes.position;
    library.addClip(pulseClip(), 10);
    const texture = library.getVertexTexture(geometry);
    const weights = [...library.getClipFrames(0), ...library.getClipFrames(1)];
    for (let k = 0; k < library.frameCount; k++) expectNear(textureFrame(texture, geometry, k), frameTexels(geometry, weights.slice(k * 2, k * 2 + 2)));
  });

  it('are rebuilt after a target list or the vertex count changes, and released with the geometry and the bake', () => {
    const geometry = geometryOf();
    const library = bakeOf(sourceMesh(geometry));
    library.addClip(swayClip(), 4);
    const first = library.getVertexTexture(geometry);
    const wider = stripGeometry({ targets: 2, width: 1 });
    resources.push(wider);
    geometry.morphAttributes.position = wider.morphAttributes.position;
    const retargeted = library.getVertexTexture(geometry);
    expect(retargeted).not.toBe(first);
    expectNear(textureFrame(retargeted, geometry, 2), frameTexels(geometry, Array.from(library.getClipFrames(0).subarray(4, 6))));
    const taller = stripGeometry({ targets: 2, segments: 8 });
    resources.push(taller);
    geometry.setAttribute('position', taller.getAttribute('position'));
    geometry.morphAttributes.position = taller.morphAttributes.position;
    const resized = library.getVertexTexture(geometry);
    expect(resized).not.toBe(retargeted);
    expectNear(textureFrame(resized, geometry, 2), frameTexels(geometry, Array.from(library.getClipFrames(0).subarray(4, 6))));

    const released = vi.fn();
    resized.addEventListener('dispose', released);
    geometry.dispose();
    expect(released).toHaveBeenCalledTimes(1);
    const rebuilt = library.getVertexTexture(geometry);
    expect(rebuilt).not.toBe(resized);
    const other = geometryOf({ normals: true });
    const otherTexture = library.getVertexTexture(other);
    const bakeReleased = vi.fn();
    rebuilt.addEventListener('dispose', bakeReleased);
    otherTexture.addEventListener('dispose', bakeReleased);
    library.dispose();
    expect(bakeReleased).toHaveBeenCalledTimes(2);
    const recreated = library.getVertexTexture(other);
    expect(recreated).not.toBe(otherTexture);
    expect(textureFrame(recreated, other, 3)).toEqual(textureFrame(otherTexture, other, 3));
  });
});

describe('vertex frame limits', () => {
  /** A bake whose frames fill `frames` frames of the 40,000-vertex geometry: 104 frames fit 2048 × 2048 texels. */
  function filled(frames: number): MorphAnimationBake {
    const library = bakeOf(sourceMesh(geometryOf()));
    library.addFrames(new Float32Array(frames * 2), frames, 1);
    return library;
  }

  it('rejects a mesh whose geometry would exceed 2048 × 2048 texels, leaving state intact', () => {
    const geometry = wideGeometry(40000);
    expect(Math.floor(MAX_TEXELS / 40000)).toBe(104);
    const mesh = create(geometry);
    expect(() => {
      mesh.setAnimationBake(filled(105));
    }).toThrow(RangeError);
    expect(mesh.animationBake).toBeNull();
    expect(mesh.animationsBuffer).toBeNull();
    mesh.setAnimationBake(filled(104));
    expect(mesh.animationBake?.frameCount).toBe(104);
  });

  it('rejects frames beyond the limit of the largest geometry the bake has built, leaving state intact', () => {
    const library = filled(2);
    const mesh = create(wideGeometry(40000));
    mesh.setAnimationBake(library);
    expect(() => library.addFrames(new Float32Array(103 * 2), 103, 1)).toThrow(RangeError);
    expect(() => library.addClip(swayClip(), 3000)).toThrow(RangeError);
    expect(library.clipCount).toBe(1);
    expect(library.frameCount).toBe(2);
    library.addFrames(new Float32Array(102 * 2), 102, 1);
    expect(library.frameCount).toBe(104);
  });

  it('limits later frames only by the geometries the bake still tracks', () => {
    for (const release of ['geometry', 'bake'] as const) {
      const library = filled(2);
      const geometry = wideGeometry(40000);
      library.getVertexTexture(geometry);
      expect(() => library.addFrames(new Float32Array(103 * 2), 103, 1)).toThrow(RangeError);
      if (release === 'geometry') geometry.dispose();
      else library.dispose();
      library.addFrames(new Float32Array(200 * 2), 200, 1);
      expect(library.frameCount).toBe(202);
    }
  });

  it('builds the frames of an owner geometry released while in use before checking the limit, leaving state intact', () => {
    const library = filled(2);
    const small = create(geometryOf());
    small.setAnimationBake(library);
    const geometry = wideGeometry(40000);
    const mesh = create(geometry);
    mesh.setAnimationBake(library);
    geometry.dispose();
    const version = small._selectionVersion;
    const box = mesh.getCullingBox().clone();
    expect(() => library.addClip(swayClip(), 3000)).toThrow(RangeError);
    geometry.dispose();
    expect(() => library.addFrames(new Float32Array(103 * 2), 103, 1)).toThrow(RangeError);
    expect(library.clipCount).toBe(1);
    expect(library.frameCount).toBe(2);
    expect(small._selectionVersion).toBe(version);
    expect(mesh.getCullingBox().equals(box)).toBe(true);
    library.addFrames(new Float32Array(102 * 2), 102, 1);
    expect(library.frameCount).toBe(104);
    expect(small._selectionVersion).toBeGreaterThan(version);
  });

  it('limits later frames by no geometry of a disposed mesh', () => {
    const library = filled(2);
    const geometry = wideGeometry(40000);
    const mesh = create(geometry);
    mesh.setAnimationBake(library);
    mesh.dispose();
    geometry.dispose();
    library.addFrames(new Float32Array(200 * 2), 200, 1);
    expect(library.frameCount).toBe(202);
    expect(() => {
      mesh.setAnimationBake(library);
    }).toThrow(RangeError);
  });

  it('throws half float overflows of added frames in the call, leaving the bake, its vertex frames and the bounds intact', () => {
    const geometry = geometryOf();
    const level = geometryOf();
    const lean = (level.morphAttributes.position as Float32BufferAttribute[])[0];
    for (let i = 0; i < lean.count; i++) lean.setX(i, 1e5);
    const half = bakeOf(sourceMesh(geometry), 'half');
    const full = bakeOf(sourceMesh(geometry));
    for (const library of [half, full]) library.addFrames([0, 0, 0.5, 0.5], 2, 1);
    const mesh = create(geometry);
    const material = new MeshBasicMaterial();
    resources.push(material);
    mesh.addLOD(level, material, 10);
    mesh.setAnimationBake(half);
    const texture = half.getVertexTexture(geometry);
    const box = mesh.getCullingBox().clone();
    const huge = new AnimationClip('huge', 1, [new NumberKeyframeTrack(`${SOURCE_NAME}.morphTargetInfluences`, [0, 1], [0, 0, 1e7, 1e7])]);

    expect(() => half.addFrames([1, 0, 1, 0], 2, 1)).toThrow(RangeError);
    expect(() => half.addClip(huge, 4)).toThrow(RangeError);
    expect(half.clipCount).toBe(1);
    expect(half.frameCount).toBe(2);
    expect(half.getVertexTexture(geometry)).toBe(texture);
    expect(mesh.getCullingBox().equals(box)).toBe(true);

    for (const library of [half, full]) library.addFrames([0.25, 0, 0.5, 0.25], 2, 1);
    for (let k = 0; k < 4; k++) {
      expect(textureFrame(half.getVertexTexture(geometry), geometry, k)).toEqual(textureFrame(full.getVertexTexture(geometry), geometry, k).map((value) => nearestHalf(value)));
    }
  });

  it('rejects LOD levels whose geometry would exceed the limit, leaving the levels intact', () => {
    const mesh = create(geometryOf());
    mesh.setAnimationBake(filled(105));
    const material = new MeshBasicMaterial();
    resources.push(material);
    expect(() => mesh.addLOD(wideGeometry(40000), material, 10)).toThrow(RangeError);
    expect(() => mesh.addShadowLOD(wideGeometry(40000), 10)).toThrow(RangeError);
    expect(mesh.LODInfo?.objects.length ?? 1).toBe(1);
    expect(mesh.LODInfo?.render?.levels.length ?? 0).toBe(0);
    expect(mesh.LODInfo?.shadowRender?.levels.length ?? 0).toBe(0);
    mesh.addLOD(geometryOf({ segments: 8 }), material, 10);
    expect(mesh.LODInfo?.objects.length).toBe(2);
  });
});
