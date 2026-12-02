import {
  BufferAttribute, Color, ConeGeometry, CylinderGeometry, Fog, Mesh, MeshLambertMaterial, PerspectiveCamera, PlaneGeometry, Scene, SphereGeometry, TorusGeometry,
  TorusKnotGeometry
} from 'three';
import type { BufferGeometry, Camera } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';
import { OUTDOOR, PALETTE, addLights, applyToneMapping, createSky } from '../shared/look.js';
import { Random } from '../shared/random.js';

const count = 200000;
const terrainSize = 3000;
const stone = new Color(0xe3d3b4);
const sand = [new Color(0xcdb48c), new Color(0xb89f78)];

/** The ground plane with a slow variation of sand tones, so the shadows have something to fall on. */
function createGroundGeometry(): BufferGeometry {
  const geometry = new PlaneGeometry(terrainSize, terrainSize, 60, 60);
  const position = geometry.getAttribute('position');
  const colors = new Float32Array(position.count * 3);
  const color = new Color();
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const y = position.getY(i);
    const t = 0.5 + 0.5 * Math.sin(x * 0.013 + 1.7) * Math.cos(y * 0.011 - 0.6);
    color.lerpColors(sand[0], sand[1], t).toArray(colors, i * 3);
  }
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  return geometry;
}

runExample(({ renderer, canvas, gui }) => {
  const random = new Random(7);
  applyToneMapping(renderer);
  renderer.shadowMap.enabled = true;
  const scene = new Scene();
  scene.fog = new Fog(OUTDOOR.horizon, 120, 500);
  const camera = new PerspectiveCamera(50, 1, 0.1, 2000);
  camera.position.set(40, 22, 40);
  scene.add(createSky(OUTDOOR, camera));

  // A pillar standing on the ground (y = -1) with three groups: side, top cap and bottom cap.
  const pillar = new CylinderGeometry(0.5, 0.5, 2, 16);
  const materials = [new MeshLambertMaterial({ color: stone }), new MeshLambertMaterial({ color: PALETTE.teal }), new MeshLambertMaterial({ color: PALETTE.teal })];
  const mesh = new InstancedMesh2(pillar, materials, { capacity: count });
  mesh.castShadow = true;
  mesh.addLOD(new SphereGeometry(1, 8, 4), new MeshLambertMaterial({ color: PALETTE.coral }), 100);
  mesh.addShadowLOD(new ConeGeometry(1, 3, 12).translate(0, 0.5, 0));
  mesh.addShadowLOD(new TorusKnotGeometry(0.8, 0.2, 32, 8), 80);
  mesh.addShadowLOD(new TorusGeometry(0.8, 0.2, 32, 8), 110);
  mesh.addInstances(count, (instance) => {
    instance.position.set(random.range(-terrainSize / 2, terrainSize / 2), 0, random.range(-terrainSize / 2, terrainSize / 2));
    instance.rotateY(random.range(0, Math.PI * 2));
  });
  mesh.computeBVH();

  const ground = new Mesh(createGroundGeometry(), new MeshLambertMaterial({ vertexColors: true }));
  ground.receiveShadow = true;
  ground.translateY(-1);
  ground.rotateX(-Math.PI / 2);

  const { sun } = addLights(scene, OUTDOOR, 80);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -100;
  sun.shadow.camera.right = 100;
  sun.shadow.camera.top = 100;
  sun.shadow.camera.bottom = -100;
  sun.shadow.camera.updateProjectionMatrix();
  scene.add(mesh, ground);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI / 2.1;
  controls.minDistance = 10;
  controls.maxDistance = 100;
  controls.autoRotate = true;

  const info = mesh.LODInfo;
  const mainLevels = info?.render?.levels ?? [];
  const shadowLevels = info?.shadowRender?.levels ?? [];
  const drawn = { pillars: 0, spheres: 0, shadowCones: 0, shadowKnots: 0, shadowTori: 0 };
  const performFrustumCulling = mesh.performFrustumCulling.bind(mesh);
  mesh.performFrustumCulling = (current: Camera, cameraLOD?: Camera) => {
    performFrustumCulling(current, cameraLOD);
    if (cameraLOD === undefined || cameraLOD === current) return;
    drawn.shadowCones = shadowLevels[0].object.count;
    drawn.shadowKnots = shadowLevels[1].object.count;
    drawn.shadowTori = shadowLevels[2].object.count;
  };

  gui.add(controls, 'autoRotate').name('rotate camera');
  gui.add(drawn, 'pillars').name('pillars drawn').disable().listen();
  gui.add(drawn, 'spheres').name('spheres drawn (> 100)').disable().listen();
  gui.add(drawn, 'shadowCones').name('cone shadows').disable().listen();
  gui.add(drawn, 'shadowKnots').name('torus knot shadows (> 80)').disable().listen();
  gui.add(drawn, 'shadowTori').name('torus shadows (> 110)').disable().listen();

  return {
    scene,
    camera,
    update: () => controls.update(),
    afterRender: () => {
      drawn.pillars = mainLevels[0].object.count;
      drawn.spheres = mainLevels[1].object.count;
    }
  };
});
