import type { Intersection, Material, Raycaster, Sphere } from 'three';
import { Matrix4, Mesh, Raycaster as ThreeRaycaster, Sphere as ThreeSphere, Vector3 } from 'three';
import type { InstanceBuffer } from '../core/InstanceBuffer.js';
import type { InstancedBVH } from '../core/InstancedBVH.js';
import { InstancedMesh2 } from '../core/InstancedMesh2.js';
import { getMorphTargetCount } from '../utils/morphAttributes.js';
import { hasSkinAttributes } from '../utils/skinAttributes.js';
import './Accessor.js';
import './ComputeBounding.js';
import './LOD.js';
import './MorphAnimation.js';
import './Skinning.js';

const _mesh = new Mesh();
const _instanceMatrix = new Matrix4();
const _instanceWorldMatrix = new Matrix4();
const _inverseMatrix = new Matrix4();
const _instanceInverseMatrix = new Matrix4();
const _sphere = new ThreeSphere();
const _localRaycaster = new ThreeRaycaster();
const _intersections: Intersection[] = [];
const _influences: number[] = [];

_mesh.matrixWorld = _instanceWorldMatrix;

InstancedMesh2.prototype.raycast = function (this: InstancedMesh2, raycaster, intersects) {
  const material = this.material as Material | Material[] | undefined;

  if (material === undefined || !isRaycastable(this)) return;

  const skinSphere = prepareRaycast(this, material);

  if (skinSphere === null && this._morphBake !== null) {
    raycastWithMorphBounds(this, this._availabilityArray, raycaster, intersects);
    return;
  }

  const bvh = this._bvh;
  if (bvh !== null) {
    raycastBVH(this, bvh, skinSphere, raycaster, intersects);
    return;
  }

  if (!raycaster.ray.intersectsSphere(_sphere.copy(getBoundingSphere(this)).applyMatrix4(this.matrixWorld))) return;

  const availability = this._availabilityArray;
  for (let id = 0, end = this._instanceIdEnd; id < end; id++) {
    if (!availability[id * 2] || !availability[id * 2 + 1]) continue;
    raycastCandidate(this, skinSphere, raycaster, id, intersects);
  }
};

function isRaycastable(mesh: InstancedMesh2): boolean {
  return mesh._lodOwner === null && mesh._instanceIdEnd !== 0 && mesh.matrixWorld.determinant() !== 0;
}

function raycastWithMorphBounds(mesh: InstancedMesh2, availability: boolean[], raycaster: Raycaster, intersects: Intersection[]): void {
  const geometry = mesh.geometry;
  const box = mesh.getMorphCullingBox();
  const sphere = mesh.getMorphCullingSphere();
  const geometryBox = geometry.boundingBox;
  const geometrySphere = geometry.boundingSphere;

  geometry.boundingBox = box;
  geometry.boundingSphere = sphere;

  try {
    raycastRigidInstances(mesh, availability, raycaster, intersects);
  } finally {
    geometry.boundingBox = geometryBox;
    geometry.boundingSphere = geometrySphere;
  }
}

function raycastRigidInstances(mesh: InstancedMesh2, availability: boolean[], raycaster: Raycaster, intersects: Intersection[]): void {
  const bvh = mesh._bvh;

  if (bvh !== null) {
    raycastBVH(mesh, bvh, null, raycaster, intersects);
    return;
  }

  if (!raycaster.ray.intersectsSphere(_sphere.copy(getBoundingSphere(mesh)).applyMatrix4(mesh.matrixWorld))) return;

  for (let id = 0, end = mesh._instanceIdEnd; id < end; id++) {
    if (availability[id * 2] && availability[id * 2 + 1]) {
      raycastInstance(mesh, raycaster, id, intersects);
    }
  }
}

function prepareRaycast(mesh: InstancedMesh2, material: Material | Material[]): Sphere | null {
  if (mesh._skeleton !== null && hasSkinAttributes(mesh.geometry)) return mesh.getSkinCullingSphere();

  prepareProxy(mesh, material);
  return null;
}

function prepareProxy(mesh: InstancedMesh2, material: Material | Material[]): void {
  const geometry = mesh.geometry;
  _mesh.geometry = geometry;
  _mesh.material = material;
  if (mesh._morphBuffer === null && mesh._morphBake === null) {
    _mesh.morphTargetInfluences = mesh.morphTargetInfluences;
  } else {
    _influences.length = getMorphTargetCount(geometry);
    _mesh.morphTargetInfluences = _influences;
  }
}

function getBoundingSphere(mesh: InstancedMesh2): Sphere {
  if (mesh.boundingSphere === null) {
    mesh.computeBoundingSphere();
  }

  return mesh.boundingSphere as Sphere;
}

