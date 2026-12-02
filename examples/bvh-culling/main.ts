import { Color, Fog, Matrix4, MeshLambertMaterial, OctahedronGeometry, PerspectiveCamera, Scene } from 'three';
import type { BufferGeometry, Camera } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';
import { STUDIO, addLights, applyToneMapping, createSky } from '../shared/look.js';
import { Random } from '../shared/random.js';

const counts = { '100,000': 100000, '500,000': 500000, '1,000,000': 1000000 };
const margins = { 0: 0, 1: 1, 5: 5, 20: 20 };
const movingCounts = { none: 0, '1,000': 1000, '10,000': 10000, '50,000': 50000 };
const maxMoving = 50000;
const spawnRadius = 3000;
const amplitude = 2;
/** Warm and cold rock tones, and the rare icy asteroid. */
const rockColors = [0x8a7f74, 0x6f655c, 0xa48a6c, 0x7d7f86, 0x9c6b4e].map((hex) => new Color(hex));
const iceColor = new Color(0x62d6bb);

/** An octahedron with its vertices pushed in and out: a rock with the same 32 triangles. Shared corners move together. */
function createRockGeometry(): BufferGeometry {
  const geometry = new OctahedronGeometry(1, 1);
  const position = geometry.getAttribute('position');
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const y = position.getY(i);
    const z = position.getZ(i);
    const bump = 0.75 + 0.25 * Math.sin(x * 7.1 + y * 3.7) * Math.cos(z * 5.3 - x * 2.9) + 0.1 * Math.sin(y * 11 + z * 13);
    position.setXYZ(i, x * bump, y * bump * 0.8, z * bump);
  }
  geometry.computeVertexNormals();
  return geometry;
}

function getCount(): number {
  const value = Number(new URLSearchParams(location.search).get('count'));
  return value === 100000 || value === 1000000 ? value : 500000;
}

runExample(({ renderer, canvas, gui }) => {
  const count = getCount();
  const random = new Random(12);
  applyToneMapping(renderer, 1.1);
  const scene = new Scene();
  const camera = new PerspectiveCamera(70, 1, 0.1, spawnRadius / 2);
  camera.position.z = 10;
  // The fog ends at the far plane, so instances fade out before the far plane cuts them.
  const fog = new Fog(STUDIO.horizon, 0, camera.far);
  scene.fog = fog;
  scene.add(createSky(STUDIO, camera));
  addLights(scene, STUDIO);

  const color = new Color();
  const mesh = new InstancedMesh2(createRockGeometry(), new MeshLambertMaterial({ flatShading: true }), { capacity: count });
  mesh.addInstances(count, (instance) => {
    instance.position.set(random.next(), random.next(), random.next()).subScalar(0.5).normalize().multiplyScalar(random.range(0.05, 1) * spawnRadius);
    instance.scale.multiplyScalar(random.range(1, 5));
    instance.quaternion.set(random.next() - 0.5, random.next() - 0.5, random.next() - 0.5, random.next() - 0.5).normalize();
    const tone = random.next() < 0.03 ? iceColor : rockColors[Math.floor(random.next() * rockColors.length)];
    instance.color = color.copy(tone).multiplyScalar(random.range(0.75, 1.15));
  });
  mesh.computeBoundingSphere();
  scene.add(mesh);

  const moving = Math.min(maxMoving, count);
  const baseMatrices: Matrix4[] = [];
  for (let id = 0; id < moving; id++) baseMatrices.push(mesh.getMatrixAt(id, new Matrix4()));
  const matrix = new Matrix4();

  const config = { count, method: 'linear', margin: 0, accurateCulling: true, moving: 0 };
  const stats = { drawn: 0, cullingMs: 0, updateMs: 0, buildMs: 0 };
  let cullingTime = 0;
  let updateTime = 0;
  let frames = 0;
  let sampleStart = performance.now();
  const performFrustumCulling = mesh.performFrustumCulling.bind(mesh);
  mesh.performFrustumCulling = (current: Camera, cameraLOD?: Camera) => {
    const start = performance.now();
    performFrustumCulling(current, cameraLOD);
    cullingTime += performance.now() - start;
  };

  function applyMethod(): void {
    mesh.disposeBVH();
    stats.buildMs = 0;
    if (config.method !== 'BVH') return;
    const start = performance.now();
    mesh.computeBVH({ margin: config.margin, accurateCulling: config.accurateCulling });
    stats.buildMs = Number((performance.now() - start).toFixed(1));
  }

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.autoRotate = true;
  controls.autoRotateSpeed = 4;

  gui.add(config, 'count', counts).name('instances').onChange((value: number) => {
    const url = new URL(location.href);
    url.searchParams.set('count', String(value));
    location.href = url.href;
  });
  gui.add(config, 'method', ['linear', 'BVH']).name('culling').onChange(applyMethod);
  gui.add(config, 'margin', margins).name('BVH margin').onChange(applyMethod);
  gui.add(config, 'accurateCulling').name('accurate culling').onChange((value: boolean) => {
    if (mesh.bvh !== null) mesh.bvh.accurateCulling = value;
  });
  gui.add(config, 'moving', movingCounts).name('moving instances');
  gui.add(controls, 'autoRotate').name('rotate camera');
  gui.add(camera, 'far', 100, spawnRadius, 20).name('camera far').onChange(() => {
    camera.updateProjectionMatrix();
    fog.far = camera.far;
  });
  gui.add(stats, 'drawn').name('instances drawn').disable().listen();
  gui.add(stats, 'cullingMs').name('culling ms per frame').disable().listen();
  gui.add(stats, 'updateMs').name('update ms per frame').disable().listen();
  gui.add(stats, 'buildMs').name('BVH build ms').disable().listen();

  return {
    scene,
    camera,
    update: (_delta, elapsed) => {
      controls.update();

      const start = performance.now();
      const elements = matrix.elements;
      for (let id = 0, l = Math.min(config.moving, moving); id < l; id++) {
        const base = baseMatrices[id].elements;
        matrix.copy(baseMatrices[id]);
        const phase = elapsed * 2 + id;
        elements[12] = base[12] + Math.sin(phase) * amplitude;
        elements[13] = base[13] + Math.cos(phase * 0.7) * amplitude;
        mesh.setMatrixAt(id, matrix);
      }
      updateTime += performance.now() - start;
    },
    afterRender: () => {
      stats.drawn = mesh.count;
      frames++;
      const now = performance.now();
      if (now - sampleStart < 500) return;
      stats.cullingMs = Number((cullingTime / frames).toFixed(2));
      stats.updateMs = Number((updateTime / frames).toFixed(2));
      cullingTime = 0;
      updateTime = 0;
      frames = 0;
      sampleStart = now;
    }
  };
});
