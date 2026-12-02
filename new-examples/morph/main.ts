import { BoxGeometry, Color, Float32BufferAttribute, Mesh, MeshLambertMaterial, Vector3 } from 'three';
import type { BufferGeometry } from 'three';
import { InstancedMesh2 } from '@three.ez/instanced-mesh';
import { runExample } from '../shared/app.js';
import { formatCount, formatInteger } from '../shared/format.js';
import { hint } from '../shared/hints.js';
import { PALETTE, STUDIO } from '../shared/look.js';
import { createStage } from '../shared/stage.js';

const counts = { 400: 400, 900: 900, '2,500': 2_500 };
const spacing = 1.6;
const colors = PALETTE.map((hex) => new Color(hex));

/** A cube with two morph targets, as in the three.js morph targets example: `sphere` and `twist`. */
function createMorphCube(): BufferGeometry {
  const geometry = new BoxGeometry(1, 1, 1, 8, 8, 8);
  const position = geometry.getAttribute('position');
  const sphere = new Float32Array(position.count * 3);
  const twist = new Float32Array(position.count * 3);
  const vertex = new Vector3();
  for (let i = 0; i < position.count; i++) {
    vertex.fromBufferAttribute(position, i);
    const angle = vertex.y * Math.PI;
    twist[i * 3] = vertex.x * Math.cos(angle) - vertex.z * Math.sin(angle);
    twist[i * 3 + 1] = vertex.y;
    twist[i * 3 + 2] = vertex.x * Math.sin(angle) + vertex.z * Math.cos(angle);
    vertex.normalize().multiplyScalar(0.7).toArray(sphere, i * 3);
  }
  geometry.morphAttributes.position = [new Float32BufferAttribute(sphere, 3), new Float32BufferAttribute(twist, 3)];
  return geometry;
}

runExample((context) => {
  const { gui, addMetric } = context;
  const { scene, camera, controls } = createStage(context, { atmosphere: STUDIO, fogNear: 60, fogFar: 160, camera: [0, 30, 42] });

  let phases = new Float32Array(0);
  let side = 0;
  let time = 0;
  const settings = { animate: true, twist: 1, instances: 900 };

  // #region InstancedMesh2
  const geometry = createMorphCube();
  // Flat shading takes its normals from the morphed surface.
  const material = new MeshLambertMaterial({ flatShading: true });
  const cubes = new InstancedMesh2(geometry, material);
  scene.add(cubes);

  // An ordinary mesh holds the weights: setMorphAt copies its influences.
  const morph = new Mesh(geometry);
  const influences = morph.morphTargetInfluences ?? [];

  /**
   * `sphere` follows a wave from the center, `twist` a phase of its own.
   * The weights add up to at most 1: each cube stays inside the geometry bounds.
   */
  function writeWeights(): void {
    for (let id = 0; id < cubes.instancesCount; id++) {
      const x = (id % side) - (side - 1) / 2;
      const z = Math.floor(id / side) - (side - 1) / 2;
      influences[0] = 0.5 + 0.5 * Math.sin(time * 2 - Math.hypot(x, z) * 0.5);
      const swing = 0.5 + 0.5 * Math.sin(time * 1.3 + phases[id]);
      influences[1] = (1 - influences[0]) * settings.twist * swing;
      cubes.setMorphAt(id, morph);
    }
  }

  function fill(count: number): void {
    side = Math.ceil(Math.sqrt(count));
    phases = new Float32Array(count);
    cubes.clearInstances();
    cubes.addInstances(count, (cube) => {
      const x = ((cube.id % side) - (side - 1) / 2) * spacing;
      const z = (Math.floor(cube.id / side) - (side - 1) / 2) * spacing;
      cube.position.set(x, 0, z);
      cube.color = colors[Math.floor(Math.random() * colors.length)];
      phases[cube.id] = Math.random() * Math.PI * 2;
    });
    // The geometry bounds include every morph target.
    cubes.computeBoundingSphere();
    writeWeights();
  }
  // #endregion

  fill(settings.instances);

  hint(gui.add(settings, 'animate').name('Animate'), 'Writes two weights per cube every frame, without recompiling. Off: the weights stay and nothing is uploaded.');
  hint(gui.add(settings, 'twist', 0, 1, 0.01).name('Twist'), 'Scales the weight of the twist target of every cube.').onChange(writeWeights);
  hint(gui.add(settings, 'instances', counts).name('Instances'), 'Each cube has about 770 triangles.').onChange(fill);

  const showInstances = addMetric('Instances');
  const showWeights = addMetric('Weights written');
  const showTriangles = addMetric('Triangles');

  return {
    scene,
    camera,
    controls,
    update: (delta) => {
      if (!settings.animate) return;
      time += delta;
      writeWeights();
    },
    render: () => context.renderCounted(scene, camera),
    refresh: () => {
      const count = cubes.instancesCount;
      showInstances(formatInteger(count));
      showWeights(settings.animate ? `${formatInteger(count * 2)} per frame` : 'none');
      showTriangles(formatCount(context.counts.triangles));
    }
  };
});
