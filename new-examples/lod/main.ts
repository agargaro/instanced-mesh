import { MathUtils, MeshLambertMaterial, Spherical, Vector2 } from 'three';
import type { BufferGeometry, Material } from 'three';
import { getScale, simplifyGeometryLOD, simplifyReady } from '@three.ez/simplify-geometry';
import type { SimplifyGeometryLevelParams, SimplifyGeometryLODParams } from '@three.ez/simplify-geometry';
import { InstancedMesh2 } from '@three.ez/instanced-mesh';
import { runExample } from '../shared/app.js';
import { formatCount, formatInteger } from '../shared/format.js';
import { hint } from '../shared/hints.js';
import { loadImpStatue } from '../shared/imp.js';
import { DAYLIGHT, PALETTE } from '../shared/look.js';
import { createRandom } from '../shared/random.js';
import { createStage } from '../shared/stage.js';

const impCounts = { '1,000': 1_000, '5,000': 5_000, '10,000': 10_000, '20,000': 20_000 };

/** Shared settings of the levels: vertices reordered so that each level uses a prefix of the vertex buffer. */
const simplifyParams: SimplifyGeometryLODParams = { vertices: 'reordered', prune: true, regularize: true, permissive: true };
/** Simplified levels by appearance error, relative to the size of the model. */
const levelParams: SimplifyGeometryLevelParams[] = [{ error: 0.0025 }, { error: 0.005 }, { error: 0.01 }, { error: 0.02 }, { error: 0.05 }];
/** Each level starts where its error covers this many pixels. */
const maxPixelError = 0.8;
/** The last levels use a cheaper material: Lambert with the color and emissive maps, no normal map and no PBR. */
const cheapLevels = 3;

interface Level {
  geometry: BufferGeometry;
  error: number;
}

/** Ratio between a level's appearance error and the screen size where it covers `maxPixelError` pixels of the view. */
function screenSizeScale(radius: number, scale: number, viewHeight: number): number {
  return (2 * maxPixelError * radius) / (scale * viewHeight);
}

/**
 * Level 0 and the levels whose error grows, so that their screen sizes (`factor / error`) decrease: a level that would not start
 * before the previous one is skipped. The order does not depend on the view height.
 */
function increasingErrorLevels(levels: Level[]): Level[] {
  const kept = [levels[0]];
  let last = 0;
  for (let i = 1; i < levels.length; i++) {
    if (!(levels[i].error > last)) continue;
    last = levels[i].error;
    kept.push(levels[i]);
  }
  return kept;
}

