import { AdditiveBlending, Color, IcosahedronGeometry, Mesh, MeshBasicMaterial, MeshLambertMaterial, PointLight, Raycaster, SphereGeometry, Vector3 } from 'three';
import type { Intersection, Vector2 } from 'three';
import { InstancedMesh2 } from '@three.ez/instanced-mesh';
import { runExample } from '../shared/app.js';
import { formatCount, formatInteger } from '../shared/format.js';
import { hint } from '../shared/hints.js';
import { AFTERNOON } from '../shared/look.js';
import { createBroadleafGeometry, createPineGeometry, createTerrain } from '../shared/nature.js';
import { Pointer } from '../shared/pointer.js';
import { createRandom } from '../shared/random.js';
import { createStage } from '../shared/stage.js';
import { TreeGrid, createStumpGeometry, geometryTop, plantForest, trailPoint, trailStretch } from './forest.js';

const viewDistance = 240;
const fellFade = 0.6;
const growFade = 1.6;

const greens = [0x6aa84f, 0x7fb85a, 0x5e9c48, 0x94c25e, 0xa6c45a].map((hex) => new Color(hex));
const autumn = [0xe3a33c, 0xd9772f, 0xc95a2f, 0xe8c24f].map((hex) => new Color(hex));

type Tint = (color: Color) => void;

