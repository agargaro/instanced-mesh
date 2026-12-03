import type { Texture } from 'three';
import { nodeObject } from 'three/tsl';
import type { Node, NodeBuilder } from 'three/webgpu';
import { TextureNode } from 'three/webgpu';

/** Data texture read with integer loads: no UV transform and no y-flip, which three.js adds to every texture read. */
class DataTextureNode extends TextureNode {
  public setUpdateMatrix(): this {
    return this;
  }

  public setupUV(_builder: NodeBuilder, uvNode: Node): Node {
    return uvNode;
  }
}

/** Texture node of `value` whose `load` reads the texel at the given coordinates and nothing else. */
export function dataTextureNode(value: Texture): TextureNode {
  return nodeObject(new DataTextureNode(value));
}
