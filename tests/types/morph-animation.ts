import { InstancedMesh2, MorphAnimationBake } from '@three.ez/instanced-mesh';
import type { AnimationBake, MorphAnimationBakeClipData, MorphAnimationBakeData, MorphAnimationBakeOptions } from '@three.ez/instanced-mesh';
import { AnimationClip, BoxGeometry, LoopPingPong, Mesh, MeshBasicMaterial, Object3D } from 'three';

const geometry = new BoxGeometry();
const source = new Mesh(geometry);
const bake = new MorphAnimationBake(source);
export const flag: true = bake.isMorphAnimationBake;
export const sourceMesh: Mesh = bake.mesh;
export const targetCount: number = bake.targetCount;
export const clip: number = bake.addClip(new AnimationClip('gallop', 1, []));
export const sampled: number = bake.addClip(new AnimationClip('trot', 1, []), 60, new Object3D());
export const raw: number = bake.addFrames(new Float32Array(4), 2, 1);
export const named: number = bake.addFrames([0, 0, 1, 1], 2, 1, 'pose');
export const clipName: string = bake.getClipName(0);
export const clipIndex: number = bake.getClipIndex('gallop');
export const exported: Float32Array = bake.getClipFrames(0);
export const exportedInto: Float32Array = bake.getClipFrames(0, new Float32Array(64), 0);
export const clipCount: number = bake.clipCount;
export const frameCount: number = bake.frameCount;
export const duration: number = bake.getClipDuration(0);
export const clipFrames: number = bake.getClipFrameCount(0);
export const bytes: number = bake.getVertexFramesByteLength(geometry);
const halfBake = new MorphAnimationBake(source, { precision: 'half' });
export const precision: 'full' | 'half' = halfBake.precision;
export const options: MorphAnimationBakeOptions = { precision: 'full' };
export const data: MorphAnimationBakeData = bake.toData();
export const dataFrames: Float32Array = data.frames;
export const dataTargets: string[] = data.targetNames;
export const dataClip: MorphAnimationBakeClipData = data.clips[0];
export const restored: MorphAnimationBake = MorphAnimationBake.fromData(source, data, { precision: 'half' });
bake.dispose();
// @ts-expect-error Precision is 'full' or 'half'.
new MorphAnimationBake(source, { precision: 'double' });
// @ts-expect-error The data needs a mesh to bind to.
MorphAnimationBake.fromData(data);
// @ts-expect-error The source mesh is fixed at creation.
bake.mesh = source;
// @ts-expect-error The target count is fixed at creation.
bake.targetCount = 2;
// @ts-expect-error Clips are added through addClip or addFrames.
bake.clipCount = 2;
// @ts-expect-error Vertex frame textures are internal.
export const vertexTexture: unknown = bake.getVertexTexture;
export const skeletalFlag: false = bake.isSkeletalAnimationBake;

const mesh = new InstancedMesh2(geometry, new MeshBasicMaterial(), { createEntityArray: true });
mesh.setAnimationBake(bake);
mesh.setAnimationBake(bake, 1);
mesh.setAnimationBake(bake, 2);
// @ts-expect-error The crossfade level is 0, 1 or 2, not a boolean.
mesh.setAnimationBake(bake, false);
export const current: AnimationBake | null = mesh.animationBake;
export const narrowed: number = current !== null && current.isMorphAnimationBake ? current.targetCount : 0;
// @ts-expect-error A skeletal bake has no target count: narrow with isMorphAnimationBake.
export const unnarrowed: unknown = current !== null && current.isSkeletalAnimationBake ? current.targetCount : 0;
mesh.animationTime += 1 / 60;
mesh.playAnimationAt(0, clip, 0.5, -1, LoopPingPong, 0.2);
export const shown: Mesh = mesh.getMorphAt(0);
const entity = (mesh.instances as NonNullable<typeof mesh.instances>)[0];
entity.playAnimation(clip);
export const entityMorph: Mesh = entity.morph;
