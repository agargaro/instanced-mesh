import { Color, MeshPhongMaterial, SphereGeometry } from 'three';
import { InstancedMesh2 } from '@three.ez/instanced-mesh';
import { runExample } from '../shared/app.js';
import { formatCount, formatShare } from '../shared/format.js';
import { hint } from '../shared/hints.js';
import { PALETTE, STUDIO } from '../shared/look.js';
import { createRandom } from '../shared/random.js';
import { createStage } from '../shared/stage.js';

const sphereCounts = { '5,000': 5_000, '10,000': 10_000, '20,000': 20_000, '50,000': 50_000 };
const colors = PALETTE.map((hex) => new Color(hex));

runExample((context) => {
  const { gui, addMetric } = context;
  // Spheres fill the view: a plain background, the fog color.
  const { scene, camera, controls } = createStage(context, { atmosphere: STUDIO, fogNear: 10, fogFar: 110, fov: 50, camera: [0, 0, 10] });
  controls.autoRotate = true;

  const settings = { spheres: 20_000 };

  // #region InstancedMesh2
  // Glass beads: distinct colors make the errors of unsorted blending visible.
  const material = new MeshPhongMaterial({
    transparent: true, opacity: 0.5, depthWrite: false,
    shininess: 90, specular: 0x666666
  });
  const spheres = new InstancedMesh2(new SphereGeometry(1, 16, 8), material);
  // Draws the spheres in view by depth: back to front while transparent.
  spheres.sortObjects = true;
  scene.add(spheres);

  /** Fills a 100-unit cube around the camera. */
  function fill(count: number): void {
    const random = createRandom(1);
    spheres.clearInstances();
    spheres.addInstances(count, (sphere) => {
      const x = random() * 100 - 50;
      const y = random() * 100 - 50;
      sphere.position.set(x, y, random() * 100 - 50);
      sphere.scale.setScalar(0.6 + random());
      sphere.color = colors[Math.floor(random() * colors.length)];
    });
    spheres.computeBoundingSphere();
  }
  // #endregion

  fill(settings.spheres);

  hint(gui.add(spheres, 'sortObjects').name('Sorting'), 'Draws far spheres first: correct transparency. Off: blending errors.');
  hint(gui.add(material, 'opacity', 0, 1, 0.01).name('Opacity'), 'At 1 the spheres are opaque and sorted front to back: less overdraw.').onChange((value: number) => {
    const transparent = value < 1;
    if (transparent === material.transparent) return;
    material.transparent = transparent;
    material.depthWrite = !transparent;
    material.needsUpdate = true;
  });
  hint(gui.add(settings, 'spheres', sphereCounts).name('Spheres'), 'Sorting costs more with more spheres drawn.').onChange(fill);
  hint(gui.add(controls, 'autoRotate').name('Auto-rotate'), 'Turns the camera slowly.');

  const showDrawn = addMetric('Spheres drawn');
  const showTriangles = addMetric('Triangles');
  const showDrawCalls = addMetric('Draw calls');

  return {
    scene,
    camera,
    controls,
    render: () => context.renderCounted(scene, camera),
    refresh: () => {
      // After a render, `count` is the number of spheres in view, the ones sorted.
      showDrawn(formatShare(spheres.count, spheres.instancesCount));
      showTriangles(formatCount(context.counts.triangles));
      showDrawCalls(String(context.counts.drawCalls));
    }
  };
});
