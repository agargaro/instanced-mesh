import { Color, MeshLambertMaterial, PCFShadowMap, PerspectiveCamera, Scene } from 'three';
import { InstancedMesh2 } from '@three.ez/instanced-mesh-legacy';
import { runExample } from '../shared/app.js';
import { formatCount } from '../shared/format.js';
import { hint } from '../shared/hints.js';
import { SUNSET, Sky, addAtmosphere } from '../shared/look.js';
import { LookAroundControls } from '../shared/look-around.js';
import { MAP_LAYER, Minimap } from '../shared/minimap.js';
import { createBroadleafGeometry, createPineGeometry, createTerrain, scatterForest, terrainHeight } from '../shared/nature.js';
import type { Species } from '../shared/nature.js';
import { createRandom } from '../shared/random.js';

/**
 * The frustum culling example with the legacy library (0.3.x, WebGLRenderer only), for performance comparisons: same scene,
 * same settings. The differences are the names of the legacy API (`autoUpdate` for `autoFrustumCulling`) and the capacity,
 * set at construction because legacy growth is costly.
 */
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
  const pineGeometry = createPineGeometry();
  const broadleafGeometry = createBroadleafGeometry();
  const settings = { trees: 50_000, culling: true, bvh: true, freeze: false, minimap: true };
  let meshes: InstancedMesh2[] = [];

  function setFrozen(value: boolean): void {
    for (const mesh of meshes) mesh.autoUpdate = !value;
  }

  const freezeForMap = (frozen: boolean): void => {
    setFrozen(frozen || settings.freeze);
  };
  const minimap = new Minimap(context, scene, camera, freezeForMap, viewDistance * 1.25, { all: 0x3a4f5c, drawn: 0x9be15d });

  function plant(geometry: typeof pineGeometry, species: Species, tint: (color: Color) => void): InstancedMesh2 {
    const data = species.data;
    const color = new Color();
    const mesh = new InstancedMesh2(geometry, material, { capacity: species.count });
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.layers.enable(MAP_LAYER);
    mesh.perObjectFrustumCulled = settings.culling;
    mesh.addInstances(species.count, (instance, index) => {
      const offset = index * 6;
      instance.position.set(data[offset], data[offset + 1], data[offset + 2]);
      instance.rotateY(data[offset + 3]);
      instance.scale.set(data[offset + 4], data[offset + 5], data[offset + 4]);
      tint(color);
      instance.color = color;
    });
    mesh.computeBoundingSphere();
    return mesh;
  }

  function setBVH(value: boolean): void {
    for (const mesh of meshes) {
      if (value) mesh.computeBVH();
      else mesh.disposeBVH();
    }
  }

  function plantForest(count: number): void {
    const random = createRandom(7);
    const forest = scatterForest(count);
    scene.remove(...meshes);
    meshes = [
      plant(pineGeometry, forest.pines, (color) => color.setScalar(0.86 + random() * 0.24)),
      plant(broadleafGeometry, forest.broadleaves, (color) => {
        const palette = random() < 0.22 ? autumn : greens;
        color.copy(palette[Math.floor(random() * palette.length)]);
      })
    ];
    scene.add(...meshes);
    setBVH(settings.bvh);
    minimap.invalidate();
  }

  const controls = new LookAroundControls(camera, renderer.domElement);
  controls.pitch = -0.12;
  plantForest(settings.trees);

  hint(gui.add(settings, 'culling').name('Per-instance culling'), 'Draws only the trees in view. Off: all of them, like InstancedMesh.').onChange((value: boolean) => {
    for (const mesh of meshes) mesh.perObjectFrustumCulled = value;
  });
  hint(gui.add(settings, 'bvh').name('BVH'), 'Skips groups of trees out of view: much cheaper culling.').onChange(setBVH);
  const freeze = hint(gui.add(settings, 'freeze').name('Freeze selection'), 'Keeps the current selection: turn to see what was culled.').onChange(setFrozen);
  hint(gui.add(settings, 'trees', treeCounts).name('Trees'), 'Total trees. Those drawn barely change.').onChange((count: number) => {
    settings.freeze = false;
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
  let metricsAge = Infinity;

  return {
    scene,
    camera,
    update: (delta) => {
      controls.update(delta);
      metricsAge += delta;
    },
    render: () => {
      minimap.prepare();
      renderer.render(scene, camera);

      if (metricsAge >= 0.25) {
        metricsAge = 0;
        const drawn = meshes[0].count + meshes[1].count;
        const total = meshes[0].instancesCount + meshes[1].instancesCount;
        showDrawn(`${drawn.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} (${((drawn / total) * 100).toFixed(1)}%)`);
        showTriangles(`${formatCount(renderer.info.render.triangles)} (view and shadows)`);
        showDrawCalls(`${renderer.info.render.calls} (view and shadows)`);
      }

      minimap.render();
    },
    resize: (width, height) => {
      minimap.layout(width, height);
    }
  };
}, { renderers: ['webgl'], prepare: null });
