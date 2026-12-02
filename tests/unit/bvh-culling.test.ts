import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, Euler, Frustum, Matrix4, MeshBasicMaterial, OrthographicCamera, PerspectiveCamera, Vector3, WebGLCoordinateSystem, WebGPUCoordinateSystem } from 'three';
import type { BufferGeometry, Camera, CoordinateSystem } from 'three';
import { InstancedMesh2 } from '../../src/index.js';
import type { BVHParams } from '../../src/index.js';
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
    (mesh.material as MeshBasicMaterial).dispose();
  }
  meshes.length = 0;
  vi.restoreAllMocks();
  uninstallInstancedRenderer();
});

function create(geometry: BufferGeometry, capacity = 16): InstancedMesh2 {
  const mesh = new InstancedMesh2(geometry, new MeshBasicMaterial(), { capacity });
  meshes.push(mesh);
  return mesh;
}

function random(seed: number): () => number {
  let state = seed >>> 0;
  return (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

interface Convention { name: string; coordinateSystem: CoordinateSystem; reversedDepth: boolean }

const conventions: Convention[] = [
  { name: 'WebGL', coordinateSystem: WebGLCoordinateSystem, reversedDepth: false },
  { name: 'WebGPU', coordinateSystem: WebGPUCoordinateSystem, reversedDepth: false },
  { name: 'WebGL reversed', coordinateSystem: WebGLCoordinateSystem, reversedDepth: true },
  { name: 'WebGPU reversed', coordinateSystem: WebGPUCoordinateSystem, reversedDepth: true }
];

const modes: { name: string; config: BVHParams }[] = [
  { name: 'boxes', config: {} },
  { name: 'accurate margin', config: { margin: 0.125, accurateCulling: true } }
];

const cases = modes.flatMap((mode) => conventions.map((convention) => ({ ...mode, convention })));

function configure<T extends Camera & { updateProjectionMatrix(): void }>(camera: T, convention: Convention): T {
  camera.coordinateSystem = convention.coordinateSystem;
  (camera as unknown as { _reversedDepth: boolean })._reversedDepth = convention.reversedDepth;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  return camera;
}

function expectedIds(mesh: InstancedMesh2, camera: Camera, margin = 0): number[] {
  mesh.updateMatrixWorld(true);
  const projection = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(mesh.matrixWorld);
  const frustum = new Frustum().setFromProjectionMatrix(projection, camera.coordinateSystem, camera.reversedDepth);
  const matrix = new Matrix4();
  const ids: number[] = [];
  for (let id = 0; id < mesh._instanceIdEnd; id++) {
    if (!mesh.getActiveAndVisibilityAt(id)) continue;
    const box = mesh.geometry.boundingBox!.clone().applyMatrix4(mesh.getMatrixAt(id, matrix)).expandByScalar(margin);
    if (frustum.intersectsBox(box)) ids.push(id);
  }
  return ids;
}

function selectedIds(mesh: InstancedMesh2, camera: Camera): number[] {
  mesh.updateMatrixWorld(true);
  mesh.performFrustumCulling(camera);
  return Array.from(mesh._indexBuffer.array.subarray(0, mesh.count)).sort((a, b) => a - b);
}

describe('BVH frustum selection', () => {
  it.each(cases)('handles tangency and epsilon offsets at all six planes ($name, $convention.name)', ({ config, convention }) => {
    const mesh = create(new BoxGeometry(0.5, 0.5, 0.5), 100);
    const camera = configure(new OrthographicCamera(-1, 1, 1, -1, 1, 9), convention);
    const positions: Vector3[] = [];
    for (const radius of [0, 0.25, Math.sqrt(3) * 0.25]) {
      for (const epsilon of [-1e-4, 0, 1e-4]) {
        const extent = 1 + radius + epsilon;
        positions.push(new Vector3(extent, 0, -5), new Vector3(-extent, 0, -5));
        positions.push(new Vector3(0, extent, -5), new Vector3(0, -extent, -5));
        positions.push(new Vector3(0, 0, -1 + radius + epsilon), new Vector3(0, 0, -9 - radius - epsilon));
      }
    }
    positions.push(new Vector3(0, 0, 0), new Vector3(0, 0, -5), new Vector3(2, 2, -5));
    mesh.addInstances(positions.length, (entity, id) => entity.position.copy(positions[id]));
    mesh.computeBVH(config);

    const expected = expectedIds(mesh, camera);

    expect(selectedIds(mesh, camera)).toEqual(expected);
    expect(expected).toContain(positions.length - 2);
    expect(expected).not.toContain(positions.length - 3);
    expect(expected).not.toContain(positions.length - 1);
  });

  it.each(conventions)('includes point-like instances on every plane ($name)', (convention) => {
    const mesh = create(new BoxGeometry(0, 0, 0), 8);
    const positions = [[1, 0, -5], [-1, 0, -5], [0, 1, -5], [0, -1, -5], [0, 0, -1], [0, 0, -9]];
    mesh.addInstances(6, (entity, id) => entity.position.fromArray(positions[id]));
    mesh.computeBVH();
    const camera = configure(new OrthographicCamera(-1, 1, 1, -1, 1, 9), convention);

    expect(selectedIds(mesh, camera)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it.each(cases)('agrees with the box reference across cameras, transforms and zoom ($name, $convention.name)', ({ config, convention }) => {
    const sample = random(0xc0111);
    const mesh = create(new BoxGeometry(0.1, 0.15, 6).translate(0.15, -0.1, 0.05), 160);
    mesh.position.set(-0.5, 0.3, -1);
    mesh.rotation.set(0.2, -0.3, 0.4);
    mesh.scale.set(1.5, 0.7, 2);
    mesh.addInstances(160, (entity) => {
      entity.position.set((sample() - 0.5) * 20, (sample() - 0.5) * 20, (sample() - 0.5) * 20);
      entity.scale.set(sample() * 2 - 1, sample() + 0.1, -(sample() + 0.1));
      entity.quaternion.setFromEuler(new Euler(sample(), sample(), sample()));
    });
    mesh.removeInstances(3, 17, 60, 110, 159);
    mesh.setVisibilityAt(4, false);
    mesh.setVisibilityAt(9, false);
    mesh.computeBVH(config);
    const cameras = [new PerspectiveCamera(50, 1.7, 0.5, 30), new OrthographicCamera(-4, 4, 3, -3, 0.5, 30)];
    for (const camera of cameras) {
      camera.position.set(3, 2, 6);
      camera.lookAt(0, 0, -1);
      for (const zoom of [0.5, 1, 3]) {
        camera.zoom = zoom;
        configure(camera, convention);
        const expected = expectedIds(mesh, camera);
        expect(expected.length).toBeGreaterThan(0);
        expect(selectedIds(mesh, camera)).toEqual(expected);
      }
    }
    const visited: number[] = [];
    mesh.onFrustumEnter = (id, camera): boolean => {
      expect(camera).toBe(cameras[0]);
      visited.push(id);
      return id % 2 === 0;
    };
    configure(cameras[0], convention);
    const expected = expectedIds(mesh, cameras[0]);
    expect(selectedIds(mesh, cameras[0])).toEqual(expected.filter((id) => id % 2 === 0));
    expect(visited.sort((a, b) => a - b)).toEqual(expected);
  });

  it.each(cases)('agrees with the box reference for cameras looking in every direction ($name, $convention.name)', ({ config, convention }) => {
    const sample = random(0xd1e5);
    const mesh = create(new BoxGeometry(0.3, 0.2, 1.5), 300);
    mesh.addInstances(300, (entity) => {
      entity.position.set((sample() - 0.5) * 16, (sample() - 0.5) * 16, (sample() - 0.5) * 16);
      entity.quaternion.setFromEuler(new Euler(sample() * 6, sample() * 6, sample() * 6));
    });
    mesh.computeBVH(config);
    const camera = new PerspectiveCamera(70, 1.3, 0.2, 12);
    for (let x = -1; x <= 1; x++) {
      for (let y = -1; y <= 1; y++) {
        for (let z = -1; z <= 1; z++) {
          if (x === 0 && y === 0 && z === 0) continue;
          camera.up.set(y === 0 ? 0 : 1, y === 0 ? 1 : 0, 0);
          camera.lookAt(x, y, z);
          configure(camera, convention);
          const expected = expectedIds(mesh, camera);
          expect(expected.length).toBeGreaterThan(0);
          expect(selectedIds(mesh, camera)).toEqual(expected);
        }
      }
    }
  });

  it.each([true, false])('removes the margin only with accurate culling (accurateCulling=%s)', (accurateCulling) => {
    const mesh = create(new BoxGeometry(0.1, 0.1, 0.1));
    mesh.addInstances(2, (entity, id) => entity.position.set(id === 0 ? 1.2 : 0, 0, -5));
    mesh.computeBVH({ margin: 0.5, accurateCulling });
    const camera = configure(new OrthographicCamera(-1, 1, 1, -1, 1, 9), conventions[0]);

    expect(selectedIds(mesh, camera)).toEqual(accurateCulling ? [1] : [0, 1]);
    expect(selectedIds(mesh, camera)).toEqual(accurateCulling ? expectedIds(mesh, camera) : expectedIds(mesh, camera, 0.5));
  });

  it('follows movement, removal, reuse and clearing', () => {
    const sample = random(0xbab1);
    const mesh = create(new BoxGeometry(0.3, 0.2, 0.4), 64);
    const camera = configure(new PerspectiveCamera(60, 1, 0.1, 50), conventions[1]);
    camera.position.set(0, 0, 4);
    camera.updateMatrixWorld(true);
    mesh.addInstances(48, (entity) => {
      entity.position.set((sample() - 0.5) * 8, (sample() - 0.5) * 8, -sample() * 8);
      entity.scale.set(0.5 + sample(), -0.5 - sample(), 0.5 + sample());
      entity.quaternion.setFromEuler(new Euler(sample(), sample(), sample()));
    });
    mesh.computeBVH({ margin: 0.2 });
    for (let round = 0; round < 12; round++) {
      mesh.removeInstances(round % 10);
      mesh.addInstances(1, (entity) => entity.position.set((sample() - 0.5) * 8, 0, -sample() * 8));
      mesh.setMatrixAt(20 + round, new Matrix4().makeTranslation((sample() - 0.5) * 30, (sample() - 0.5) * 8, -sample() * 8));
      mesh.setVisibilityAt(30 + round, round % 2 === 0);
      expect(selectedIds(mesh, camera)).toEqual(expectedIds(mesh, camera));
    }
    camera.position.x = 6;
    camera.updateMatrixWorld(true);
    expect(selectedIds(mesh, camera)).toEqual(expectedIds(mesh, camera));
    camera.position.x = 0;
    camera.updateMatrixWorld(true);
    mesh.clearInstances();
    expect(selectedIds(mesh, camera)).toEqual([]);
    mesh.addInstances(2);
    expect(selectedIds(mesh, camera)).toEqual([0, 1]);
  });

  it('keeps its selection when onFrustumEnter selects another BVH mesh', () => {
    const camera = configure(new PerspectiveCamera(60, 1, 0.1, 50), conventions[0]);
    const outer = create(new BoxGeometry(0.4, 0.4, 0.4), 40);
    const inner = create(new BoxGeometry(0.4, 0.4, 0.4), 40);
    for (const mesh of [outer, inner]) {
      mesh.addInstances(40, (entity, id) => entity.position.set((id % 8) - 4, Math.floor(id / 8) - 2, -5 - id * 0.1));
      mesh.computeBVH({ margin: 0.1 });
    }
    inner.position.x = 3;
    const innerExpected = expectedIds(inner, camera);
    outer.onFrustumEnter = (id): boolean => {
      expect(selectedIds(inner, camera)).toEqual(innerExpected);
      return id % 3 !== 0;
    };

    expect(selectedIds(outer, camera)).toEqual(expectedIds(outer, camera).filter((id) => id % 3 !== 0));
  });

  it('selects nothing for empty and all-hidden populations', () => {
    const mesh = create(new BoxGeometry());
    const camera = configure(new OrthographicCamera(-1, 1, 1, -1, 1, 9), conventions[0]);
    mesh.computeBVH();
    expect(selectedIds(mesh, camera)).toEqual([]);
    mesh.addInstances(3, (entity) => entity.position.z = -5);
    expect(selectedIds(mesh, camera)).toEqual([0, 1, 2]);
    for (let id = 0; id < 3; id++) mesh.setVisibilityAt(id, false);
    expect(selectedIds(mesh, camera)).toEqual([]);
  });

  it('selects nothing for empty geometry bounds', async () => {
    const { BufferGeometry } = await import('three');
    const mesh = create(new BufferGeometry());
    mesh.addInstances(3);
    mesh.computeBVH();
    const camera = configure(new OrthographicCamera(-1, 1, 1, -1, -1, 9), conventions[0]);

    expect(selectedIds(mesh, camera)).toEqual([]);
  });

  it('selects linearly with spheres again after disposal', () => {
    const mesh = create(new BoxGeometry(0.5, 0.5, 0.5));
    mesh.addInstances(1, (entity) => {
      entity.position.set(1.3, 1.3, -5);
    });
    const camera = configure(new OrthographicCamera(-1, 1, 1, -1, 1, 9), conventions[0]);
    mesh.computeBVH();
    expect(selectedIds(mesh, camera)).toEqual([]);

    mesh.disposeBVH();

    expect(selectedIds(mesh, camera)).toEqual([0]);
  });
});

describe('BVH selection cache', () => {
  it('selects again after BVH creation, disposal, assignment and accurateCulling changes', () => {
    const mesh = create(new BoxGeometry());
    mesh.addInstances(3, (entity, id) => entity.position.set(id, 0, -5));
    const camera = configure(new OrthographicCamera(-4, 4, 4, -4, 1, 9), conventions[0]);
    mesh.updateMatrixWorld(true);
    const spy = vi.spyOn(mesh, 'performFrustumCulling');
    const adapter = mesh._adapter;

    adapter.prepareSelection(camera, 0);
    adapter.prepareSelection(camera, 0);
    expect(spy).toHaveBeenCalledTimes(1);
    mesh.computeBVH({ margin: 0.1 });
    adapter.prepareSelection(camera, 0);
    expect(spy).toHaveBeenCalledTimes(2);
    mesh.computeBVH();
    adapter.prepareSelection(camera, 0);
    expect(spy).toHaveBeenCalledTimes(3);
    mesh.bvh!.accurateCulling = false;
    adapter.prepareSelection(camera, 0);
    expect(spy).toHaveBeenCalledTimes(4);
    const bvh = mesh.bvh;
    mesh.bvh = bvh;
    adapter.prepareSelection(camera, 0);
    expect(spy).toHaveBeenCalledTimes(5);
    mesh.disposeBVH();
    adapter.prepareSelection(camera, 0);
    expect(spy).toHaveBeenCalledTimes(6);
    adapter.prepareSelection(camera, 0);
    expect(spy).toHaveBeenCalledTimes(6);
  });
});
