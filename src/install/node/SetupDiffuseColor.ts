import type { Node, NodeBuilder } from 'three/webgpu';
import { NodeMaterial } from 'three/webgpu';
import { diffuseColor, float, materialOpacity } from 'three/tsl';
import { instancedColor } from '../../nodes/InstanceTransform.js';
import { morphedVertexColor } from '../../nodes/InstanceMorph.js';
import { isInstancedMesh2 } from '../../utils/isInstancedMesh2.js';
import { morphsInstanceColors } from '../../utils/morphAttributes.js';
import { patchMethod } from '../MethodPatcher.js';

/** Instance colors, and instance-morphed vertex colors, multiply the alpha before the alpha test and the RGB into the diffuse color. */
export function patchSetupDiffuseColor(): void {
  patchMethod(NodeMaterial.prototype, 'setupDiffuseColor', (original) => function (this: NodeMaterial, builder) {
    const mesh = builder.object;
    const isInstanced = isInstancedMesh2(mesh);
    const instanceColor = isInstanced && mesh._colorBuffer !== null ? instancedColor(builder, mesh) : null;
    const morphColor = isInstanced && morphsInstanceColors(mesh, builder.geometry, this) ? morphedVertexColor(builder) : null;

    if (instanceColor !== null || morphColor !== null) {
      setupWithInstanceColors(this, builder, original, instanceColor, morphColor);
    } else {
      original.call(this, builder);
    }
  });
}

function setupWithInstanceColors(material: NodeMaterial, builder: NodeBuilder, original: NodeMaterial['setupDiffuseColor'],
  instanceColor: Node<'vec4'> | null, morphColor: Node<'vec4'> | null): void {
  setupWithInstanceOpacity(material, builder, original, instanceColor, morphColor);

  if (instanceColor !== null) {
    diffuseColor.rgb.mulAssign(instanceColor.rgb);
  }

  if (morphColor !== null) {
    diffuseColor.rgb.mulAssign(morphColor.rgb);
  }
}

function setupWithInstanceOpacity(material: NodeMaterial, builder: NodeBuilder, original: NodeMaterial['setupDiffuseColor'],
  instanceColor: Node<'vec4'> | null, morphColor: Node<'vec4'> | null): void {
  const opacityNode = material.opacityNode;
  const vertexColors = material.vertexColors;
  const opacity = opacityNode !== null ? float(opacityNode as Node<'float'>) : materialOpacity;
  const instanceOpacity = instanceColor !== null ? opacity.mul(instanceColor.a) : opacity;

  if (morphColor !== null) {
    material.opacityNode = instanceOpacity.mul(morphColor.a);
    material.vertexColors = false;
  } else {
    material.opacityNode = instanceOpacity;
  }

  try {
    original.call(material, builder);
  } finally {
    material.opacityNode = opacityNode;
    material.vertexColors = vertexColors;
  }
}
