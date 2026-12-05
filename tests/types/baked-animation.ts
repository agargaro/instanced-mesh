import { InstancedMesh2, SkeletalAnimationBake } from '@three.ez/instanced-mesh';
import type { AnimationBake, InstanceDataBuffer, SkeletalAnimationBakeData, SkeletalAnimationBakeOptions } from '@three.ez/instanced-mesh';
import { AnimationClip, Bone, Box3, BoxGeometry, LoopPingPong, MeshBasicMaterial, Object3D, Skeleton } from 'three';
import type { DataTexture } from 'three';

const skeleton = new Skeleton([new Bone()]);
const bake = new SkeletalAnimationBake(skeleton);
export const clip: number = bake.addClip(new AnimationClip('idle', 1, []));
export const sampled: number = bake.addClip(new AnimationClip('walk', 1, []), 60, new Object3D());
export const raw: number = bake.addFrames(new Float32Array(32), 2, 1);
export const named: number = bake.addFrames(new Float32Array(32), 2, 1, 'pose');
export const boneCount: number = bake.boneCount;
export const byteLength: number = bake.byteLength;
export const clipName: string = bake.getClipName(0);
export const clipIndex: number = bake.getClipIndex('idle');
export const exported: Float32Array = bake.getClipFrames(0);
export const exportedInto: Float32Array = bake.getClipFrames(0, new Float32Array(64), 0);
export const bakeSkeleton: Skeleton = bake.skeleton;
export const clipCount: number = bake.clipCount;
export const frameCount: number = bake.frameCount;
export const duration: number = bake.getClipDuration(0);
export const clipFrames: number = bake.getClipFrameCount(0);
export const texture: DataTexture = bake.texture;
const halfBake = new SkeletalAnimationBake(skeleton, { precision: 'half' });
export const precision: 'full' | 'half' = halfBake.precision;
export const options: SkeletalAnimationBakeOptions = { precision: 'full' };
export const restoredHalf: SkeletalAnimationBake = SkeletalAnimationBake.fromData(skeleton, halfBake.toData(), { precision: 'half' });
// @ts-expect-error Precision is 'full' or 'half'.
new SkeletalAnimationBake(skeleton, { precision: 'double' });
// @ts-expect-error The precision is fixed at creation.
halfBake.precision = 'full';
export const data: SkeletalAnimationBakeData = bake.toData();
export const dataFrames: Float32Array = data.frames;
export const dataBones: string[] = data.boneNames;
export const dataClip: { name: string; frameCount: number; duration: number } = data.clips[0];
export const restored: SkeletalAnimationBake = SkeletalAnimationBake.fromData(skeleton, data);
// @ts-expect-error The data needs a skeleton to bind to.
SkeletalAnimationBake.fromData(data);
// @ts-expect-error The skeleton is fixed at creation.
bake.skeleton = skeleton;
// @ts-expect-error The texture is replaced by the bake only.
bake.texture = texture;
// @ts-expect-error The bone count is fixed at creation.
bake.boneCount = 2;
// @ts-expect-error The byte length follows the frames.
bake.byteLength = 0;
// @ts-expect-error The root follows the clip and the frame rate.
bake.addClip(new Object3D(), new AnimationClip('walk', 1, []));
// @ts-expect-error Clips are added through addClip or addFrames.
bake.clipCount = 2;

const mesh = new InstancedMesh2(new BoxGeometry(), new MeshBasicMaterial(), { createEntityArray: true });
mesh.initSkeleton(skeleton);
mesh.setAnimationBake(bake);
mesh.setAnimationBake(bake, 1);
mesh.setAnimationBake(null);
mesh.setAnimationBake(bake, 0, true);
mesh.setAnimationBake(bake, 2);
mesh.setAnimationBake(bake, 2, true);
// @ts-expect-error The crossfade level is 0, 1 or 2, not a boolean.
mesh.setAnimationBake(bake, true);
// @ts-expect-error The crossfade level is 0, 1 or 2.
mesh.setAnimationBake(bake, 3);
mesh.computeSkinBoundingBoxFromClips([], 30, true);
mesh.computeSkinBoundingBoxFromClips([], undefined, undefined, new Object3D());
mesh.setSkinBoundingBox(new Box3());
// @ts-expect-error The skin box is set through setSkinBoundingBox.
mesh.skinBoundingBox = new Box3();
export const current: AnimationBake | null = mesh.animationBake;
// @ts-expect-error The bake may be a morph bake: narrow it with isSkeletalAnimationBake.
export const currentSkeletal: SkeletalAnimationBake | null = mesh.animationBake;
export const narrowed: Skeleton | null = current !== null && current.isSkeletalAnimationBake ? current.skeleton : null;
export const skeletalFlag: true = bake.isSkeletalAnimationBake;
export const morphFlag: false = bake.isMorphAnimationBake;
export const crossFade: 0 | 1 | 2 = mesh.animationCrossFade;
export const records: InstanceDataBuffer | null = mesh.animationsBuffer;
mesh.animationTime += 1 / 60;
mesh.playAnimationAt(0, clip);
mesh.playAnimationAt(0, clip, 0.5, -1, LoopPingPong, 0.2);
mesh.setAnimationSpeedAt(0, 2);
mesh.stopAnimationAt(0);
mesh.stopAnimationAt(0, 0.3);
export const playing: number = mesh.getAnimationClipAt(0);
export const time: number = mesh.getAnimationTimeAt(0);
export const timeLeft: number = mesh.getAnimationTimeLeftAt(0);
export const finished: boolean = mesh.isAnimationFinishedAt(0);
mesh.blendAnimationAt(0, clip);
mesh.blendAnimationAt(0, clip, 0.3, 0.5, -1, LoopPingPong);
mesh.setAnimationBlendWeightAt(0, 0.7);
// @ts-expect-error The bake is set through setAnimationBake.
mesh.animationBake = bake;
// @ts-expect-error The crossfade setting is set through setAnimationBake.
mesh.animationCrossFade = 1;
// @ts-expect-error Loop styles are three.js constants.
mesh.playAnimationAt(0, clip, 0, 1, 'repeat');
// @ts-expect-error Playback takes positional arguments, not an options object.
mesh.playAnimationAt(0, clip, { speed: 2 });

const entity = (mesh.instances as NonNullable<typeof mesh.instances>)[0];
entity.playAnimation(clip, 0, 1, LoopPingPong, 0.1);
entity.stopAnimation(0.1);
entity.setAnimationSpeed(2);
entity.blendAnimation(clip, 0.4, 0, 1, LoopPingPong);
entity.setAnimationBlendWeight(0.5);
export const entityClip: number = entity.getAnimationClip();
export const entityTime: number = entity.getAnimationTime();
export const entityTimeLeft: number = entity.getAnimationTimeLeft();
export const entityFinished: boolean = entity.isAnimationFinished();