runExample((context) => {
  const { renderer, gui, addMetric } = context;
  const { scene, camera, controls } = createStage(context, {
    atmosphere: AFTERNOON, fogNear: viewDistance * 0.4, fogFar: viewDistance, fov: 50, near: 0.3, camera: [0, 0, 0], shadowDistance: 100, sky: true
  });
  scene.add(createTerrain(viewDistance * 3));

  const pineGeometry = createPineGeometry();
  const broadleafGeometry = createBroadleafGeometry();
  const planting = plantForest();
  const pineCount = planting.pines.length / 6;
  const count = pineCount + planting.broadleaves.length / 6;
  const random = createRandom(9);

  /** 6 numbers per tree: position, rotation around y, horizontal and vertical scale. Trees are indexed pines first. */
  const dataOf = (tree: number): number[] => (tree < pineCount ? planting.pines : planting.broadleaves);
  const offsetOf = (tree: number): number => (tree < pineCount ? tree : tree - pineCount) * 6;

  const stumpMaterial = new MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const settings = { fadeOccluders: true, occluderOpacity: 0.25, fade: 0.3, fadeStyle: 'Dither', regrow: 10, walk: true };

  // #region InstancedMesh2
  // Per-instance opacity on an opaque material: alpha hash keeps that share of
  // the pixels, so faded trees stay in the opaque pass, with no blending.
  const material = new MeshLambertMaterial({
    vertexColors: true, flatShading: true, alphaHash: true
  });
  const pines = new InstancedMesh2(pineGeometry, material);
  const broadleaves = new InstancedMesh2(broadleafGeometry, material);
  const meshes = [pines, broadleaves];
  for (const mesh of meshes) {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    // By depth: front to back while opaque, back to front with blending.
    mesh.sortObjects = true;
  }
  scene.add(pines, broadleaves);
  // #endregion

  function fill(mesh: InstancedMesh2, data: number[], tint: Tint): void {
    const color = new Color();
    mesh.addInstances(data.length / 6, (tree) => {
      const offset = tree.id * 6;
      tree.position.set(data[offset], data[offset + 1], data[offset + 2]);
      tree.rotateY(data[offset + 3]);
      tree.scale.set(data[offset + 4], data[offset + 5], data[offset + 4]);
      tint(color);
      tree.color = color;
    });
    mesh.computeBoundingSphere();
    mesh.computeBVH();
  }

  // #region InstancedMesh2
  // The mesh and ID of a tree; IDs start from 0 in each mesh.
  const meshOf = (tree: number) => (tree < pineCount ? pines : broadleaves);
  const idOf = (tree: number) => (tree < pineCount ? tree : tree - pineCount);

  // One stump per tree, hidden until its tree is felled.
  const stumps = new InstancedMesh2(createStumpGeometry(), stumpMaterial);
  stumps.castShadow = true;
  stumps.receiveShadow = true;
  stumps.addInstances(count, (stump) => {
    const data = dataOf(stump.id);
    const offset = offsetOf(stump.id);
    stump.position.set(data[offset], data[offset + 1], data[offset + 2]);
    stump.rotateY(data[offset + 3]);
    stump.scale.setScalar(data[offset + 4]);
    stump.visible = false;
  });
  scene.add(stumps);

  const opacities = new Float32Array(count).fill(1);

  /** Moves the opacity of a tree toward `target`; true once there. */
  function fade(tree: number, target: number, step: number): boolean {
    const current = opacities[tree];
    const value = current < target
      ? Math.min(current + step, target)
      : Math.max(current - step, target);
    if (value !== current) meshOf(tree).setOpacityAt(idOf(tree), value);
    opacities[tree] = value;
    return value === target;
  }

  /** A hidden tree keeps its data but is not drawn, shadowed or picked. */
  function setStanding(tree: number, standing: boolean): void {
    if (meshOf(tree).getVisibilityAt(idOf(tree)) === standing) return;
    meshOf(tree).setVisibilityAt(idOf(tree), standing);
  }

  // Raycasts skip hidden instances: a felled tree cannot be picked.
  const raycaster = new Raycaster();
  const hits: Intersection[] = [];

  function pickTree(pointer: Vector2): number {
    raycaster.setFromCamera(pointer, camera);
    hits.length = 0;
    raycaster.intersectObjects(meshes, false, hits);
    if (hits.length === 0) return -1;
    const id = hits[0].instanceId ?? 0;
    return hits[0].object === pines ? id : pineCount + id;
  }

  /** Dither: alpha hash. Blend: smooth, but transparent: back to front. */
  function setFadeStyle(style: string): void {
    material.alphaHash = style === 'Dither';
    material.transparent = style === 'Blend';
    material.needsUpdate = true;
  }
  // #endregion

  fill(pines, planting.pines, (color) => color.setScalar(0.86 + random() * 0.24));
  fill(broadleaves, planting.broadleaves, (color) => {
    const palette = random() < 0.22 ? autumn : greens;
    color.copy(palette[Math.floor(random() * palette.length)]);
  });
  stumps.computeBoundingSphere();
  stumps.computeBVH();

  // Each tree is bounded by a vertical cylinder, to find those between the camera and the wisp.
  const grid = new TreeGrid(count);
  const pineTop = geometryTop(pineGeometry);
  const broadleafTop = geometryTop(broadleafGeometry);
  for (let tree = 0; tree < count; tree++) {
    const data = dataOf(tree);
    const offset = offsetOf(tree);
    const top = tree < pineCount ? pineTop : broadleafTop;
    const y = data[offset + 1];
    grid.set(tree, data[offset], data[offset + 2], y - 0.3, y + top * data[offset + 5], 2.3 * data[offset + 4] + 0.5);
  }
  grid.build();

  // Trees whose opacity changes, in `queue`; the others are left alone.
  /** Seconds before a felled tree grows back, counted once it has faded out; 0 for standing trees. */
  const felled = new Float32Array(count);
  const growing = new Uint8Array(count);
  /** Frame in which the tree was last found between the camera and the wisp. */
  const blocking = new Int32Array(count).fill(-1);
  const queued = new Uint8Array(count);
  const queue = new Int32Array(count);
  let queueLength = 0;
  let frame = 0;

  function enqueue(tree: number): void {
    if (queued[tree] === 1) return;
    queued[tree] = 1;
    queue[queueLength++] = tree;
  }

  function markBlocking(tree: number): void {
    if (felled[tree] > 0) return;
    blocking[tree] = frame;
    enqueue(tree);
  }

  /** Felled trees fade out, wait hidden, then grow back; trees in the way fade to the occluder opacity, then back. */
  function animate(delta: number): void {
    let kept = 0;
    for (let i = 0; i < queueLength; i++) {
      const tree = queue[i];
      if (felled[tree] > 0) {
        if (fade(tree, 0, delta / fellFade)) {
          setStanding(tree, false);
          felled[tree] = Math.max(felled[tree] - delta, 0);
          if (felled[tree] === 0) {
            growing[tree] = 1;
            setStanding(tree, true);
          }
        }
      } else {
        const isBlocking = blocking[tree] === frame;
        const seconds = growing[tree] === 1 ? growFade : settings.fade;
        if (fade(tree, isBlocking ? settings.occluderOpacity : 1, delta / seconds) && !isBlocking) {
          // Grown back: the trunk covers the stump again.
          if (growing[tree] === 1) stumps.setVisibilityAt(tree, false);
          growing[tree] = 0;
          queued[tree] = 0;
          continue;
        }
      }
      queue[kept++] = tree;
    }
    queueLength = kept;
  }

  function fell(tree: number): void {
    stumps.setVisibilityAt(tree, true);
    felled[tree] = settings.regrow;
    growing[tree] = 0;
    enqueue(tree);
  }

  function regrowAll(): void {
    for (let tree = 0; tree < count; tree++) {
      if (felled[tree] > 0) felled[tree] = Math.min(felled[tree], 0.001);
    }
  }

  // The wisp: a bright core, an additive halo and a warm light on the trees around it.
  const wisp = new Mesh(new IcosahedronGeometry(0.32, 2), new MeshBasicMaterial({ color: new Color(4, 2.6, 1.2), fog: false }));
  const halo = new Mesh(new SphereGeometry(0.8, 20, 12), new MeshBasicMaterial({
    color: 0xffa64d, transparent: true, opacity: 0.12, blending: AdditiveBlending, depthWrite: false, fog: false
  }));
  wisp.add(halo, new PointLight(0xffb060, 14, 22, 2));
  scene.add(wisp);

  // Third-person camera outside the loop, above and behind the wisp, so the forest is always between them. It orbits the
  // wisp and turns with the trail.
  let theta = 0.3;
  const wispTarget = new Vector3();
  const up = new Vector3(0, 1, 0);
  trailPoint(theta, wisp.position);
  controls.enablePan = false;
  controls.minDistance = 6;
  controls.maxDistance = 45;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.target.copy(wisp.position);
  camera.position.set(Math.cos(theta - 0.25) * 24, 9, Math.sin(theta - 0.25) * 24).add(wisp.position);
  controls.update();

  function walk(delta: number): void {
    const step = settings.walk ? (delta * 4.5) / trailStretch(theta) : 0;
    theta += step;
    trailPoint(theta, wispTarget);
    wispTarget.y += Math.sin(performance.now() * 0.002) * 0.25;
    camera.position.sub(wisp.position).applyAxisAngle(up, -step).add(wispTarget);
    controls.target.copy(wispTarget);
    wisp.position.copy(wispTarget);
  }

  // Click or tap a tree to fell it; dragging orbits.
  const canvas = renderer.domElement;
  const pointer = new Pointer(canvas);
  pointer.onTap((position) => {
    const tree = pickTree(position);
    if (tree !== -1) fell(tree);
  });
  let hoverDirty = false;
  canvas.addEventListener('pointermove', (event) => {
    hoverDirty = event.buttons === 0;
  });

  hint(gui.add(settings, 'fadeOccluders').name('Fade occluders'), 'Trees between the camera and the wisp fade out. Off: they hide it.');
  hint(gui.add(settings, 'occluderOpacity', 0, 1, 0.01).name('Occluder opacity'), 'Opacity of the trees in the way.');
  hint(gui.add(settings, 'fade', 0.05, 1, 0.05).name('Fade time'), 'Seconds of each occluder fade.');
  hint(gui.add(settings, 'fadeStyle', ['Dither', 'Blend']).name('Fade style'), 'Dither: alpha hash, as cheap as opaque trees. Blend: smooth, but every tree is blended back to front: slower.').onChange(setFadeStyle);
  hint(gui.add(settings, 'regrow', 2, 30, 1).name('Regrow time'), 'Seconds before a felled tree grows back.');
  hint(gui.add({ regrowAll }, 'regrowAll').name('Regrow all'), 'Every felled tree grows back now.');
  hint(gui.add(settings, 'walk').name('Walk'), 'The wisp follows the trail. Off: it waits.');

  const showVisible = addMetric('Trees visible');
  const showFading = addMetric('Fading');
  const showTriangles = addMetric('Triangles');
  const showDrawCalls = addMetric('Draw calls');

  return {
    scene,
    camera,
    controls,
    // On portrait screens a wider vertical field of view keeps about the same width of forest.
    resize: (width, height) => {
      const aspect = width / height;
      camera.fov = aspect < 1 ? Math.min(50 / Math.sqrt(aspect), 75) : 50;
      camera.updateProjectionMatrix();
    },
    update: (delta) => {
      frame++;
      walk(delta);
      if (settings.fadeOccluders) grid.forEachBlocking(camera.position, wisp.position, markBlocking);
      animate(delta);
      if (hoverDirty) {
        hoverDirty = false;
        canvas.style.cursor = pickTree(pointer.position) === -1 ? '' : 'pointer';
      }
    },
    render: () => context.renderCounted(scene, camera),
    refresh: () => {
      let visible = 0;
      let fading = 0;
      for (let tree = 0; tree < count; tree++) {
        if (!meshOf(tree).getVisibilityAt(idOf(tree))) continue;
        visible++;
        if (opacities[tree] < 1) fading++;
      }
      showVisible(`${formatInteger(visible)} of ${formatInteger(count)}`);
      showFading(formatInteger(fading));
      showTriangles(`${formatCount(context.counts.triangles)} (view and shadows)`);
      showDrawCalls(`${context.counts.drawCalls} (view and shadows)`);
    }
  };
});
