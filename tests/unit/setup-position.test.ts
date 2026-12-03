import { afterEach, describe, expect, it, vi } from 'vitest';
import { BufferGeometry, Float32BufferAttribute, Mesh, Skeleton, Uint16BufferAttribute } from 'three';
import { Node, NodeMaterial } from 'three/webgpu';
import type { NodeBuilder } from 'three/webgpu';
import { positionLocal } from 'three/tsl';
import { restorePatches } from '../../src/install/MethodPatcher.js';
import { patchSetupPosition } from '../../src/install/node/SetupPosition.js';
import { instancedTransform } from '../../src/nodes/InstanceTransform.js';
import { instancedSkinning } from '../../src/nodes/InstanceSkinning.js';
import { instancedBakedSkinning } from '../../src/nodes/InstanceBakedSkinning.js';

vi.mock('../../src/nodes/InstanceTransform.js', () => ({ instancedTransform: vi.fn(), updateInstance: vi.fn() }));
vi.mock('../../src/nodes/InstanceSkinning.js', () => ({ instancedSkinning: vi.fn() }));
vi.mock('../../src/nodes/InstanceBakedSkinning.js', () => ({ instancedBakedSkinning: vi.fn() }));

describe('setupPosition temporary material state (CPU wrapper contracts)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(instancedTransform).mockReset();
  });

  it.each([null, new Node()])('restores positionNode and propagates the original failure (%#)', (positionNode) => {
    const material = new NodeMaterial();
    material.positionNode = positionNode;
    const input = { context: {}, object: Object.assign(new Mesh(), { isInstancedMesh2: true, skeleton: null, _boneBuffer: null, _morphBuffer: null, _instanceOwner: { _morphBake: null }, _colorBuffer: null, _uniformLayout: null }) } as unknown as NodeBuilder;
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
    const input = { context: {}, object: Object.assign(new Mesh(), { isInstancedMesh2: true, skeleton: null, _boneBuffer: null, _morphBuffer: null, _instanceOwner: { _morphBake: null }, _colorBuffer: null, _uniformLayout: null }) } as unknown as NodeBuilder;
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

describe('setupPosition skinning entry (CPU wrapper contracts)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(instancedSkinning).mockReset();
    vi.mocked(instancedBakedSkinning).mockReset();
  });

  it.each([
    ['records and a skeletal bake', {}, {}, true],
    ['records without a skeletal bake', {}, null, false],
    ['a skeletal bake without records', null, {}, false],
    ['neither records nor a skeletal bake', null, null, false]
  ])('selects the baked entry only with both inputs: %s', (_name, records, bake, baked) => {
    const material = new NodeMaterial();
    const geometry = new BufferGeometry();
    geometry.setAttribute('skinIndex', new Uint16BufferAttribute([0, 0, 0, 0], 4));
    geometry.setAttribute('skinWeight', new Float32BufferAttribute([1, 0, 0, 0], 4));
    const mesh = Object.assign(new Mesh(geometry), {
      isInstancedMesh2: true, skeleton: new Skeleton([]), _boneBuffer: {}, _morphBuffer: null, _animationBuffer: records,
      _instanceOwner: { _morphBake: null, _skeletalBake: bake }, _colorBuffer: null, _uniformLayout: null
    });
    const input = { context: {}, object: mesh, geometry } as unknown as NodeBuilder;
    vi.spyOn(NodeMaterial.prototype, 'setupPosition').mockImplementation(() => positionLocal);
    try {
      patchSetupPosition();
      material.setupPosition(input);
      expect(instancedBakedSkinning).toHaveBeenCalledTimes(baked ? 1 : 0);
      expect(instancedSkinning).toHaveBeenCalledTimes(baked ? 0 : 1);
      expect(baked ? instancedBakedSkinning : instancedSkinning).toHaveBeenCalledWith(input, mesh);
    } finally {
      restorePatches();
      material.dispose();
      geometry.dispose();
    }
  });
});
