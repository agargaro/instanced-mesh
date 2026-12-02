import { BoxGeometry, Color, Mesh, MeshBasicMaterial, MeshLambertMaterial, Raycaster, SphereGeometry } from 'three';
import type { Intersection } from 'three';
import { InstancedMesh2 } from '@three.ez/instanced-mesh';
import { runExample } from '../shared/app.js';
import { formatInteger } from '../shared/format.js';
import { hint } from '../shared/hints.js';
import { PALETTE, STUDIO } from '../shared/look.js';
import { Pointer } from '../shared/pointer.js';
import { createRandom } from '../shared/random.js';
import { createStage } from '../shared/stage.js';

const cubeCounts = { '10,000': 10_000, '50,000': 50_000, '100,000': 100_000 };
const radius = 40;
// Muted cubes, so the highlighted one stands out; instance colors above 1 are kept, and make it glow.
const colors = PALETTE.map((hex) => new Color(hex).multiplyScalar(0.55));
const highlight = new Color(3, 3, 3);

runExample((context) => {
  const { renderer, gui, addMetric } = context;
  const { scene, camera, controls } = createStage(context, { atmosphere: STUDIO, fogNear: 80, fogFar: 220, fov: 50, camera: [0, 20, 95] });
  const pointer = new Pointer(renderer.domElement);

  // Marks the hit point, which the raycast returns in world space even though the mesh rotates.
  const marker = new Mesh(new SphereGeometry(0.6, 16, 8), new MeshBasicMaterial({ color: 0xffffff }));
  marker.visible = false;
  scene.add(marker);

  const settings = { bvh: true, rotate: true, cubes: 50_000 };

  // #region InstancedMesh2
  const cubes = new InstancedMesh2(new BoxGeometry(), new MeshLambertMaterial());
  scene.add(cubes);

  /** Cubes of random size and orientation, spread evenly in a sphere. */
  function fill(count: number): void {
    const random = createRandom(4);
    cubes.clearInstances();
    cubes.addInstances(count, (cube) => {
      const distance = radius * Math.cbrt(random());
      const angle = random() * Math.PI * 2;
      const y = (random() * 2 - 1) * distance;
      const ring = Math.sqrt(distance * distance - y * y);
      cube.position.set(Math.cos(angle) * ring, y, Math.sin(angle) * ring);
      cube.rotateX(random() * Math.PI).rotateY(random() * Math.PI);
      cube.scale.setScalar(0.6 + random());
      cube.color = colors[Math.floor(random() * colors.length)];
    });
    // A raycast first tests the ray against the bounds of the whole mesh.
    cubes.computeBoundingSphere();
    setBVH(settings.bvh);
  }

  /** With a BVH a raycast visits only the branches the ray crosses. */
  function setBVH(value: boolean): void {
    if (value) cubes.computeBVH();
    else cubes.disposeBVH();
  }

  const raycaster = new Raycaster();
  const hits: Intersection[] = [];
  const hoveredColor = new Color();
  let hovered = -1;

  /** The nearest hit; its `instanceId` tells which cube to highlight. */
  function pick(): Intersection | null {
    hits.length = 0;
    if (pointer.inside) {
      raycaster.setFromCamera(pointer.position, camera);
      raycaster.intersectObject(cubes, false, hits);
    }
    const hit = hits.length > 0 ? hits[0] : null;
    const id = hit?.instanceId ?? -1;
    if (id !== hovered) {
      if (hovered !== -1) cubes.setColorAt(hovered, hoveredColor);
      hovered = id;
      if (id !== -1) {
        cubes.getColorAt(id, hoveredColor); // restored when the pointer leaves
        cubes.setColorAt(id, highlight);
      }
    }
    return hit;
  }

  // A click removes the cube under the pointer: removed IDs are never hit.
  pointer.onTap(() => {
    if (hovered === -1) return;
    cubes.removeInstances(hovered);
    hovered = -1;
  });
  // #endregion

  fill(settings.cubes);

  hint(gui.add(settings, 'bvh').name('BVH'), 'Raycasts visit only the branches of the BVH the ray crosses. Off: every cube is tested.').onChange(setBVH);
  hint(gui.add(settings, 'rotate').name('Rotate'), 'Turns the whole mesh: hits stay in world space and the BVH needs no update.');
  hint(gui.add(settings, 'cubes', cubeCounts).name('Cubes'), 'More cubes make the linear raycast slower; with the BVH it barely changes.').onChange(fill);

  const raycastTimer = context.addTimer('Raycast', 3);
  const showHit = addMetric('Hit');
  const showCubes = addMetric('Cubes');
  let hit: Intersection | null = null;

  return {
    scene,
    camera,
    controls,
    update: (delta) => {
      if (settings.rotate) cubes.rotation.y += delta * 0.1;
      // The raycast reads matrixWorld, which the renderer updates only later in the frame.
      cubes.updateMatrixWorld();
      raycastTimer.begin();
      hit = pick();
      raycastTimer.end();
      marker.visible = hit !== null;
      if (hit !== null) marker.position.copy(hit.point);
    },
    refresh: () => {
      showHit(hit === null ? '—' : `#${hit.instanceId ?? -1} at ${hit.distance.toFixed(1)} m`);
      showCubes(formatInteger(cubes.instancesCount));
    }
  };
});
