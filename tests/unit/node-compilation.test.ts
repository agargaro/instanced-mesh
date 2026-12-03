import { nodeBackend, nodeRendererCache } from '../helpers/nodeRendererCache.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, Camera, MeshBasicMaterial } from 'three';
import { WebGLBackend, WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { instanceIndex, int, uint, vec3 } from 'three/tsl';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';
import { InstanceBuffer } from '../../src/core/InstanceBuffer.js';
import { readAffineRows, transformPoint } from '../../src/nodes/AffineRows.js';
import { assignInstanceIdVarying, instanceId, instanceIdVarying } from '../../src/nodes/InstanceId.js';
import { TextureInstanceData } from '../../src/renderers/adapters/buffer/TextureInstanceData.js';
import { StorageInstanceData } from '../../src/renderers/adapters/buffer/StorageInstanceData.js';
import type { AttributeDrawIndices } from '../../src/renderers/adapters/buffer/AttributeDrawIndices.js';
import type { StorageDrawIndices } from '../../src/renderers/adapters/buffer/StorageDrawIndices.js';
import type { Node, NodeBuilder } from 'three/webgpu';

function prepare(backend: 'webgpu' | 'fallback') {
  const renderer = Object.assign(Object.create(WebGPURenderer.prototype) as WebGPURenderer, {
    ...nodeRendererCache(),
    backend: Object.assign(nodeBackend(backend === 'webgpu' ? WebGPUBackend.prototype : WebGLBackend.prototype), backend === 'webgpu' ? { isWebGPUBackend: true } : { isWebGLBackend: true }),
    init: vi.fn().mockResolvedValue(undefined), dispose: vi.fn()
  });
  prepareInstancedRenderer(renderer);
}

afterEach(() => {
  vi.restoreAllMocks();
  uninstallInstancedRenderer();
});

interface ResourceNode { value: unknown; bufferCount: number; access: string; nodeType: string }

function collect(node: Node, flag: string): ResourceNode[] {
  const result: ResourceNode[] = [];
  node.traverse((child) => {
    if (Reflect.get(child, flag) === true) result.push(child as never);
  });
  return result;
}

function resource(adapter: StorageInstanceData | TextureInstanceData): unknown {
  return adapter instanceof StorageInstanceData ? adapter.attribute : adapter.texture;
}

function resourceValues(node: Node): unknown[] {
  return [...collect(node, 'isStorageBufferNode'), ...collect(node, 'isTextureNode')].map((child) => child.value);
}

describe('stable shader access to replaceable resources', () => {
  interface OperandsNode { isVarNode?: boolean; node?: OperandsNode; aNode?: unknown; bNode?: unknown }

  /** Operands of an operator node, through the variable TSL may wrap it in. */
  function operands(node: OperandsNode): OperandsNode {
    return node.isVarNode === true && node.node !== undefined ? node.node : node;
  }

  it('reads the explicit storage index expression, reversed from the last drawn slot when the draw asks for it', () => {
    prepare('webgpu');
    const geometry = new BoxGeometry();
    const material = new MeshBasicMaterial();
    const mesh = new InstancedMesh2(geometry, material, { capacity: 96 });
    const index = uint(7);
    try {
      const adapter = mesh._indexBuffer.adapter as StorageDrawIndices;
      const slot = Reflect.get(adapter.createNode(index), 'indexNode') as { condNode: OperandsNode; ifNode: OperandsNode; elseNode: unknown };
      const reversed = operands(slot.ifNode);
      expect(slot.elseNode).toBe(index);
      expect(reversed.aNode).toBe(adapter.lastNode);
      expect(reversed.bNode).toBe(index);
      expect(operands(slot.condNode).aNode).toBe(adapter.reverseNode);
    } finally {
      mesh._indexBuffer.adapter.dispose();
      mesh._matrixBuffer.adapter.dispose();
      geometry.dispose();
      material.dispose();
    }
  });

  it.each(['webgpu', 'fallback'] as const)('carries the stable ID across stages through the varying of the draw-index adapter (%s)', (backend) => {
    prepare(backend);
    const geometry = new BoxGeometry();
    const material = new MeshBasicMaterial();
    const mesh = new InstancedMesh2(geometry, material, { capacity: 96 });
    try {
      const adapter = mesh._indexBuffer.adapter;
      const id = adapter.createIdVarying(adapter.createNode(instanceIndex), 'ezim2TestId');
      const varyings = collect(id, 'isPropertyNode') as unknown as Array<{ name: string; varying: boolean; nodeType: string }>;
      expect(varyings.map((varying) => [varying.name, varying.varying])).toEqual([['ezim2TestId', true]]);
      expect(collect(id, 'isVaryingNode')).toHaveLength(0);
      if (backend === 'webgpu') {
        expect(id).toBe(varyings[0]);
        expect(varyings[0].nodeType).toBe('uint');
      } else {
        expect(id).not.toBe(varyings[0]);
        expect(varyings[0].nodeType).toBe('float');
      }
    } finally {
      mesh._indexBuffer.adapter.dispose();
      mesh._matrixBuffer.adapter.dispose();
      geometry.dispose();
      material.dispose();
    }
  });

  it.each(['webgpu', 'fallback'] as const)('builds nodes through the selected adapters (%s)', (backend) => {
    prepare(backend);
    const geometry = new BoxGeometry();
    const material = new MeshBasicMaterial();
    const mesh = new InstancedMesh2(geometry, material, { capacity: 96 });
    const color = new InstanceBuffer(4, 96);
    try {
      const index = mesh._indexBuffer.adapter.createNode(instanceIndex);
      const matrix = transformPoint(readAffineRows(mesh._matrixBuffer.adapter.createItemReader(index.toInt())), vec3(0));
      const colorNode = color.adapter.createItemReader(index.toInt()).row(0);
      if (backend === 'webgpu') {
        expect(collect(index, 'isStorageBufferNode')[0]).toMatchObject({ access: 'readOnly', nodeType: 'uint', value: (mesh._indexBuffer.adapter as StorageDrawIndices).attributes[0] });
        expect(collect(matrix, 'isStorageBufferNode').find((node) => node.nodeType === 'vec4')).toMatchObject({ access: 'readOnly', value: resource(mesh._matrixBuffer.adapter as StorageInstanceData) });
        expect(collect(colorNode, 'isStorageBufferNode').find((node) => node.nodeType === 'vec4')).toMatchObject({ access: 'readOnly', value: resource(color.adapter as StorageInstanceData) });
      } else {
        expect(Reflect.get(index, 'attribute')).toBe((mesh._indexBuffer.adapter as AttributeDrawIndices).attribute);
        expect(Reflect.get(index, 'instanced')).toBe(true);
        expect(collect(matrix, 'isStorageBufferNode')).toHaveLength(0);
        const textures = collect(matrix, 'isTextureNode').map((node) => node.value);
        expect(textures.length).toBeGreaterThanOrEqual(3);
        expect(textures.every((value) => value === resource(mesh._matrixBuffer.adapter as TextureInstanceData))).toBe(true);
        expect(new Set(collect(colorNode, 'isTextureNode').map((node) => node.value))).toEqual(new Set([resource(color.adapter as TextureInstanceData)]));
      }
      uninstallInstancedRenderer();
      expect(() => {
        mesh._adapter.prepareSelection(new Camera(), 0);
      }).toThrow('uninstalled');
    } finally {
      mesh._matrixBuffer.adapter.dispose();
      mesh._indexBuffer.adapter.dispose();
      color.adapter.dispose();
      geometry.dispose();
      material.dispose();
    }
  });

  it.each(['webgpu', 'fallback'] as const)('points every built node at the replacement resource after resize (%s)', (backend) => {
    prepare(backend);
    const buffer = new InstanceBuffer(16, 0);
    const adapter = buffer.adapter as StorageInstanceData | TextureInstanceData;
    try {
      const empty = resource(adapter);
      const first = adapter.createItemReader(int(0)).row(0);
      const second = adapter.createItemReader(int(91)).row(3);
      expect(resourceValues(first).every((value) => value === empty)).toBe(true);
      buffer.increaseCapacity(96);
      const allocated = resource(adapter);
      expect(allocated).not.toBe(empty);
      for (const node of [first, second]) expect(resourceValues(node).every((value) => value === allocated)).toBe(true);
      buffer.increaseCapacity(1024);
      const grown = resource(adapter);
      expect(grown).not.toBe(allocated);
      for (const node of [first, second]) expect(resourceValues(node).every((value) => value === grown)).toBe(true);
      if (backend === 'webgpu') expect(new Set(collect(first, 'isStorageBufferNode').concat(collect(second, 'isStorageBufferNode'))).size).toBe(1);
      buffer.decreaseCapacity(0);
      expect(resourceValues(first).every((value) => value === empty)).toBe(true);
    } finally {
      adapter.dispose();
    }
  });

  it('keeps one storage index node and swaps its buffer on resize', () => {
    prepare('webgpu');
    const geometry = new BoxGeometry();
    const material = new MeshBasicMaterial();
    const mesh = new InstancedMesh2(geometry, material);
    const adapter = mesh._indexBuffer.adapter as StorageDrawIndices;
    try {
      const empty = adapter.attributes[0];
      const first = collect(adapter.createNode(instanceIndex), 'isStorageBufferNode')[0];
      const second = collect(adapter.createNode(uint(3)), 'isStorageBufferNode')[0];
      expect(second).toBe(first);
      expect(first.value).toBe(empty);
      mesh._indexBuffer.increaseCapacity(96);
      expect(first.value).toBe(adapter.attributes[0]);
      expect(adapter.attributes[0]).not.toBe(empty);
      mesh._indexBuffer.decreaseCapacity(0);
      expect(first.value).toBe(empty);
    } finally {
      adapter.dispose();
      mesh._matrixBuffer.adapter.dispose();
      geometry.dispose();
      material.dispose();
    }
  });

  it('reads vec4 rows of large items through one storage node and swaps its buffer on resize', () => {
    prepare('webgpu');
    const buffer = new InstanceBuffer(36, 2);
    const adapter = buffer.adapter as StorageInstanceData;
    try {
      const first = collect(adapter.createItemReader(int(0)).row(5), 'isStorageBufferNode');
      const second = collect(adapter.createItemReader(int(1)).row(7), 'isStorageBufferNode');
      expect(first).toHaveLength(1);
      expect(second[0]).toBe(first[0]);
      expect(first[0].value).toBe(adapter.attribute);
      expect(first[0].bufferCount).toBe(18);
      buffer.increaseCapacity(100);
      expect(first[0].value).toBe(adapter.attribute);
      expect(adapter.attribute.array).toBe(buffer.array);
    } finally {
      adapter.dispose();
    }
  });

  it('reads the three matrix rows from consecutive texels of the stable-ID row in the fallback', () => {
    prepare('fallback');
    const buffer = new InstanceBuffer(12, 17);
    const adapter = buffer.adapter as TextureInstanceData;
    try {
      const matrix = transformPoint(readAffineRows(adapter.createItemReader(int(5))), vec3(0));
      expect(collect(matrix, 'isTextureNode').filter((node) => Reflect.get(node, 'uvNode') !== null)).toHaveLength(3);
      const color = new InstanceBuffer(4, 17);
      expect(collect(color.adapter.createItemReader(int(5)).row(0), 'isTextureNode').filter((node) => Reflect.get(node, 'uvNode') !== null)).toHaveLength(1);
      color.adapter.dispose();
    } finally {
      adapter.dispose();
    }
  });

  it.each(['webgpu', 'fallback'] as const)('resolves the address of an item once for every row it reads, without division (%s)', (backend) => {
    prepare(backend);
    const buffer = new InstanceBuffer(36, 17);
    const reader = buffer.adapter.createItemReader(int(5));
    try {
      const rows = [reader.row(0), reader.row(4), reader.row(int(8))];
      const operators = new Map<unknown, Set<unknown>>();
      for (const row of rows) {
        row.traverse((child) => {
          const op = Reflect.get(child, 'op') as unknown;
          if (typeof op === 'string') operators.set(op, (operators.get(op) ?? new Set()).add(child));
        });
      }
      const count = (op: string): number => operators.get(op)?.size ?? 0;
      expect([count('/'), count('%'), count('*')]).toEqual([0, 0, 1]);
      expect([count('>>'), count('<<')]).toEqual(backend === 'webgpu' ? [0, 0] : [1, 1]);
      expect(rows.flatMap((row) => collect(row, 'isTextureSizeNode'))).toEqual([]);
    } finally {
      buffer.adapter.dispose();
    }
  });
});

describe('stable ID of a build', () => {
  it('reads the draw index once per builder and requires the instance position setup for the varying', () => {
    prepare('webgpu');
    const geometry = new BoxGeometry();
    const material = new MeshBasicMaterial();
    const mesh = new InstancedMesh2(geometry, material, { capacity: 4 });
    const builder = {} as NodeBuilder;
    try {
      expect(() => instanceIdVarying(builder)).toThrow('instance position setup');
      const id = instanceId(builder, mesh);
      expect(instanceId(builder, mesh)).toBe(id);
      expect(instanceId({} as NodeBuilder, mesh)).not.toBe(id);
      expect(() => instanceIdVarying(builder)).toThrow('instance position setup');
      assignInstanceIdVarying(builder, mesh);
      const varyings = collect(instanceIdVarying(builder), 'isPropertyNode') as unknown as Array<{ name: string; varying: boolean }>;
      expect(varyings.map((varying) => [varying.name, varying.varying])).toEqual([['ezim2Id', true]]);
    } finally {
      mesh._indexBuffer.adapter.dispose();
      mesh._matrixBuffer.adapter.dispose();
      geometry.dispose();
      material.dispose();
    }
  });
});
