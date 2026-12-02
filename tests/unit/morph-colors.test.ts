import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, Float32BufferAttribute, Mesh, MeshBasicMaterial } from 'three';
import { Node, NodeMaterial } from 'three/webgpu';
import type { NodeBuilder } from 'three/webgpu';
import type { InstancedMesh2 } from '../../src/index.js';
import { restorePatches } from '../../src/install/MethodPatcher.js';
import { patchSetupDiffuseColor } from '../../src/install/node/SetupDiffuseColor.js';
import { morphsInstanceColors } from '../../src/utils/morphAttributes.js';

function geometry(positions: boolean, colors: boolean): BoxGeometry {
  const box = new BoxGeometry();
  const count = box.getAttribute('position').count;
  if (positions) box.morphAttributes.position = [new Float32BufferAttribute(new Float32Array(count * 3), 3)];
  if (colors) box.morphAttributes.color = [new Float32BufferAttribute(new Float32Array(count * 4), 4)];
  return box;
}

function instanced(weights: boolean): InstancedMesh2 {
  return Object.assign(new Mesh(), { isInstancedMesh2: true, _colorBuffer: null, _morphBuffer: weights ? {} : null, _instanceOwner: { _morphBake: null } }) as unknown as InstancedMesh2;
}

describe('instance color morphing predicate', () => {
  it('morphs colors only with instance weights, position and color targets and vertexColors', () => {
    const colored = new MeshBasicMaterial({ vertexColors: true });
    const plain = new MeshBasicMaterial();
    const full = geometry(true, true);
    expect(morphsInstanceColors(instanced(true), full, colored)).toBe(true);
    expect(morphsInstanceColors(instanced(false), full, colored)).toBe(false);
    expect(morphsInstanceColors(instanced(true), full, plain)).toBe(false);
    expect(morphsInstanceColors(instanced(true), geometry(false, true), colored)).toBe(false);
    expect(morphsInstanceColors(instanced(true), geometry(true, false), colored)).toBe(false);
  });
});

describe('setupDiffuseColor with instance color morphing (CPU wrapper contracts)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('runs the original without vertexColors and with an opacity node, restoring both when it fails', () => {
    const material = new NodeMaterial();
    material.vertexColors = true;
    const opacityNode = new Node();
    material.opacityNode = opacityNode;
    const input = { object: instanced(true), geometry: geometry(true, true), material } as unknown as NodeBuilder;
    const failure = new Error('original setup failed');
    const original = vi.spyOn(NodeMaterial.prototype, 'setupDiffuseColor').mockImplementation(function (this: NodeMaterial) {
      expect(this.vertexColors).toBe(false);
      expect(this.opacityNode).not.toBe(opacityNode);
      expect(this.opacityNode).not.toBeNull();
      throw failure;
    });
    try {
      patchSetupDiffuseColor();
      expect(() => {
        material.setupDiffuseColor(input);
      }).toThrow(failure);
      expect(original).toHaveBeenCalledOnce();
      expect(material.vertexColors).toBe(true);
      expect(material.opacityNode).toBe(opacityNode);
    } finally {
      restorePatches();
      material.dispose();
    }
  });

  it('calls the original unchanged for builds that do not morph instance colors', () => {
    const material = new NodeMaterial();
    material.vertexColors = true;
    const inputs = [
      { object: instanced(false), geometry: geometry(true, true), material },
      { object: new Mesh(), geometry: geometry(true, true), material }
    ] as unknown as NodeBuilder[];
    const original = vi.spyOn(NodeMaterial.prototype, 'setupDiffuseColor').mockImplementation(function (this: NodeMaterial) {
      expect(this.vertexColors).toBe(true);
      expect(this.opacityNode).toBeNull();
    });
    try {
      patchSetupDiffuseColor();
      for (const input of inputs) material.setupDiffuseColor(input);
      expect(original).toHaveBeenCalledTimes(2);
    } finally {
      restorePatches();
      material.dispose();
    }
  });
});
