import { Color, InstancedMesh, Matrix4, Quaternion, Vector3 } from 'three';
import { createInstancedMesh2From } from '@three.ez/instanced-mesh';
import { runExample } from '../shared/app.js';
import { formatCount, formatShare } from '../shared/format.js';
import { hint } from '../shared/hints.js';
import { loadImpStatue } from '../shared/imp.js';
import { DAYLIGHT } from '../shared/look.js';
import { createRandom } from '../shared/random.js';
import { createStage } from '../shared/stage.js';

const impCount = 2_000;
const plazaRadius = 45;
const tints = [0xffffff, 0xf2d8c4, 0xd9e4f0, 0xe8f0d0].map((hex) => new Color(hex));

runExample(async (context) => {
  const { renderer, gui, addMetric } = context;
  const { scene, camera, controls } = createStage(context, {
    atmosphere: DAYLIGHT, fogNear: 40, fogFar: 160, camera: [0, 3.5, 16], target: [0, 1.2, 0], shadowDistance: 30, ground: 0xc9c4ba
  });
  controls.autoRotate = true;
  controls.autoRotateSpeed = 0.5;
  controls.maxPolarAngle = 1.5;

  const model = await loadImpStatue(renderer);

  /** The InstancedMesh an application already has: imps around a plaza, with colors. */
  function createCrowd(): InstancedMesh {
    const random = createRandom(2);
    const crowd = new InstancedMesh(model.geometry, model.material, impCount);
    const matrix = new Matrix4();
    const position = new Vector3();
    const rotation = new Quaternion();
    const scale = new Vector3();
    const up = new Vector3(0, 1, 0);
    for (let i = 0; i < impCount; i++) {
      const distance = 4 + (plazaRadius - 4) * Math.sqrt(random());
      const angle = random() * Math.PI * 2;
      position.set(Math.cos(angle) * distance, 0, Math.sin(angle) * distance);
      // Facing the center of the plaza.
      rotation.setFromAxisAngle(up, Math.atan2(-position.x, -position.z) + (random() - 0.5) * 0.6);
      scale.setScalar(0.9 + random() * 0.25);
      crowd.setMatrixAt(i, matrix.compose(position, rotation, scale));
      crowd.setColorAt(i, tints[Math.floor(random() * tints.length)]);
    }
    crowd.castShadow = true;
    crowd.receiveShadow = true;
    return crowd;
  }

  const crowd = createCrowd();
  scene.add(crowd);

  // #region InstancedMesh2
  // Same geometry and material, matrices and colors copied: IDs 0 … count - 1.
  const imps = createInstancedMesh2From(crowd);
  // Culling visits only the branches of the BVH in view.
  imps.computeBVH();

  function useInstancedMesh2(value: boolean): void {
    scene.remove(value ? crowd : imps);
    scene.add(value ? imps : crowd);
  }
  // #endregion

  const settings = { converted: true };
  useInstancedMesh2(settings.converted);

  hint(gui.add(settings, 'converted').name('InstancedMesh2'), 'On: the converted mesh, which draws only the imps in view and in the shadow area. Off: the original InstancedMesh, which draws every imp in every pass.').onChange(useInstancedMesh2);
  hint(gui.add(controls, 'autoRotate').name('Auto-rotate'), 'Turns the camera slowly.');

  const showDrawn = addMetric('Imps drawn');
  const showTriangles = addMetric('Triangles');
  const showDrawCalls = addMetric('Draw calls');

  return {
    scene,
    camera,
    controls,
    render: () => context.renderCounted(scene, camera),
    refresh: () => {
      showDrawn(formatShare(settings.converted ? imps.count : impCount, impCount));
      showTriangles(`${formatCount(context.counts.triangles)} (view and shadows)`);
      showDrawCalls(`${context.counts.drawCalls} (view and shadows)`);
    }
  };
});
