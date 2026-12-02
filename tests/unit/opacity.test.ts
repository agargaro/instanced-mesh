import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, Color, MeshBasicMaterial } from 'three';
import type { BufferGeometry, Material } from 'three';
import { InstancedMesh2 } from '../../src/index.js';
import type { InstancedMesh2Params } from '../../src/index.js';
import { setupBufferContext } from '../helpers/setupBufferContext.js';
import { expectListed, listedIds } from '../helpers/changeList.js';

setupBufferContext();

const resources: Array<BufferGeometry | Material> = [];
afterEach(() => {
  for (const resource of resources) resource.dispose();
  resources.length = 0;
});

function create(options: InstancedMesh2Params = {}, count = 0): InstancedMesh2 {
  const geometry = new BoxGeometry();
  const material = new MeshBasicMaterial();
  resources.push(geometry, material);
  return new InstancedMesh2(geometry, material, options).addInstances(count);
}

function rgba(mesh: InstancedMesh2, id: number): number[] {
  const buffer = mesh._colorBuffer;
  if (buffer === null) throw new Error('Missing color buffer.');
  return Array.from(buffer.array.subarray(id * 4, id * 4 + 4));
}

describe('per-instance opacity', () => {
  it('reads 1 without color buffer and white color without logging', () => {
    const mesh = create({ capacity: 4 }, 4);
    const error = vi.spyOn(console, 'error');
    const target = new Color(0.25, 0.5, 0.75);
    expect(mesh.getOpacityAt(3)).toBe(1);
    expect(mesh.getColorAt(3, target)).toBe(target);
    expect(target).toEqual(new Color(1, 1, 1));
    expect(mesh._colorBuffer).toBeNull();
    expect(error).not.toHaveBeenCalled();
  });

  it('creates a white buffer on the first write, invalidates the shader once and marks only the written ID', () => {
    const mesh = create({ capacity: 64 }, 4);
    const invalidate = vi.spyOn(mesh._adapter, 'invalidateShader');
    mesh.setOpacityAt(2, 0.5);
    const buffer = mesh._colorBuffer;
    expect(buffer).not.toBeNull();
    expect(invalidate).toHaveBeenCalledOnce();
    expect(rgba(mesh, 0)).toEqual([1, 1, 1, 1]);
    expect(rgba(mesh, 2)).toEqual([1, 1, 1, 0.5]);
    buffer!.partialUpdate = true;
    const version = buffer!.version;
    const logged = listedIds(buffer!);
    mesh.setOpacityAt(1, 0.25);
    expect(invalidate).toHaveBeenCalledOnce();
    expect(buffer!.version).toBe(version + 1);
    expectListed(buffer!, logged, 1);
  });

  it('keeps color and opacity channels independent', () => {
    const mesh = create({ capacity: 4 }, 4);
    mesh.setColorAt(0, new Color(0.25, 0.5, 0.75));
    expect(mesh.getOpacityAt(0)).toBe(1);
    mesh.setOpacityAt(0, 0.125);
    expect(mesh.getColorAt(0, new Color())).toEqual(new Color(0.25, 0.5, 0.75));
    mesh.setColorAt(0, 0xff0000);
    expect(mesh.getOpacityAt(0)).toBe(0.125);
    expect(rgba(mesh, 0)).toEqual([1, 0, 0, 0.125]);
  });

  it('stores values unchanged at sparse and boundary IDs', () => {
    const mesh = create({ capacity: 17 }, 17);
    const values = [0, 1, -0.5, 2.5, 0.375];
    const ids = [0, 1, 8, 15, 16];
    for (let i = 0; i < ids.length; i++) mesh.setOpacityAt(ids[i], values[i]);
    for (let i = 0; i < ids.length; i++) expect(mesh.getOpacityAt(ids[i])).toBe(values[i]);
    expect(mesh.getOpacityAt(2)).toBe(1);
  });

  it('preserves live opacity through growth and shrink and initializes new IDs to 1', () => {
    const mesh = create({ capacity: 2, maxCapacity: 600 }, 2);
    mesh.setOpacityAt(0, 0.5);
    mesh.setOpacityAt(1, 0.25);
    for (const capacity of [3, 17, 65, 513]) {
      mesh.resizeCapacity(capacity);
      expect(mesh.getOpacityAt(0)).toBe(0.5);
      expect(mesh.getOpacityAt(1)).toBe(0.25);
      expect(mesh.getOpacityAt(capacity - 1)).toBe(1);
    }
    mesh.addInstances(400);
    expect(mesh.getOpacityAt(401)).toBe(1);
    mesh.removeInstances(...Array.from({ length: 400 }, (_value, index) => index + 2));
    mesh.resizeCapacity(2);
    expect(mesh.getOpacityAt(0)).toBe(0.5);
    expect(mesh.getOpacityAt(1)).toBe(0.25);
  });

  it('resets removed and reused IDs to white and opacity 1 and keeps survivors', () => {
    for (const createEntityArray of [false, true]) {
      const mesh = create({ capacity: 3, createEntityArray }, 3);
      mesh.setColorAt(0, 0xff0000);
      mesh.setColorAt(1, 0x00ff00);
      mesh.setOpacityAt(0, 0.25);
      mesh.setOpacityAt(1, 0.5);
      mesh.removeInstances(1);
      mesh.addInstances(1);
      expect(mesh.getActiveAt(1)).toBe(true);
      expect(rgba(mesh, 1)).toEqual([1, 1, 1, 1]);
      expect(rgba(mesh, 0)).toEqual([1, 0, 0, 0.25]);
      mesh.clearInstances().addInstances(3);
      expect(rgba(mesh, 0)).toEqual([1, 1, 1, 1]);
    }
  });

  it('acts on the owner buffer from a LOD level and shares it with every level', () => {
    const mesh = create({ capacity: 2 }, 2);
    const geometry = new BoxGeometry();
    const material = new MeshBasicMaterial();
    resources.push(geometry, material);
    mesh.addLOD(geometry, material, 3);
    const level = mesh.LODInfo!.objects[1];
    const invalidate = vi.spyOn(level._adapter, 'invalidateShader');
    level.setOpacityAt(1, 0.75);
    expect(mesh._colorBuffer).not.toBeNull();
    expect(level._colorBuffer).toBe(mesh._colorBuffer);
    expect(invalidate).toHaveBeenCalledOnce();
    expect(mesh.getOpacityAt(1)).toBe(0.75);
    mesh.setOpacityAt(0, 0.125);
    expect(level.getOpacityAt(0)).toBe(0.125);
  });

  it('reads and writes entity opacity through the mesh with and without an entity array', () => {
    const persistent = create({ capacity: 2, createEntityArray: true }, 2);
    const entity = persistent.instances![1];
    expect(entity.opacity).toBe(1);
    entity.opacity = 0.5;
    expect(entity.opacity).toBe(0.5);
    expect(persistent.getOpacityAt(1)).toBe(0.5);
    expect(persistent.getOpacityAt(0)).toBe(1);

    const temporary = create({ capacity: 2 }, 0);
    temporary.addInstances(2, (instance, id) => {
      instance.opacity = id === 0 ? 0.25 : 0.75;
    });
    expect(temporary.getOpacityAt(0)).toBe(0.25);
    expect(temporary.getOpacityAt(1)).toBe(0.75);
    temporary.updateInstances((instance) => {
      instance.opacity *= 2;
    });
    expect(temporary.getOpacityAt(0)).toBe(0.5);
    expect(temporary.getOpacityAt(1)).toBe(1.5);
  });
});
