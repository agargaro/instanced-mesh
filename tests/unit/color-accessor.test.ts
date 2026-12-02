import { createAllocatedBuffer } from '../helpers/createAllocatedBuffer.js';
import { ownInstances } from '../helpers/ownInstances.js';
import { setupBufferContext } from '../helpers/setupBufferContext.js';
import { describe, expect, it, vi } from 'vitest';
import { Color } from 'three';
import { InstancedMesh2 } from '../../src/core/InstancedMesh2.js';
import '../../src/features/Accessor.js';

setupBufferContext();

describe('getColorAt', () => {
  it('reads RGB at sparse and boundary IDs, preserves padding and returns the target', () => {
    const buffer = createAllocatedBuffer(4, 4);
    const owner = ownInstances(Object.assign(Object.create(InstancedMesh2.prototype) as InstancedMesh2, { _colorBuffer: buffer }));
    for (let index = 0; index < buffer.array.length; index++) buffer.array[index] = index * 0.125 - 1;
    const original = buffer.array.slice();
    const target = new Color();
    const fromArray = vi.spyOn(target, 'fromArray');
    try {
      for (const id of [0, 2, 3]) {
        expect(owner.getColorAt(id, target)).toBe(target);
        expect(target).toEqual(new Color().fromArray(original, id * 4));
      }
      expect(fromArray).not.toHaveBeenCalled();
      expect(buffer.array).toEqual(original);
    } finally {
      fromArray.mockRestore();
    }
  });

  it('reads the current buffer after growth, writes and shrinkage', () => {
    const buffer = createAllocatedBuffer(4, 1);
    const owner = ownInstances(Object.assign(Object.create(InstancedMesh2.prototype) as InstancedMesh2, { _colorBuffer: buffer }));
    const oldArray = buffer.array;
    const target = new Color();
    buffer.increaseCapacity(16);
    owner.setColorAt(15, new Color(0.25, 0.5, 0.75));
    expect(owner.getColorAt(15, target)).toEqual(new Color(0.25, 0.5, 0.75));
    oldArray.fill(50);
    owner.setColorAt(0, new Color(-1, 2, 0.125));
    buffer.decreaseCapacity(1);
    expect(owner.getColorAt(0, target)).toEqual(new Color(-1, 2, 0.125));
  });

  it('writes white into the target without buffer, as InstancedMesh.getColorAt', () => {
    const owner = ownInstances(Object.assign(Object.create(InstancedMesh2.prototype) as InstancedMesh2, { _colorBuffer: null }));
    const target = new Color(0.25, 0.5, 0.75);
    const error = vi.spyOn(console, 'error');
    try {
      expect(owner.getColorAt(0, target)).toBe(target);
      expect(target).toEqual(new Color(1, 1, 1));
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });
});
