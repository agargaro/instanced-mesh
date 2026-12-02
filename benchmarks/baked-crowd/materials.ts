import { MeshStandardMaterial } from 'three';
import type { CompressedArrayTexture, Material, WebGLProgramParametersWithUniforms } from 'three';
import { materialColor, texture, uv, vec4 } from 'three/tsl';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { instancedUniform } from '../../src/index.js';

/** Per-instance uniform choosing the base-color layer of a monster. */
export const SKIN_LAYER = 'skinLayer';

/**
 * The model material reading its base color from the layer `skinLayer` of `skins`, a per-instance uniform, so the three skins of a
 * monster type share one mesh. The packed occlusion, roughness and metalness map also drives the occlusion, and the exported vertex
 * colors are ignored (the merged geometry has none, and classic WebGL would read black). Classic WebGL: the stock material with
 * `onBeforeCompile`; node renderers: a node material with a `colorNode`.
 */
export function createMonsterMaterial(base: MeshStandardMaterial, skins: CompressedArrayTexture, backend: string): Material {
  return backend === 'webgl' ? createClassicMaterial(base, skins) : createNodeMaterial(base, skins);
}

function createClassicMaterial(base: MeshStandardMaterial, skins: CompressedArrayTexture): MeshStandardMaterial {
  const material = base.clone();
  material.vertexColors = false;
  material.aoMap = base.roughnessMap;
  material.normalScale.set(1, -1);
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms): void => {
    shader.uniforms['skinColors'] = { value: skins };
    shader.uniforms[SKIN_LAYER] = { value: 0 };
    shader.vertexShader = `varying vec2 vSkinUv;\n${shader.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\n\tvSkinUv = uv;')}`;
    shader.fragmentShader = `uniform highp sampler2DArray skinColors;\nuniform float ${SKIN_LAYER};\nvarying vec2 vSkinUv;\n${shader.fragmentShader
      .replace('#include <map_fragment>', `diffuseColor *= texture( skinColors, vec3( vSkinUv, ${SKIN_LAYER} ) );`)}`;
  };
  return material;
}

function createNodeMaterial(base: MeshStandardMaterial, skins: CompressedArrayTexture): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial();
  material.color.copy(base.color);
  material.roughness = base.roughness;
  material.metalness = base.metalness;
  material.roughnessMap = base.roughnessMap;
  material.metalnessMap = base.metalnessMap;
  material.aoMap = base.roughnessMap;
  material.normalMap = base.normalMap;
  material.normalScale.set(1, -1);
  material.emissive.copy(base.emissive);
  material.emissiveMap = base.emissiveMap;
  material.emissiveIntensity = base.emissiveIntensity;
  material.side = base.side;
  const skin = texture(skins, uv()).depth(instancedUniform(SKIN_LAYER, 'float'));
  material.colorNode = vec4(skin.rgb.mul(materialColor), skin.a);
  return material;
}