function raycastBVH(mesh: InstancedMesh2, bvh: InstancedBVH, skinSphere: Sphere | null, raycaster: Raycaster, intersects: Intersection[]): void {
  if (mesh.usesAnimatedBounds()) {
    bvh.updateBounds();
  }

  const inverse = _inverseMatrix.copy(mesh.matrixWorld).invert();
  const direction = raycaster.ray.direction;
  const e = inverse.elements;
  const x = e[0] * direction.x + e[4] * direction.y + e[8] * direction.z;
  const y = e[1] * direction.x + e[5] * direction.y + e[9] * direction.z;
  const z = e[2] * direction.x + e[6] * direction.y + e[10] * direction.z;
  const scale = Math.sqrt(x * x + y * y + z * z);
  const local = _localRaycaster;
  local.ray.copy(raycaster.ray).applyMatrix4(inverse);
  local.near = raycaster.near * scale;
  local.far = raycaster.far * scale;

  bvh.raycast(local, (id) => {
    if (mesh.getVisibilityAt(id)) {
      raycastCandidate(mesh, skinSphere, raycaster, id, intersects);
    }
  });
}

function raycastCandidate(mesh: InstancedMesh2, skinSphere: Sphere | null, raycaster: Raycaster, id: number, intersects: Intersection[]): void {
  if (skinSphere === null) {
    raycastInstance(mesh, raycaster, id, intersects);
  } else {
    raycastSkinSphere(mesh, skinSphere, raycaster, id, intersects);
  }
}

function raycastInstance(mesh: InstancedMesh2, raycaster: Raycaster, id: number, intersects: Intersection[]): void {
  _instanceWorldMatrix.multiplyMatrices(mesh.matrixWorld, mesh.getMatrixAt(id, _instanceMatrix));
  const morphs = mesh._morphBuffer;
  if (mesh._morphBake !== null) {
    mesh.writeMorphWeights(id, _influences, _influences.length);
  } else if (morphs !== null) {
    writeProxyWeights(morphs, mesh._morphCount, id);
  }

  _mesh.raycast(raycaster, _intersections);

  for (let i = 0, l = _intersections.length; i < l; i++) {
    const intersection = _intersections[i];
    intersection.instanceId = id;
    intersection.object = mesh;
    intersects.push(intersection);
  }

  _intersections.length = 0;
}

function raycastSkinSphere(mesh: InstancedMesh2, sphere: Sphere, raycaster: Raycaster, id: number, intersects: Intersection[]): void {
  const world = _instanceWorldMatrix.multiplyMatrices(mesh.matrixWorld, mesh.getMatrixAt(id, _instanceMatrix));

  if (world.determinant() === 0) return;

  const e = _instanceInverseMatrix.copy(world).invert().elements;
  const origin = raycaster.ray.origin;
  const direction = raycaster.ray.direction;
  const center = sphere.center;
  const ox = e[0] * origin.x + e[4] * origin.y + e[8] * origin.z + e[12] - center.x;
  const oy = e[1] * origin.x + e[5] * origin.y + e[9] * origin.z + e[13] - center.y;
  const oz = e[2] * origin.x + e[6] * origin.y + e[10] * origin.z + e[14] - center.z;
  const dx = e[0] * direction.x + e[4] * direction.y + e[8] * direction.z;
  const dy = e[1] * direction.x + e[5] * direction.y + e[9] * direction.z;
  const dz = e[2] * direction.x + e[6] * direction.y + e[10] * direction.z;
  const a = dx * dx + dy * dy + dz * dz;
  const b = ox * dx + oy * dy + oz * dz;
  const c = ox * ox + oy * oy + oz * oz - sphere.radius * sphere.radius;
  const distance = getHitDistance(raycaster, a, b, c);

  if (distance < 0) return;

  const intersection: Intersection = { distance, point: raycaster.ray.at(distance, new Vector3()), object: mesh, instanceId: id };

  intersects.push(intersection);
}

function getHitDistance(raycaster: Raycaster, a: number, b: number, c: number): number {
  const discriminant = b * b - a * c;

  if (discriminant < 0) return -1;

  const root = Math.sqrt(discriminant);
  const exit = (root - b) / a;
  const entry = (-b - root) / a;
  const distance = entry < 0 ? exit : entry;
  const inRange = exit >= 0 && distance >= raycaster.near && distance <= raycaster.far;

  return inRange ? distance : -1;
}

function writeProxyWeights(buffer: InstanceBuffer, count: number, id: number): void {
  const array = buffer.array;
  const start = id * buffer.itemSize;
  for (let i = 0, l = _influences.length; i < l; i++) {
    _influences[i] = i < count ? array[start + i] : 0;
  }
}
