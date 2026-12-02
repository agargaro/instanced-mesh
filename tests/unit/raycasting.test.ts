import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackSide, BoxGeometry, DoubleSide, Euler, FrontSide, Matrix4, Mesh, MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Raycaster, Vector3 } from 'three';
import type { BufferGeometry, Intersection, Material, Side } from 'three';
import { InstancedMesh2 } from '../../src/index.js';
import { prepareBufferContext } from '../helpers/prepareBufferContext.js';
import { uninstallInstancedRenderer } from '../../src/install/Installation.js';

const meshes: InstancedMesh2[] = [];
beforeEach(prepareBufferContext);
afterEach(() => {
  for (const mesh of meshes) {
    mesh._adapter.dispose();
    mesh._matrixBuffer.adapter.dispose();
    mesh._indexBuffer.adapter.dispose();
    mesh.geometry.dispose();
  }
  meshes.length = 0;
  vi.restoreAllMocks();
  uninstallInstancedRenderer();
});

function create(geometry: BufferGeometry = new BoxGeometry(0.5, 0.6, 0.7), material: Material | Material[] = new MeshBasicMaterial()): InstancedMesh2 {
  const mesh = new InstancedMesh2(geometry, material, { capacity: 16 });
  meshes.push(mesh);
  return mesh;
}

interface Hit { id: number | undefined; distance: number; point: number[]; faceIndex: number | null | undefined; materialIndex: number | undefined }

function toHit(hit: Intersection, id: number | undefined): Hit {
  return { id, distance: hit.distance, point: hit.point.toArray(), faceIndex: hit.faceIndex, materialIndex: hit.face?.materialIndex };
}

function sortHits(hits: Hit[]): Hit[] {
  return hits.sort((a, b) => a.distance - b.distance || (a.id ?? -1) - (b.id ?? -1) || (a.faceIndex ?? -1) - (b.faceIndex ?? -1));
}

function reference(mesh: InstancedMesh2, raycaster: Raycaster): Hit[] {
  mesh.updateMatrixWorld(true);
  const hits: Hit[] = [];
  for (let id = 0; id < mesh._instanceIdEnd; id++) {
    if (!mesh.getActiveAndVisibilityAt(id)) continue;
    const ordinary = new Mesh(mesh.geometry, mesh.material);
    ordinary.matrixWorld.multiplyMatrices(mesh.matrixWorld, mesh.getMatrixAt(id, new Matrix4()));
    for (const hit of raycaster.intersectObject(ordinary, false)) hits.push(toHit(hit, id));
  }
  return sortHits(hits);
}

function actual(mesh: InstancedMesh2, raycaster: Raycaster): Hit[] {
  mesh.updateMatrixWorld(true);
  const intersections = raycaster.intersectObject(mesh);
  for (const hit of intersections) expect(hit.object).toBe(mesh);
  return sortHits(intersections.map((hit) => toHit(hit, hit.instanceId)));
}

function populateTransformed(mesh: InstancedMesh2): void {
  mesh.position.set(0.25, -0.5, 1);
  mesh.rotation.set(0.3, -0.4, 0.2);
  mesh.scale.set(1.5, 0.75, 2);
  mesh.addInstances(6, (entity, id) => {
    entity.position.set((id % 3) - 1, Math.floor(id / 3) * 0.8 - 0.4, -id * 0.3);
    entity.quaternion.setFromEuler(new Euler(id * 0.2, -id * 0.1, id * 0.3));
    entity.scale.set(id % 2 === 0 ? -1 : 1.2, 0.8, id === 5 ? -0.5 : 1);
  });
}

function rays(): Raycaster[] {
  const result: Raycaster[] = [];
  for (let x = -2; x <= 2; x += 0.37) {
    for (let y = -1.5; y <= 1.5; y += 0.41) {
      result.push(new Raycaster(new Vector3(x, y, 6), new Vector3(0.05, -0.02, -1).normalize()));
    }
  }
  result.push(new Raycaster(new Vector3(-6, 0.1, -0.3), new Vector3(1, 0.02, 0.01).normalize()));
  return result;
}

