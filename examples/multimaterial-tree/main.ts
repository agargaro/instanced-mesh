import { BufferAttribute, Color, ConeGeometry, CylinderGeometry, Fog, Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, Scene } from 'three';
import type { BufferGeometry } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';
import { OUTDOOR, addLights, applyToneMapping, createSky } from '../shared/look.js';
import { Random } from '../shared/random.js';

const count = 2000;
const area = 400;
const groveCount = 50;
const groveRadius = 14;
const meadow = [new Color(0x55702f), new Color(0x8a9548)];

function createPineGeometry(segments: number): BufferGeometry {
  const trunk = new CylinderGeometry(0.15, 0.25, 1.2, Math.max(3, segments - 2)).translate(0, 0.6, 0);
  const foliage = mergeGeometries([
    new ConeGeometry(1.1, 1.6, segments).translate(0, 1.6, 0),
    new ConeGeometry(0.85, 1.3, segments).translate(0, 2.3, 0),
    new ConeGeometry(0.6, 1.0, segments).translate(0, 2.9, 0)
  ]);
  const geometry = mergeGeometries([trunk, foliage], true);
  geometry.computeBoundingSphere();
  return geometry;
}

/** A meadow with patches of darker and drier grass. */
function createGroundGeometry(): BufferGeometry {
  const geometry = new PlaneGeometry(1000, 1000, 100, 100);
  const position = geometry.getAttribute('position');
  const colors = new Float32Array(position.count * 3);
  const color = new Color();
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const y = position.getY(i);
    const t = 0.5 + 0.3 * Math.sin(x * 0.07 + 1.3) * Math.cos(y * 0.05 - 0.4) + 0.2 * Math.sin((x - y) * 0.13);
    color.lerpColors(meadow[0], meadow[1], t).toArray(colors, i * 3);
  }
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  return geometry;
}

runExample(({ renderer, canvas, gui }) => {
  const random = new Random(4);
  applyToneMapping(renderer);
  const scene = new Scene();
  scene.fog = new Fog(OUTDOOR.horizon, 30, 220);
  const camera = new PerspectiveCamera(50, 1, 0.1, 1000);
  camera.position.set(0, 4, 16);
  scene.add(createSky(OUTDOOR, camera));

  const trunkMaterial = new MeshStandardMaterial({ color: 0x6b4a2b, roughness: 1 });
  const foliageMaterial = new MeshStandardMaterial({ color: 0x3f8f3a, roughness: 0.8, flatShading: true });
  const trees = new InstancedMesh2(createPineGeometry(10), [trunkMaterial, foliageMaterial], { capacity: count });
  trees.addLOD(createPineGeometry(4), [trunkMaterial, foliageMaterial], 10);
  // Two trees in three grow in groves, the others alone in the clearings; the first grove stands in front of the camera.
  const groves: [number, number][] = [[0, -28]];
  for (let i = 1; i < groveCount; i++) groves.push([random.range(-area / 2, area / 2), random.range(-area / 2, area / 2)]);
  const tint = new Color();
  trees.addInstances(count, (instance) => {
    if (random.next() < 2 / 3) {
      const [x, z] = groves[Math.floor(random.next() * groveCount)];
      const angle = random.range(0, Math.PI * 2);
      const distance = groveRadius * Math.sqrt(random.next());
      instance.position.set(x + Math.cos(angle) * distance, 0, z + Math.sin(angle) * distance);
    } else {
      instance.position.set(random.range(-area / 2, area / 2), 0, random.range(-area / 2, area / 2));
    }
    instance.rotateY(random.range(0, Math.PI * 2));
    instance.scale.setScalar(random.range(0.8, 1.6));
    instance.color = tint.setHSL(random.range(0.12, 0.3), random.range(0.3, 0.6), random.range(0.65, 0.9));
  });
  scene.add(trees);

  const ground = new Mesh(createGroundGeometry(), new MeshStandardMaterial({ vertexColors: true, roughness: 1 }));
  ground.rotateX(-Math.PI / 2);
  scene.add(ground);
  addLights(scene, OUTDOOR);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI / 2.2;
  controls.target.set(0, 2.5, 0);

  const levels = trees.LODInfo?.render?.levels ?? [];
  const counters = { drawn: 0, lowPoly: 0, distance: 10 };
  gui.add(counters, 'drawn').name('detailed trees drawn').disable().listen();
  gui.add(counters, 'lowPoly').name('low-poly trees drawn').disable().listen();
  gui.add(counters, 'distance', 2, 100, 1).name('low-poly from distance').onChange((value: number) => {
    trees.updateLOD(1, value);
  });
  const colors = { trunk: trunkMaterial.color.getHex(), foliage: foliageMaterial.color.getHex() };
  gui.addColor(colors, 'trunk').name('trunk material').onChange((value: number) => trunkMaterial.color.setHex(value));
  gui.addColor(colors, 'foliage').name('foliage material').onChange((value: number) => foliageMaterial.color.setHex(value));

  return {
    scene,
    camera,
    update: () => controls.update(),
    afterRender: () => {
      counters.drawn = levels[0].object.count;
      counters.lowPoly = levels[1].object.count;
    }
  };
});
