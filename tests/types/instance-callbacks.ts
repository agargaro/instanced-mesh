import { BoxGeometry, Color, Matrix4, Mesh, MeshBasicMaterial, Object3D } from 'three';
import type { Object3DEventMap } from 'three';
import { createInstancedMesh2From, InstancedMesh2 } from '@three.ez/instanced-mesh';
import type { InstancedEntity, InstancedMesh2Params, TemporaryEntity } from '@three.ez/instanced-mesh';

const geometry = new BoxGeometry();
const material = new MeshBasicMaterial();
const persistent = new InstancedMesh2(geometry, material, { createEntityArray: true });
export const persistentFlag: true = persistent.createEntityArray;
persistent.addInstances(1, (entity) => {
  entity.userData = { created: true };
});
persistent.updateInstances((entity) => {
  entity.userData = { updated: true };
});
persistent.updateInstancesPosition((entity) => {
  const full: InstancedEntity = entity;
  full.userData = { position: true };
  entity.translateX(1);
});

const temporary = new InstancedMesh2(geometry, material, { createEntityArray: false });
export const temporaryFlag: false = temporary.createEntityArray;
temporary.addInstances(1, (entity) => {
  // @ts-expect-error Temporary callback entities do not expose userData.
  entity.userData = {};
});
temporary.updateInstances((entity) => {
  const view: TemporaryEntity = entity;
  view.translateX(1);
  // @ts-expect-error Temporary callback entities cannot remove their instance.
  entity.remove;
  // @ts-expect-error Temporary callback entities do not expose userData.
  entity.userData;
});
temporary.updateInstancesPosition((entity) => {
  entity.quaternion.identity();
  entity.scale.set(1, 2, 3);
  entity.translateX(1);
  // @ts-expect-error Full TRS access does not imply persistent userData.
  entity.userData = {};
  // @ts-expect-error Fluent helpers retain the temporary callback view.
  entity.translateX(1).rotateZ(0.2).userData;
  // @ts-expect-error Stable IDs remain readonly in the temporary view.
  entity.id = 3;
});
temporary.addInstances(1, (entity) => {
  entity.color = 0xff0000;
  entity.color = 'red';
  entity.color = new Color();
  entity.translateX(1).color = 0x00ff00;
  const read: Color = entity.color;
  read.getHex();
  // @ts-expect-error Colors are ColorRepresentation values.
  entity.color = true;
  // @ts-expect-error Activity remains read-only in the temporary view.
  entity.active = false;
});
persistent.addInstances(1, (entity) => {
  entity.color = 0xff0000;
  const read: Color = entity.color;
  read.getHex();
});

const defaults = new InstancedMesh2(geometry, material);
defaults.updateInstances((entity) => {
  // @ts-expect-error The default mode does not guarantee persistence.
  entity.userData;
});
const capacityOnly = new InstancedMesh2(geometry, material, { capacity: 10 });
capacityOnly.addInstances(1, (entity) => {
  // @ts-expect-error Omitting the persistence flag does not expose userData.
  entity.userData;
});

declare const runtimeFlag: boolean;
const dynamic = new InstancedMesh2(geometry, material, { createEntityArray: runtimeFlag });
dynamic.addInstances(1, (entity) => {
  // @ts-expect-error A runtime boolean does not guarantee persistence.
  entity.userData;
});
dynamic.updateInstances((entity) => {
  // @ts-expect-error A runtime boolean does not guarantee persistence.
  entity.userData;
});
dynamic.updateInstancesPosition((entity) => {
  // @ts-expect-error A runtime boolean does not guarantee persistence.
  entity.userData;
});

declare const optionalFlag: InstancedMesh2Params;
const optional = new InstancedMesh2(geometry, material, optionalFlag);
optional.updateInstances((entity) => {
  // @ts-expect-error An optional true flag can be absent at runtime.
  entity.userData;
});

declare const optionalTrue: InstancedMesh2Params<true>;
// @ts-expect-error An optional true flag is insufficient to infer a guaranteed persistent mode.
new InstancedMesh2(geometry, material, optionalTrue);

// @ts-expect-error A callback requiring userData cannot consume temporary entities.
temporary.updateInstances((entity: InstancedEntity) => {
  entity.userData = {};
});
// @ts-expect-error An explicitly persistent mesh must receive a true flag.
new InstancedMesh2<BoxGeometry, MeshBasicMaterial, Object3DEventMap, true>(geometry, material);
// @ts-expect-error Capacity alone cannot guarantee persistence.
new InstancedMesh2<BoxGeometry, MeshBasicMaterial, Object3DEventMap, true>(geometry, material, { capacity: 10 });

const source = new Mesh(geometry, material);
const converted = createInstancedMesh2From(source);
export const convertedGeometry: BoxGeometry = converted.geometry;
export const convertedMaterial: MeshBasicMaterial = converted.material;
const persistentConverted = createInstancedMesh2From(source, { createEntityArray: true });
export const persistentConvertedFlag: true = persistentConverted.createEntityArray;
persistentConverted.addInstances(1, (entity) => {
  entity.userData = { converted: true };
});
const temporaryConverted = createInstancedMesh2From(source, { createEntityArray: false });
temporaryConverted.addInstances(1, (entity) => {
  // @ts-expect-error Temporary callback entities do not expose userData.
  entity.userData = {};
});
// @ts-expect-error The source must be a mesh.
createInstancedMesh2From(geometry);

persistent.instances?.[0].remove();
// @ts-expect-error Removal is not fluent: the entity must not be used afterwards.
persistent.instances?.[0].remove().position;
export const instancesCount: number = persistent.instancesCount;
// @ts-expect-error The active population is read-only.
persistent.instancesCount = 1;
persistent.copyTransformTo(0, new Object3D());
// @ts-expect-error The target must be an Object3D.
persistent.copyTransformTo(0, new Matrix4());
