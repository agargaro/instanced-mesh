import { Color, CylinderGeometry, MeshLambertMaterial } from 'three';
import type { Material } from 'three';
import { abs, float, positionGeometry, smoothstep } from 'three/tsl';
import { MeshLambertNodeMaterial } from 'three/webgpu';
import { InstancedMesh2, instancedUniform } from '@three.ez/instanced-mesh';
import { runExample } from '../shared/app.js';
import { formatInteger } from '../shared/format.js';
import { hint } from '../shared/hints.js';
import { PALETTE, STUDIO } from '../shared/look.js';
import { createRandom } from '../shared/random.js';
import { createStage } from '../shared/stage.js';

const side = 48;
const colors = PALETTE.map((hex) => new Color(hex));
const patterns = { Ripple: 'ripple', Equalizer: 'equalizer' };

// #region InstancedMesh2
// GLSL for WebGLRenderer: InstancedMesh2 declares `level` and `tint` as locals
// in `main`, with the values of the drawn instance.
const varying = '#include <common>\nvarying float vHeight;';
const vertexHeight = `#include <begin_vertex>
vHeight = position.y;`;
const fragmentFill = `#include <emissivemap_fragment>
float fill = 1.0 - smoothstep(level - 0.02, level, vHeight);
float edge = 1.0 - smoothstep(0.0, 0.03, abs(vHeight - level));
totalEmissiveRadiance += tint * (fill * 0.7 + edge * 3.0);`;

function createGLSLMaterial(): Material {
  const material = new MeshLambertMaterial({ color: 0x3a4a58 });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', varying)
      .replace('#include <begin_vertex>', vertexHeight);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', varying)
      .replace('#include <emissivemap_fragment>', fragmentFill);
  };
  return material;
}

// TSL for WebGPURenderer: `instancedUniform` reads the drawn instance's value.
function createNodeMaterial(): Material {
  const level = instancedUniform('level', 'float');
  const tint = instancedUniform('tint', 'vec3');
  const height = positionGeometry.y;
  const fill = float(1).sub(smoothstep(level.sub(0.02), level, height));
  const edge = float(1).sub(smoothstep(0, 0.03, abs(height.sub(level))));
  const material = new MeshLambertNodeMaterial({ color: 0x3a4a58 });
  material.emissiveNode = tint.mul(fill.mul(0.7).add(edge.mul(3)));
  return material;
}
// #endregion

runExample((context) => {
  const { gui, addMetric } = context;
  const { scene, camera, controls } = createStage(context, { atmosphere: STUDIO, fogNear: 50, fogFar: 140, camera: [24, 13, 28], target: [0, 3, 0] });
  controls.autoRotate = true;
  controls.autoRotateSpeed = 0.4;

  const settings = { pattern: 'ripple', speed: 1 };
  const random = createRandom(12);
  const phases = new Float32Array(side * side);

  // #region InstancedMesh2
  // Your own shader: GLSL on WebGLRenderer, TSL on WebGPURenderer.
  const isWebGL = context.backend === 'webgl';
  const material = isWebGL ? createGLSLMaterial() : createNodeMaterial();
  const geometry = new CylinderGeometry(0.34, 0.34, 1, 6).translate(0, 0.5, 0);
  const pillars = new InstancedMesh2(geometry, material);

  // Any names: the shader reads them by name.
  const { level, tint } = pillars.initUniformsPerInstance({ fragment: { level: 'float', tint: 'vec3' } });

  pillars.addInstances(side * side, (pillar) => {
    const x = (pillar.id % side) - (side - 1) / 2;
    const z = Math.floor(pillar.id / side) - (side - 1) / 2;
    pillar.position.set(x * 0.9 + (z % 2) * 0.45, 0, z * 0.78);
    pillar.scale.set(1, 1 + random() * random() * 5, 1);
    pillar.setUniform(tint, colors[Math.floor(random() * colors.length)]);
    phases[pillar.id] = random() * Math.PI * 2;
  });
  pillars.computeBoundingSphere();
  scene.add(pillars);

  // How full each pillar is: new values every frame, no recompile.
  function animate(time: number): void {
    for (let id = 0; id < pillars.instancesCount; id++) {
      const x = (id % side) - (side - 1) / 2;
      const z = Math.floor(id / side) - (side - 1) / 2;
      const wave = settings.pattern === 'ripple'
        ? Math.sin(time * 2 - Math.hypot(x, z) * 0.3)
        : Math.sin(time * 5 + phases[id]) * Math.sin(time * 1.3 + x * 0.2);
      pillars.setUniformAt(id, level, 0.6 + 0.4 * wave);
    }
  }
  // #endregion

  hint(gui.add(settings, 'pattern', patterns).name('Pattern'), 'How the fill level of the pillars moves.');
  hint(gui.add(settings, 'speed', 0, 2, 0.05).name('Speed'), '0: the levels stay and nothing is uploaded.');
  hint(gui.add(controls, 'autoRotate').name('Auto-rotate'), 'Turns the camera slowly.');

  addMetric('Pillars')(formatInteger(pillars.instancesCount));
  addMetric('Shader')(context.backend === 'webgl' ? 'GLSL, onBeforeCompile' : 'TSL, instancedUniform');
  let time = 0;

  return {
    scene,
    camera,
    controls,
    update: (delta) => {
      if (settings.speed === 0) return;
      time += delta * settings.speed;
      animate(time);
    }
  };
});
