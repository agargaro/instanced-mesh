import { ConeGeometry, CylinderGeometry, MeshLambertMaterial } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { InstancedMesh2 } from '@three.ez/instanced-mesh';
import { runExample } from '../shared/app.js';
import { formatCount, formatInteger } from '../shared/format.js';
import { hint } from '../shared/hints.js';
import { AFTERNOON } from '../shared/look.js';
import { createRandom } from '../shared/random.js';
import { createStage } from '../shared/stage.js';

const seasons = { Summer: 0x4f8f3a, Autumn: 0xd9772f, Winter: 0xe8eef2 };
const treeCounts = { '2,500': 2_500, '10,000': 10_000, '25,000': 25_000 };
const forestRadius = 110;

runExample((context) => {
  const { gui, addMetric } = context;
  const { scene, camera, controls } = createStage(context, {
    atmosphere: AFTERNOON, fogNear: 80, fogFar: 220, camera: [0, 12, 36], shadowDistance: 60, ground: 0x6f8d3c, sky: true
  });
  controls.maxPolarAngle = 1.45;

  const settings = { season: seasons.Summer, crowns: true, trees: 10_000 };

  // #region InstancedMesh2
  // One geometry with two groups, trunk and crown: group i uses material i.
  const trunk = new CylinderGeometry(0.15, 0.22, 1.2, 6).translate(0, 0.6, 0);
  const crown = new ConeGeometry(0.9, 2.4, 7).translate(0, 2.3, 0);
  const geometry = mergeGeometries([trunk, crown], true);
  const bark = new MeshLambertMaterial({ color: 0x6b4a2b });
  const leaves = new MeshLambertMaterial({ color: 0x4f8f3a, flatShading: true });

  const trees = new InstancedMesh2(geometry, [bark, leaves]);
  trees.castShadow = true;
  trees.receiveShadow = true;
  scene.add(trees);

  function plant(count: number): void {
    const random = createRandom(9);
    trees.clearInstances();
    trees.addInstances(count, (tree) => {
      const distance = forestRadius * Math.sqrt(random());
      const angle = random() * Math.PI * 2;
      const x = Math.cos(angle) * distance;
      tree.position.set(x, 0, Math.sin(angle) * distance);
      tree.rotateY(random() * Math.PI * 2);
      tree.scale.setScalar(0.7 + random() * 0.7);
    });
    trees.computeBoundingSphere();
  }
  // #endregion

  plant(settings.trees);

  hint(gui.add(settings, 'season', seasons).name('Season'), 'Changes the color of the crown material: every crown changes, the trunks keep their own material.').onChange((hex: number) => {
    leaves.color.setHex(hex);
  });
  hint(gui.add(settings, 'crowns').name('Crowns'), 'Hides the crown material: its group is not drawn, the trunks still are.').onChange((visible: boolean) => {
    leaves.visible = visible;
  });
  hint(gui.add(settings, 'trees', treeCounts).name('Trees'), 'More trees, same draw calls: one per group in each pass.').onChange(plant);

  const showTrees = addMetric('Trees');
  const showDrawCalls = addMetric('Draw calls');
  const showTriangles = addMetric('Triangles');

  return {
    scene,
    camera,
    controls,
    render: () => context.renderCounted(scene, camera),
    refresh: () => {
      const { triangles, drawCalls } = context.counts;
      showTrees(formatInteger(trees.instancesCount));
      showDrawCalls(`${drawCalls} (view and shadows)`);
      showTriangles(`${formatCount(triangles)} (view and shadows)`);
    }
  };
});