runExample(async (context) => {
  const { renderer, gui, addMetric } = context;

  const [model] = await Promise.all([loadImpStatue(renderer), simplifyReady()]);
  const all: Level[] = simplifyGeometryLOD(model.geometry, levelParams, simplifyParams);
  const levels = increasingErrorLevels(all);
  const base = all[0].geometry;
  base.computeBoundingBox();
  base.computeBoundingSphere();
  const height = base.boundingBox?.max.y ?? 1;
  const radius = base.boundingSphere?.radius ?? 1;
  const scale = getScale(base.getAttribute('position').array as Float32Array);
  const spacing = { x: height * 1.6, z: height * 2 };
  const size = new Vector2();
  // A hidden page can report a zero height: keep the thresholds finite until the next resize.
  const viewHeight = (): number => Math.max(renderer.getDrawingBufferSize(size).y, 1);

  const { scene, camera, controls } = createStage(context, {
    atmosphere: DAYLIGHT, fogNear: height * 60, fogFar: height * 250, shadowDistance: height * 18, ground: 0xc9c4ba,
    camera: [spacing.x / 2 - height * 1.2, height * 1.4, height * 2.4], target: [spacing.x / 2, height * 0.5, 0]
  });
  controls.minDistance = height * 0.6;
  controls.maxDistance = height * 100;
  controls.maxPolarAngle = Math.PI * 0.47;

  // Near levels draw the model's material; the last `cheapLevels` a Lambert one with the same color and glow.
  const full = model.material;
  const cheap = new MeshLambertMaterial({ map: full.map, emissiveMap: full.emissiveMap, emissive: full.emissive, emissiveIntensity: full.emissiveIntensity });
  const materials: Material[] = levels.map((_, i) => (i > 0 && i >= levels.length - cheapLevels ? cheap : full));
  const levelColors = [...PALETTE, 0xf3e27a].map((hex) => new MeshLambertMaterial({ color: hex }));

  const settings = { imps: 5_000, lod: true, colorByLevel: true, autoCamera: true };

  // #region InstancedMesh2
  // Levels chosen by screen size, the share of the view an imp covers.
  const imps = new InstancedMesh2(base, full, { useDistanceForLOD: false });
  imps.castShadow = true;
  imps.receiveShadow = true;
  scene.add(imps);

  /** Level 0 is the mesh itself; each level starts where its error is visible. */
  function buildLevels(): void {
    imps.clearLOD();
    if (!settings.lod) return;
    const factor = screenSizeScale(radius, scale, viewHeight());
    for (let i = 1; i < levels.length; i++) {
      const screenSize = factor / levels[i].error;
      // Hysteresis 0.1: a level is kept a little longer, so it does not flicker.
      imps.addLOD(levels[i].geometry, materials[i], screenSize, 0.1);
    }
    applyMaterials();
  }

  /** The mesh of each level, from the nearest: one more InstancedMesh2 each. */
  function levelMeshes(): InstancedMesh2[] {
    const list = imps.LODInfo?.render?.levels;
    if (list === undefined) return [imps];
    const meshes: InstancedMesh2[] = [];
    for (const level of list) meshes.push(level.object);
    return meshes;
  }

  function applyMaterials(): void {
    const meshes = levelMeshes();
    for (let i = 0; i < meshes.length; i++) {
      meshes[i].material = settings.colorByLevel ? levelColors[i] : materials[i];
    }
  }

  /** Ranks of imps facing +z, centered on the origin. */
  function placeArmy(count: number): void {
    const random = createRandom(3);
    const columns = Math.ceil(Math.sqrt(count * 1.2));
    const rows = Math.ceil(count / columns);
    imps.clearInstances();
    imps.addInstances(count, (imp) => {
      const x = ((imp.id % columns) - (columns - 1) / 2) * spacing.x;
      const z = (Math.floor(imp.id / columns) - (rows - 1) / 2) * spacing.z;
      imp.position.set(x, 0, z);
      imp.rotateY((random() - 0.5) * 0.3);
    });
    imps.computeBoundingSphere();
    imps.computeBVH();
  }
  // #endregion

  /**
   * Orbits the target and, over `cameraPeriod` seconds, moves from just above the heads to high above the army and back: the
   * imps cross every level on the way.
   */
  const cameraPeriod = 40;
  const orbit = new Spherical();
  let cameraTime = 0;
  function moveCamera(delta: number): void {
    cameraTime += delta;
    const away = (1 - Math.cos((cameraTime / cameraPeriod) * Math.PI * 2)) / 2;
    orbit.setFromVector3(camera.position.clone().sub(controls.target));
    orbit.theta += delta * 0.08;
    orbit.radius = MathUtils.lerp(height * 2.7, height * 60, away * away);
    orbit.phi = MathUtils.lerp(1.2, 0.85, away);
    camera.position.setFromSpherical(orbit).add(controls.target);
  }

  buildLevels();
  placeArmy(settings.imps);

  hint(gui.add(settings, 'lod').name('LOD'), 'Far imps use simpler geometries and a cheaper material. Off: every imp at full detail.').onChange(buildLevels);
  hint(gui.add(settings, 'colorByLevel').name('Color by level'), 'Each level drawn in its own color.').onChange(applyMaterials);
  hint(gui.add(settings, 'imps', impCounts).name('Imps'), 'Total imps. Most are far, so they cost little.').onChange(placeArmy);
  const autoCamera = hint(gui.add(settings, 'autoCamera').name('Auto camera'), 'Turns around and moves away and back, through every level. Drag to take over.');
  controls.addEventListener('start', () => {
    settings.autoCamera = false;
    autoCamera.updateDisplay();
  });

  const showLevels = addMetric('Imps per level');
  const showTriangles = addMetric('Triangles');
  const showDrawCalls = addMetric('Draw calls');

  return {
    scene,
    camera,
    controls,
    update: (delta) => {
      if (settings.autoCamera) moveCamera(delta);
    },
    render: () => context.renderCounted(scene, camera),
    refresh: () => {
      const counts: string[] = [];
      for (const mesh of levelMeshes()) counts.push(formatInteger(mesh.count));
      showLevels(counts.join(' · '));
      showTriangles(`${formatCount(context.counts.triangles)} (view and shadows)`);
      showDrawCalls(`${context.counts.drawCalls} (view and shadows)`);
    },
    // The thresholds depend on the height of the view in pixels.
    resize: buildLevels
  };
});
