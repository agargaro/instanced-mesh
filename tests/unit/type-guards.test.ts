import { Mesh, Object3D } from 'three';
import { describe, expect, it } from 'vitest';
import { isInstancedMesh2 } from '../../src/utils/isInstancedMesh2.js';

describe('isInstancedMesh2', () => {
  it.each([
    [new Object3D(), false],
    [new Mesh(), false],
    [Object.assign(new Object3D(), { isInstancedMesh2: false }), false],
    [Object.assign(new Object3D(), { isInstancedMesh2: 1 }), false],
    [Object.assign(new Object3D(), { isInstancedMesh2: 'true' }), false],
    [Object.assign(new Object3D(), { isInstancedMesh2: true }), true]
  ] as const)('reads the exact boolean type flag (%#)', (object, expected) => {
    expect(isInstancedMesh2(object)).toBe(expected);
  });

  it('supports inherited flags without using a property-existence probe', () => {
    const object = new Object3D();
    const prototype = Object.create(Object3D.prototype) as Object3D;
    Object.assign(prototype, { isInstancedMesh2: true });
    Object.setPrototypeOf(object, prototype);
    const target = new Proxy(object, {
      has() {
        throw new Error('Type detection must read the flag directly.');
      }
    });
    expect(isInstancedMesh2(target)).toBe(true);
  });
});
