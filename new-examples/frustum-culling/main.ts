import { Color, InstancedMesh, Matrix4, MeshLambertMaterial, PCFShadowMap, PerspectiveCamera, Scene } from 'three';
import { InstancedMesh2 } from '@three.ez/instanced-mesh';
import { runExample } from '../shared/app.js';
import { formatCount, formatShare } from '../shared/format.js';
import { hint } from '../shared/hints.js';
import { SUNSET, Sky, addAtmosphere } from '../shared/look.js';
import { LookAroundControls } from '../shared/look-around.js';
import { MAP_LAYER, Minimap } from '../shared/minimap.js';
import { createBroadleafGeometry, createPineGeometry, createTerrain, scatterForest, terrainHeight } from '../shared/nature.js';
import type { Species } from '../shared/nature.js';
import { createRandom } from '../shared/random.js';

/** The camera sees up to 420 units: beyond, trees are culled by the far plane and hidden by the fog. */
const viewDistance = 420;
const shadowDistance = 160;
const treeCounts = { '25,000': 25_000, '50,000': 50_000, '100,000': 100_000, '250,000': 250_000, '500,000': 500_000 };

const greens = [0x6aa84f, 0x7fb85a, 0x5e9c48, 0x94c25e, 0xa6c45a].map((hex) => new Color(hex));
const autumn = [0xe3a33c, 0xd9772f, 0xc95a2f, 0xe8c24f].map((hex) => new Color(hex));

