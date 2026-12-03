import { describe, expect, it } from 'vitest';
import { DataTexture } from 'three';
import { ivec2 } from 'three/tsl';
import { dataTextureNode } from '../../src/nodes/DataTextureNode.js';

describe('dataTextureNode', () => {
  it('keeps loads free of the texture matrix, also on the nodes that load clones', () => {
    const texture = new DataTexture(new Float32Array(4), 1, 1);
    const node = dataTextureNode(texture);
    const load = node.load(ivec2(0, 0));
    expect(node.updateMatrix).toBe(false);
    expect(load.updateMatrix).toBe(false);
    expect(load.constructor).toBe(node.constructor);
    expect(load.value).toBe(texture);
    const matrixToggle = node as unknown as { setUpdateMatrix(value: boolean): unknown };
    expect(matrixToggle.setUpdateMatrix(true)).toBe(node);
    expect(node.updateMatrix).toBe(false);
    texture.dispose();
  });
});
