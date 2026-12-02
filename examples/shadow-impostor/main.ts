import { AmbientLight, BoxGeometry, Color, ConeGeometry, CylinderGeometry, DirectionalLight, Mesh, MeshPhongMaterial, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, Scene } from 'three';
import type { BufferGeometry } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';
import { Random } from '../shared/random.js';

const count = 20;
const terrainSize = 30;

function createTreeGeometry(): BufferGeometry {
  const trunk = new CylinderGeometry(0.3, 0.5, 4, 8).translate(0, 2, 0);
  const foliage = mergeGeometries([
    new ConeGeometry(2.2, 4, 12).translate(0, 5, 0),
    new ConeGeometry(1.7, 3.2, 12).translate(0, 7, 0),
    new ConeGeometry(1.1, 2.4, 12).translate(0, 8.8, 0)
  ]);
  const geometry = mergeGeometries([trunk, foliage], true);
  geometry.computeBoundingSphere();
  return geometry;
}

runExample(({ renderer, canvas, gui }) => {
  const random = new Random(3);
  renderer.shadowMap.enabled = true;
  const scene = new Scene();
  scene.background = new Color(0xd3d3d3);
  const camera = new PerspectiveCamera(50, 1, 0.1, 1000);
  camera.position.set(25, 20, 25);

  const materials = [new MeshStandardMaterial({ color: 0x6b4a2b, roughness: 1 }), new MeshStandardMaterial({ color: 0x3f8f3a, roughness: 0.8, flatShading: true })];
  const trees = new InstancedMesh2(createTreeGeometry(), materials, { capacity: count });
  const impostor = new BoxGeometry(3, 10, 3).translate(0, 5, 0);
  trees.addShadowLOD(impostor);
  trees.addInstances(count, (instance) => {
    instance.position.set(random.range(-terrainSize / 2, terrainSize / 2), 0, random.range(-terrainSize / 2, terrainSize / 2));
    instance.rotateY(random.range(0, Math.PI * 2));
  });
  trees.computeBVH();

  const ground = new Mesh(new PlaneGeometry(terrainSize * 2, terrainSize * 2, 10, 10), new MeshPhongMaterial());
  ground.receiveShadow = true;
  ground.rotateX(-Math.PI / 2);

  const dirLight = new DirectionalLight('white', 2);
  dirLight.castShadow = true;
  dirLight.shadow.mapSize.set(2048, 2048);
  dirLight.shadow.camera.left = -40;
  dirLight.shadow.camera.right = 40;
  dirLight.shadow.camera.top = 40;
  dirLight.shadow.camera.bottom = -40;
  dirLight.shadow.camera.updateProjectionMatrix();
  dirLight.position.set(0, 30, 50);
  scene.add(trees, ground, new AmbientLight('white', 0.8), dirLight);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI / 2.1;
  controls.minDistance = 10;
  controls.maxDistance = 100;
  controls.target.set(0, 3, 0);
  controls.autoRotate = true;

  const config = { impostor: true };
  gui.add(config, 'impostor').name('box shadow impostor').onChange((value: boolean) => {
    if (value) trees.addShadowLOD(impostor);
    else trees.removeShadowLOD(0, false);
  });
  gui.add(controls, 'autoRotate').name('rotate camera');

  return { scene, camera, update: () => controls.update() };
});
