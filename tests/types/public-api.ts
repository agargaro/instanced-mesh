import { InstancedEntity, InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '@three.ez/instanced-mesh';
import type { BVHParams, InstanceDataBuffer, InstancedBVH, LODInfo, LODLevel, LODRenderList } from '@three.ez/instanced-mesh';
import { BoxGeometry, Color, Matrix4, Mesh, MeshBasicMaterial } from 'three';
import type { WebGLRenderer } from 'three';
import type { WebGPURenderer } from 'three/webgpu';

const mesh = new InstancedMesh2(new BoxGeometry(), new MeshBasicMaterial());
export const geometry: BoxGeometry = mesh.geometry;
export const material: MeshBasicMaterial = mesh.material;
export const prepare: (renderer: WebGLRenderer | WebGPURenderer) => void = prepareInstancedRenderer;
export const uninstall: () => void = uninstallInstancedRenderer;
export const bvhParams: BVHParams = { margin: 0.1, getBBoxFromBSphere: true, accurateCulling: false };
mesh.computeBVH(bvhParams);
mesh.computeBVH();
export const bvh: InstancedBVH | null = mesh.bvh;
export const margin: number | undefined = bvh?.margin;
if (bvh !== null) {
  bvh.accurateCulling = false;
  // @ts-expect-error The margin is fixed at creation.
  bvh.margin = 1;
  // @ts-expect-error The bounds the leaves are built from are internal.
  bvh.geoBoundingBox;
}
mesh.bvh = bvh;
mesh.disposeBVH();

export const matricesBuffer: InstanceDataBuffer = mesh.matricesBuffer;
export const optionalBuffers: Array<InstanceDataBuffer | null> = [mesh.colorsBuffer, mesh.bonesBuffer, mesh.morphBuffer, mesh.uniformsBuffer];
matricesBuffer.partialUpdate = false;
// @ts-expect-error Partial updates are enabled or disabled with a boolean.
matricesBuffer.partialUpdate = 'auto';
// @ts-expect-error Chunk sizes and call limits are not part of the API: changes are scattered per instance.
matricesBuffer.chunkSize = 64;
// @ts-expect-error Chunk sizes and call limits are not part of the API: changes are scattered per instance.
matricesBuffer.maxUpdateCalls = null;
// @ts-expect-error Data buffers are read-only.
mesh.matricesBuffer = matricesBuffer;
// @ts-expect-error Optional data buffers may not exist yet.
mesh.colorsBuffer.partialUpdate = false;
// @ts-expect-error Only the update settings are public.
export const hiddenArray: unknown = matricesBuffer.array;

// @ts-expect-error Geometry cannot be replaced with a material.
mesh.geometry = material;
// @ts-expect-error The constructor requires a three.js material.
new InstancedMesh2(geometry, 'invalid');
// @ts-expect-error LOD levels are created only through the LOD methods: the owner option is internal.
new InstancedMesh2(geometry, material, { lodOwner: mesh });
// @ts-expect-error Preparation requires a renderer.
prepareInstancedRenderer(1);
// @ts-expect-error Uninstall acts on the active context and takes no renderer argument.
uninstallInstancedRenderer(geometry);
// @ts-expect-error The BVH margin is a number.
mesh.computeBVH({ margin: '1' });
// @ts-expect-error BVH disposal takes no argument.
mesh.disposeBVH(bvhParams);
// @ts-expect-error raycastOnlyFrustum was removed.
mesh.raycastOnlyFrustum = true;

const screenMesh = new InstancedMesh2(new BoxGeometry(), new MeshBasicMaterial(), { useDistanceForLOD: false });
export const useDistanceForLOD: boolean = screenMesh.useDistanceForLOD;
export const lodOwner: InstancedMesh2 = mesh.addLOD(new BoxGeometry(), [material], 10, 0.1).addShadowLOD(new BoxGeometry()).addShadowLOD(geometry, 5, 0.2);
mesh.updateLOD(1, 12).updateShadowLOD(0, undefined, 0.1).updateAllLOD([12], 0.2).updateAllShadowLOD(undefined, [0.1, 0.2]);
mesh.removeLOD(1, false).removeShadowLOD(1);
export const cleared: InstancedMesh2 = mesh.clearLOD(false).clearShadowLOD();
export const lodInfo: LODInfo | null = mesh.LODInfo;
export const shadowList: LODRenderList | null | undefined = lodInfo?.shadowRender;
export const lodLevel: LODLevel | undefined = lodInfo?.render?.levels[0];
export const lodObject: InstancedMesh2 | undefined = lodLevel?.object;
mesh.onFrustumEnter = (id: number, camera, cameraLOD, level): boolean => id >= 0 && camera.isCamera && cameraLOD?.isCamera !== false && level !== -1;

// @ts-expect-error The LOD view is read-only.
mesh.LODInfo = null;
// @ts-expect-error The metric is fixed at construction.
mesh.useDistanceForLOD = false;
// @ts-expect-error Main levels require a metric.
mesh.addLOD(geometry, material);
// @ts-expect-error setFirstLODMetric was removed: the mesh is always level 0.
export const setFirstLODMetric: unknown = mesh.setFirstLODMetric;
if (lodLevel !== undefined) {
  // @ts-expect-error Level metrics change only through updateLOD.
  lodLevel.metric = 1;
}
if (lodInfo?.render && lodLevel) {
  // @ts-expect-error Level lists change only through the LOD methods.
  lodInfo.render.levels[0] = lodLevel;
}
// @ts-expect-error Internal level counts are not public.
export const levelCounts: unknown = lodInfo?.render?.count;
// @ts-expect-error getObjectLODIndex is internal.
export const getObjectLODIndex: unknown = mesh.getObjectLODIndex;

mesh.setOpacityAt(0, 0.5);
export const opacity: number = mesh.getOpacityAt(0);
// @ts-expect-error Opacity is a number.
mesh.setOpacityAt(0, '0.5');

const morphSource = new Mesh(new BoxGeometry());
mesh.setMorphAt(0, morphSource);
export const morphTemporary: Mesh = mesh.getMorphAt(0);
export const morphTarget: Mesh = mesh.getMorphAt(0, morphSource);
export const entity: InstancedEntity = new InstancedEntity(mesh, 0, false);
entity.morph = morphSource;
entity.opacity = 0.25;
export const entityOpacity: number = entity.opacity;
export const entityMorph: Mesh = entity.morph;
export const entityMatrix: Matrix4 = entity.getMatrix(new Matrix4());
export const entityMatrixWorld: Matrix4 = entity.getMatrixWorld(new Matrix4());
export const entityColor: Color = entity.getColor(new Color());
// @ts-expect-error The shared matrix getter was removed: read into a target with getMatrix.
entity.matrix;
// @ts-expect-error The shared world matrix getter was removed: read into a target with getMatrixWorld.
entity.matrixWorld;
// @ts-expect-error setMorphAt requires a source mesh.
mesh.setMorphAt(0);
// @ts-expect-error Per-instance weights are not exposed as a texture.
export const morphTexture: unknown = mesh.morphTexture;
