import { afterEach, describe, expect, it, vi } from 'vitest';
import { Mesh } from 'three';
import { Node, NodeMaterial } from 'three/webgpu';
import type { NodeBuilder } from 'three/webgpu';
import { positionLocal } from 'three/tsl';
import { restorePatches } from '../../src/install/MethodPatcher.js';
import { patchSetupPosition } from '../../src/install/node/SetupPosition.js';
import { instancedTransform } from '../../src/nodes/InstanceTransform.js';

vi.mock('../../src/nodes/InstanceTransform.js', () => ({ instancedTransform: vi.fn(), updateInstance: vi.fn() }));

describe('setupPosition temporary material state (CPU wrapper contracts)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(instancedTransform).mockReset();
  });

  it.each([null, new Node()])('restores positionNode and propagates the original failure (%#)', (positionNode) => {
    const material = new NodeMaterial();
    material.positionNode = positionNode;
    const input = { object: Object.assign(new Mesh(), { isInstancedMesh2: true, skeleton: null, _boneBuffer: null, _morphBuffer: null, _instanceOwner: { _morphBake: null }, _colorBuffer: null, _uniformLayout: null }) } as unknown as NodeBuilder;
    const failure = new Error('original setup failed');
    const original = vi.spyOn(NodeMaterial.prototype, 'setupPosition').mockImplementation(function (this: NodeMaterial, builder) {
      expect(this).toBe(material);
      expect(this.positionNode).toBeNull();
      expect(builder).toBe(input);
      throw failure;
    });
    try {
      patchSetupPosition();
      let thrown: unknown;
      try {
        material.setupPosition(input);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBe(failure);
      expect(material.positionNode).toBe(positionNode);
      expect(original).toHaveBeenCalledOnce();
      expect(instancedTransform).not.toHaveBeenCalled();
    } finally {
      restorePatches();
      material.dispose();
    }
  });

  it('restores positionNode before invoking the instance node after successful original setup', () => {
    const material = new NodeMaterial();
    const positionNode = new Node();
    material.positionNode = positionNode;
    const input = { object: Object.assign(new Mesh(), { isInstancedMesh2: true, skeleton: null, _boneBuffer: null, _morphBuffer: null, _instanceOwner: { _morphBake: null }, _colorBuffer: null, _uniformLayout: null }) } as unknown as NodeBuilder;
    vi.spyOn(NodeMaterial.prototype, 'setupPosition').mockImplementation(function (this: NodeMaterial) {
      expect(this.positionNode).toBeNull();
      return positionLocal;
    });
    const failure = new Error('instance setup failed');
    vi.mocked(instancedTransform).mockImplementation(() => {
      expect(material.positionNode).toBe(positionNode);
      throw failure;
    });
    try {
      patchSetupPosition();
      expect(() => {
        material.setupPosition(input);
      }).toThrow(failure);
      expect(material.positionNode).toBe(positionNode);
      expect(instancedTransform).toHaveBeenCalledExactlyOnceWith(input, input.object);
    } finally {
      restorePatches();
      material.dispose();
    }
  });
});