describe.each([false, true])('InstancedMesh2.raycast (BVH=%s)', (withBVH) => {
  it('returns world-space hits of every instance under a transformed parent', () => {
    const mesh = create();
    populateTransformed(mesh);
    if (withBVH) mesh.computeBVH();
    let total = 0;
    for (const raycaster of rays()) {
      const ray = raycaster.ray;
      const origin = ray.origin.clone();
      const direction = ray.direction.clone();
      const expected = reference(mesh, raycaster);
      expect(actual(mesh, raycaster)).toEqual(expected);
      expect(raycaster.ray).toBe(ray);
      expect(ray.origin).toEqual(origin);
      expect(ray.direction).toEqual(direction);
      expect(raycaster.near).toBe(0);
      expect(raycaster.far).toBe(Infinity);
      total += expected.length;
    }
    expect(total).toBeGreaterThanOrEqual(20);
  });

  it('honors near and far in world units', () => {
    const mesh = create(new BoxGeometry(0.5, 0.6, 0.7), new MeshBasicMaterial({ side: DoubleSide }));
    mesh.position.set(0.25, -0.5, 1);
    mesh.rotation.set(0.3, -0.4, 0.2);
    mesh.scale.set(1.5, 0.75, 2);
    mesh.addInstances(3, (entity, id) => entity.position.set(0, 0, -id * 2));
    if (withBVH) mesh.computeBVH();
    mesh.updateMatrixWorld(true);
    const origin = mesh.localToWorld(new Vector3(0.05, 0.02, 6));
    const direction = mesh.localToWorld(new Vector3(0.05, 0.02, -10)).sub(origin).normalize();
    const raycaster = new Raycaster(origin, direction);
    const all = reference(mesh, raycaster);
    expect(all.length).toBe(6);
    raycaster.near = (all[0].distance + all[1].distance) / 2;
    raycaster.far = (all[all.length - 2].distance + all[all.length - 1].distance) / 2;

    const expected = reference(mesh, raycaster);

    expect(expected.length).toBe(all.length - 2);
    expect(actual(mesh, raycaster)).toEqual(expected);
  });

  it('skips hidden and removed instances and hits reused IDs', () => {
    const mesh = create();
    mesh.addInstances(3, (entity, id) => entity.position.set(0, 0, -id));
    if (withBVH) mesh.computeBVH();
    const raycaster = new Raycaster(new Vector3(0.07, 0.03, 5), new Vector3(0, 0, -1));
    expect(actual(mesh, raycaster).map((hit) => hit.id)).toEqual([0, 1, 2]);

    mesh.setVisibilityAt(0, false);
    mesh.removeInstances(1);
    expect(actual(mesh, raycaster).map((hit) => hit.id)).toEqual([2]);

    mesh.addInstances(1, (entity) => entity.position.set(0, 0, 2));
    expect(actual(mesh, raycaster)).toEqual(reference(mesh, raycaster));
    expect(actual(mesh, raycaster).map((hit) => hit.id)).toEqual([1, 2]);
  });

  it('hits instances outside the camera and after culling without losing or duplicating IDs', () => {
    const mesh = create();
    mesh.addInstances(3, (entity, id) => entity.position.x = (id - 1) * 3);
    if (withBVH) mesh.computeBVH();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
    camera.position.z = 5;
    camera.updateMatrixWorld(true);
    mesh.updateMatrixWorld(true);
    mesh.performFrustumCulling(camera);
    expect(mesh.count).toBe(1);

    for (let id = 0; id < 3; id++) {
      const raycaster = new Raycaster(new Vector3((id - 1) * 3 + 0.05, 0.03, 5), new Vector3(0, 0, -1));
      expect(actual(mesh, raycaster).map((hit) => hit.id)).toEqual([id]);
    }
  });

  it.each([FrontSide, BackSide, DoubleSide])('respects material groups, draw ranges and side %s', (side: Side) => {
    const geometry = new PlaneGeometry(0.6, 0.6);
    geometry.clearGroups();
    geometry.addGroup(3, 3, 1);
    geometry.addGroup(0, 3, 0);
    const materials = [new MeshBasicMaterial({ side }), new MeshBasicMaterial({ side: DoubleSide })];
    const mesh = create(geometry, materials);
    mesh.addInstances(2, (entity, id) => entity.position.x = id === 0 ? -0.5 : 0.5);
    if (withBVH) mesh.computeBVH();
    let total = 0;
    for (const [start, count] of [[0, 6], [0, 3], [3, 3], [0, 0]]) {
      geometry.setDrawRange(start, count);
      for (const z of [-2, 2]) {
        for (const x of [-0.6, -0.4, 0.4, 0.6]) {
          const raycaster = new Raycaster(new Vector3(x, 0.07, z), new Vector3(0, 0, -Math.sign(z)));
          const expected = reference(mesh, raycaster);
          expect(actual(mesh, raycaster)).toEqual(expected);
          total += expected.length;
        }
      }
    }
    expect(total).toBeGreaterThan(0);
  });

  it('keeps hit ownership when two meshes are hit alternately', () => {
    const a = create(new PlaneGeometry(0.4, 0.4));
    const b = create(new PlaneGeometry(0.4, 0.4));
    a.addInstances(1, (entity) => entity.position.x = -0.5);
    b.addInstances(1, (entity) => entity.position.x = 0.5);
    if (withBVH) {
      a.computeBVH();
      b.computeBVH();
    }
    a.updateMatrixWorld(true);
    b.updateMatrixWorld(true);
    for (const x of [-0.5, 0.5, -0.5, 0.5]) {
      const hits = new Raycaster(new Vector3(x, 0.03, 2), new Vector3(0, 0, -1)).intersectObjects([a, b]);
      expect(hits).toHaveLength(1);
      expect(hits[0].object).toBe(x < 0 ? a : b);
      expect(hits[0].instanceId).toBe(0);
      expect(hits[0].distance).toBeCloseTo(2);
      expect(hits[0].point.x).toBeCloseTo(x);
    }
  });

  it('returns nothing for empty meshes, singular world matrices and missing materials', () => {
    const mesh = create();
    const raycaster = new Raycaster(new Vector3(0.07, 0.03, 5), new Vector3(0, 0, -1));
    if (withBVH) mesh.computeBVH();
    expect(actual(mesh, raycaster)).toEqual([]);

    mesh.addInstances(1);
    expect(actual(mesh, raycaster).map((hit) => hit.id)).toEqual([0]);
    mesh.clearInstances();
    expect(actual(mesh, raycaster)).toEqual([]);

    mesh.addInstances(1);
    mesh.scale.set(0, 1, 1);
    expect(actual(mesh, raycaster)).toEqual([]);
    mesh.scale.set(1, 1, 1);

    const material = mesh.material;
    mesh.material = undefined as unknown as Material;
    expect(actual(mesh, raycaster)).toEqual([]);
    mesh.material = material;
    (material as MeshBasicMaterial).dispose();
  });
});

