import type { BufferGeometry, Texture } from 'three';
import type { NodeBuilder } from 'three/webgpu';
import { NodeMaterial } from 'three/webgpu';
import { highpModelNormalViewMatrix, highpModelViewMatrix, OnObjectUpdate, positionLocal, subBuild } from 'three/tsl';
import type { InstancedMesh2 } from '../../core/InstancedMesh2.js';
import { applyDisplacement, instancedTransform } from '../../nodes/InstanceTransform.js';
import { instancedMorph } from '../../nodes/InstanceMorph.js';
import { instancedVertexFrames } from '../../nodes/InstanceVertexFrames.js';
import { instancedSkinning } from '../../nodes/InstanceSkinning.js';
import { instancedBakedSkinning } from '../../nodes/InstanceBakedSkinning.js';
import { assignInstanceIdVarying } from '../../nodes/InstanceId.js';
import { updateInstance } from '../../renderers/adapters/mesh/NodeInstancedMesh2Adapter.js';
import { isInstancedMesh2 } from '../../utils/isInstancedMesh2.js';
import { drawsSkinned } from '../../utils/skinAttributes.js';
import { patchMethod } from '../MethodPatcher.js';
import type { NodeBuilderViewMatrices } from '../ThreeInternals.js';

type DisplacedMaterial = NodeMaterial & { displacementMap?: Texture | null };

const noMorphAttributes: BufferGeometry['morphAttributes'] = {};

/** Runs the original setup without what instancing replaces, then instance morphing, skinning, displacement, the instance transform and `positionNode`. */
export function patchSetupPosition(): void {
  patchMethod(NodeMaterial.prototype, 'setupPosition', (original) => function (this: NodeMaterial, builder) {
    const mesh = builder.object;

    if (!isInstancedMesh2(mesh)) return original.call(this, builder);

    const positionNode = this.positionNode;
    const geometry = builder.geometry;
    const hasMorphInput = mesh._morphBuffer !== null || mesh._instanceOwner._morphBake !== null;
    const isMorphed = hasMorphInput && geometry.morphAttributes.position !== undefined;
    const isSkinned = mesh.skeleton !== null && drawsSkinned(geometry);
    const displacementMap = isMorphed || isSkinned ? (this as DisplacedMaterial).displacementMap ?? null : null;

    useObjectViewMatrices(builder);
    prepareInstanceReads(builder, mesh);
    setupWithoutInstanceInputs(this, builder, original, positionNode, isMorphed, displacementMap);
    applyInstancePosition(builder, mesh, isMorphed, isSkinned, displacementMap !== null);

    if (positionNode !== null) {
      positionLocal.assign(subBuild(positionNode, 'POSITION', 'vec3'));
    }

    return positionLocal;
  });
}

function useObjectViewMatrices(builder: NodeBuilder): void {
  const context = builder.context as NodeBuilderViewMatrices;

  context.modelViewMatrix ??= highpModelViewMatrix;
  context.modelNormalViewMatrix ??= highpModelNormalViewMatrix;
}

function prepareInstanceReads(builder: NodeBuilder, mesh: InstancedMesh2): void {
  OnObjectUpdate(updateInstance);

  if (mesh._colorBuffer !== null || mesh._uniformLayout !== null) {
    assignInstanceIdVarying(builder, mesh);
  }
}

function setupWithoutInstanceInputs(material: DisplacedMaterial, builder: NodeBuilder, original: NodeMaterial['setupPosition'],
  positionNode: NodeMaterial['positionNode'], isMorphed: boolean, displacementMap: Texture | null): void {
  const geometry = builder.geometry;
  const morphAttributes = isMorphed ? geometry.morphAttributes : null;

  hideInstanceInputs(material, geometry, isMorphed, displacementMap);

  try {
    original.call(material, builder);
  } finally {
    restoreInstanceInputs(material, geometry, positionNode, morphAttributes, displacementMap);
  }
}

function hideInstanceInputs(material: DisplacedMaterial, geometry: BufferGeometry, isMorphed: boolean, displacementMap: Texture | null): void {
  material.positionNode = null;

  if (isMorphed) {
    geometry.morphAttributes = noMorphAttributes;
  }

  if (displacementMap !== null) {
    material.displacementMap = null;
  }
}

function restoreInstanceInputs(material: DisplacedMaterial, geometry: BufferGeometry, positionNode: NodeMaterial['positionNode'],
  morphAttributes: BufferGeometry['morphAttributes'] | null, displacementMap: Texture | null): void {
  material.positionNode = positionNode;

  if (morphAttributes !== null) {
    geometry.morphAttributes = morphAttributes;
  }

  if (displacementMap !== null) {
    material.displacementMap = displacementMap;
  }
}

function applyInstancePosition(builder: NodeBuilder, mesh: InstancedMesh2, isMorphed: boolean, isSkinned: boolean, isDisplaced: boolean): void {
  if (isMorphed && mesh._instanceOwner._morphBake !== null) {
    instancedVertexFrames(builder, mesh);
  } else if (isMorphed) {
    instancedMorph(builder, mesh);
  }

  const playsSkeletalBake = mesh._animationBuffer !== null && mesh._instanceOwner._skeletalBake !== null;

  if (isSkinned && playsSkeletalBake) {
    instancedBakedSkinning(builder, mesh);
  } else if (isSkinned) {
    instancedSkinning(builder, mesh);
  }

  if (isDisplaced) {
    applyDisplacement();
  }

  instancedTransform(builder, mesh);
}
