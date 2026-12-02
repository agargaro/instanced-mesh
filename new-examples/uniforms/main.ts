import { Color, MeshStandardMaterial, PMREMGenerator, SphereGeometry } from 'three';
import type { WebGLRenderer } from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { PMREMGenerator as NodePMREMGenerator } from 'three/webgpu';
import type { WebGPURenderer } from 'three/webgpu';
import { InstancedMesh2 } from '@three.ez/instanced-mesh';
import { runExample } from '../shared/app.js';
import { formatInteger } from '../shared/format.js';
import { hint } from '../shared/hints.js';
import { STUDIO } from '../shared/look.js';
import { createStage } from '../shared/stage.js';

const side = 40;
const glow = new Color(0xff8a3d);

runExample((context) => {
  const { renderer, gui, addMetric } = context;
  const { scene, camera, controls } = createStage(context, { atmosphere: STUDIO, fogNear: 60, fogFar: 160, camera: [0, 26, 40] });
  // Metals reflect their surroundings: without an environment they look black. Each renderer has its own generator.
  const pmrem = context.backend === 'webgl' ? new PMREMGenerator(renderer as WebGLRenderer) : new NodePMREMGenerator(renderer as WebGPURenderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.5;

  // #region InstancedMesh2
  const material = new MeshStandardMaterial({ color: 0x4f7ea8 });
  const spheres = new InstancedMesh2(new SphereGeometry(0.42, 24, 12), material);

  // Named as MeshStandardMaterial properties: per-sphere values replace them.
  // The returned locations, typed by the schema, are the keys of every write and read.
  const { metalness, roughness, emissive } = spheres.initUniformsPerInstance({
    fragment: { metalness: 'float', roughness: 'float', emissive: 'vec3' }
  });

  // Metalness grows from left to right, roughness from front to back.
  spheres.addInstances(side * side, (sphere) => {
    const x = sphere.id % side;
    const z = Math.floor(sphere.id / side);
    sphere.position.set(x - (side - 1) / 2, 0, (side - 1) / 2 - z);
    sphere.setUniform(metalness, x / (side - 1));
    sphere.setUniform(roughness, z / (side - 1));
  });
  spheres.computeBoundingSphere();
  scene.add(spheres);

  const value = new Color();

  // A glow ring spreads from the center: new values each frame, no recompile.
  function wave(time: number): void {
    for (let id = 0; id < spheres.instancesCount; id++) {
      const x = (id % side) - (side - 1) / 2;
      const z = Math.floor(id / side) - (side - 1) / 2;
      const ring = Math.sin(time * 3 - Math.hypot(x, z) * 0.35);
      value.copy(glow).multiplyScalar(Math.max(ring, 0) ** 6 * 1.5);
      spheres.setUniformAt(id, emissive, value);
    }
  }
  // #endregion

  const settings = { wave: true };
  hint(gui.add(settings, 'wave').name('Glow wave'), 'Writes the emissive uniform of every sphere each frame. Off: the last values stay and nothing is uploaded.');

  addMetric('Spheres')(formatInteger(spheres.instancesCount));
  const showWrites = addMetric('Uniform writes');
  let time = 0;

  return {
    scene,
    camera,
    controls,
    update: (delta) => {
      time += delta;
      if (settings.wave) wave(time);
    },
    refresh: () => {
      showWrites(settings.wave ? `${formatInteger(spheres.instancesCount)} per frame` : 'none');
    }
  };
});