describe('InstancedMesh2.raycast paths', () => {
  it('BVH and linear paths agree after movement, removal and reuse', () => {
    const mesh = create();
    populateTransformed(mesh);
    mesh.computeBVH({ margin: 0.1 });
    const matrix = new Matrix4();
    for (let round = 0; round < 6; round++) {
      mesh.setMatrixAt(round % 6, matrix.makeRotationZ(round).setPosition(round * 0.3 - 1, 0.2, -round * 0.1));
      if (round === 2) mesh.removeInstances(4);
      if (round === 4) mesh.addInstances(1, (entity) => entity.position.set(0.4, -0.3, 0.2));
      const bvh = mesh.bvh;
      for (const raycaster of rays()) {
        const accelerated = actual(mesh, raycaster);
        mesh.bvh = null;
        const linear = actual(mesh, raycaster);
        mesh.bvh = bvh;
        expect(accelerated).toEqual(linear);
        expect(accelerated).toEqual(reference(mesh, raycaster));
      }
    }
  });

  it('computes a missing bounding sphere on the linear path', () => {
    const mesh = create();
    mesh.addInstances(2, (entity, id) => entity.position.x = id * 2);
    expect(mesh.boundingSphere).toBeNull();

    const hits = actual(mesh, new Raycaster(new Vector3(2.07, 0.03, 5), new Vector3(0, 0, -1)));

    expect(mesh.boundingSphere).not.toBeNull();
    expect(hits.map((hit) => hit.id)).toEqual([1]);
  });
});