runExample((context) => {
  const { renderer, gui, addMetric } = context;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;

  const scene = new Scene();
  const camera = new PerspectiveCamera(50, 1, 0.5, viewDistance);
  camera.position.set(0, terrainHeight(0, 0) + 14, 0);
  addAtmosphere(scene, SUNSET, viewDistance * 0.7, viewDistance, shadowDistance);
  scene.add(new Sky(SUNSET, camera), createTerrain(viewDistance * 2.5));
  const material = new MeshLambertMaterial({ vertexColors: true, flatShading: true });

  const settings = { instancedMesh: false, trees: 50_000, culling: true, bvh: true, freeze: false, minimap: true };

  // #region InstancedMesh2
  // One mesh per species. Per-instance culling is on by default: each render
  // draws only the trees in the view, or in a shadow cascade.
  const pines = new InstancedMesh2(createPineGeometry(), material);
  const broadleaves = new InstancedMesh2(createBroadleafGeometry(), material);
  const meshes = [pines, broadleaves];
  for (const mesh of meshes) {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.layers.enable(MAP_LAYER); // drawn by the minimap too
  }
  scene.add(pines, broadleaves);

  type Tint = (color: Color) => void;

  /** 6 floats per tree: position, rotation, horizontal and vertical scale. */
  function plant(mesh: InstancedMesh2, species: Species, tint: Tint): void {
    const data = species.data;
    const color = new Color();
    mesh.clearInstances();
    // After clearInstances, new IDs start from 0.
    mesh.addInstances(species.count, (tree, id) => {
      const offset = id * 6;
      tree.position.set(data[offset], data[offset + 1], data[offset + 2]);
      tree.rotateY(data[offset + 3]);
      tree.scale.set(data[offset + 4], data[offset + 5], data[offset + 4]);
      tint(color);
      tree.color = color;
    });
    // Bounds of the whole mesh, for the test of the mesh (`frustumCulled`).
    mesh.computeBoundingSphere();
  }

  /** With a BVH, culling visits only the branches that touch the frustum. */
  function setBVH(value: boolean): void {
    for (const mesh of meshes) {
      if (value) mesh.computeBVH();
      else mesh.disposeBVH();
    }
  }

  /** Off: every tree is drawn, still through the InstancedMesh2 indirection. */
  function setCulling(value: boolean): void {
    for (const mesh of meshes) mesh.perObjectFrustumCulled = value;
  }

  /** Without automatic culling, the meshes draw their last selection again. */
  function setFrozen(value: boolean): void {
    for (const mesh of meshes) mesh.autoFrustumCulling = !value;
  }
  // #endregion

  const minimap = new Minimap(context, scene, camera, (frozen) => {
    setFrozen(frozen || settings.freeze);
  }, viewDistance * 1.25, { all: 0x3a4f5c, drawn: 0x9be15d });

  /** three.js `InstancedMesh` copies of the forest, built on first use for the comparison. */
  let references: InstancedMesh[] | null = null;

  /** An `InstancedMesh` with the matrices and colors of `source`: it draws every tree in every pass. */
  function createReference(source: InstancedMesh2): InstancedMesh {
    const reference = new InstancedMesh(source.geometry, material, source.instancesCount);
    const matrix = new Matrix4();
    const color = new Color();
    for (let id = 0, index = 0; id < source.capacity; id++) {
      if (!source.getActiveAt(id)) continue;
      reference.setMatrixAt(index, source.getMatrixAt(id, matrix));
      reference.setColorAt(index++, source.getColorAt(id, color));
    }
    reference.castShadow = true;
    reference.receiveShadow = true;
    reference.layers.enable(MAP_LAYER);
    reference.computeBoundingSphere();
    return reference;
  }

  function disposeReferences(): void {
    if (references === null) return;
    for (const reference of references) {
      scene.remove(reference);
      reference.dispose();
    }
    references = null;
  }

  function useInstancedMesh(value: boolean): void {
    if (value && references === null) {
      references = [createReference(pines), createReference(broadleaves)];
      scene.add(...references);
    }
    for (const mesh of meshes) mesh.visible = !value;
    if (references !== null) for (const reference of references) reference.visible = value;
  }

  function plantForest(count: number): void {
    const random = createRandom(7);
    const forest = scatterForest(count);
    plant(pines, forest.pines, (color) => color.setScalar(0.86 + random() * 0.24));
    plant(broadleaves, forest.broadleaves, (color) => {
      const palette = random() < 0.22 ? autumn : greens;
      color.copy(palette[Math.floor(random() * palette.length)]);
    });
    setBVH(settings.bvh);
    disposeReferences();
    if (settings.instancedMesh) useInstancedMesh(true);
    minimap.invalidate();
  }

  const controls = new LookAroundControls(camera, renderer.domElement);
  controls.pitch = -0.12;
  plantForest(settings.trees);

  const instancedMesh = hint(gui.add(settings, 'instancedMesh').name('Use InstancedMesh'), 'three.js InstancedMesh: every tree in every pass, no culling.');
  const culling = hint(gui.add(settings, 'culling').name('Per-instance culling'), 'Draws only the trees in view. Off: all of them, with the InstancedMesh2 indirection.').onChange(setCulling);
  const bvh = hint(gui.add(settings, 'bvh').name('BVH'), 'Skips groups of trees out of view: much cheaper culling.').onChange(setBVH);
  const freeze = hint(gui.add(settings, 'freeze').name('Freeze selection'), 'Keeps the current selection: turn to see what was culled.').onChange(setFrozen);
  instancedMesh.onChange((value: boolean) => {
    useInstancedMesh(value);
    // The other options are InstancedMesh2 features.
    for (const controller of [culling, bvh, freeze]) controller.enable(!value);
  });
  hint(gui.add(settings, 'trees', treeCounts).name('Trees'), 'Total trees. Those drawn barely change.').onChange((count: number) => {
    // A frozen selection lists the IDs of the previous forest: select again.
    settings.freeze = false;
    setFrozen(false);
    freeze.updateDisplay();
    plantForest(count);
  });
  hint(gui.add(settings, 'minimap').name('Minimap'), 'Top view: drawn trees in green, culled in dark.').onChange((value: boolean) => {
    minimap.visible = value;
  });
  const autoRotate = hint(gui.add(controls, 'autoRotate').name('Auto-rotate'), 'Turns the camera slowly.');
  controls.onInteract = () => autoRotate.updateDisplay();

  const showDrawn = addMetric('Trees drawn');
  const showTriangles = addMetric('Triangles');
  const showDrawCalls = addMetric('Draw calls');

  return {
    scene,
    camera,
    controls,
    render: () => {
      minimap.prepare();
      context.renderCounted(scene, camera);
      minimap.render();
    },
    refresh: () => {
      // After a render, `count` is the number of instances the camera selected.
      const total = pines.instancesCount + broadleaves.instancesCount;
      showDrawn(formatShare(settings.instancedMesh ? total : pines.count + broadleaves.count, total));
      showTriangles(`${formatCount(context.counts.triangles)} (view and shadows)`);
      showDrawCalls(`${context.counts.drawCalls} (view and shadows)`);
    },
    resize: (width, height) => {
      minimap.layout(width, height);
    }
  };
});
