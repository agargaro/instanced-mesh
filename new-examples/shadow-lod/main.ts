import {
  AdditiveBlending, Color, Frustum, Group, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, PCFShadowMap, PerspectiveCamera,
  PointLight, Scene, Sprite, SpriteMaterial, Vector3
} from 'three';
import type { BufferGeometry, Material, Object3D } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { InstancedMesh2 } from '@three.ez/instanced-mesh';
import type { TemporaryEntity } from '@three.ez/instanced-mesh';
import { runExample } from '../shared/app.js';
import { formatCount } from '../shared/format.js';
import { hint } from '../shared/hints.js';
import { NIGHT, Sky, Stars, addAtmosphere, createGlowTexture } from '../shared/look.js';
import { createCypressLevels, createHouseKinds, createLampLevels, createLanternGeometry, createTowerGeometry } from './buildings.js';
import type { Levels } from './buildings.js';
import { createGround, createLightPools, createStreets, groundHeight, planVillage } from './village.js';

const viewDistance = 700;
/** Shadows switch to the far proxies beyond this distance from the camera. */
const shadowFarDistance = 60;
const maxLanterns = 6;
const lanternSpacing = 9;
const lanternSpeed = 1.6;
const lanternHeight = 3.4;
/** Reach of the lantern lights, and far plane of their shadow cameras. */
const lightRange = 20;
const lanternIntensity = 30;
/** The camera rides the street behind the procession, above the roofs. */
const cameraBehind = 15;
const cameraHeight = 13;
const warm = new Color(0xffa04a);
const tints = [0xffffff, 0xfff0dc, 0xffe2c2, 0xf5d3b4, 0xfdebd8, 0xeee2d6].map((hex) => new Color(hex));

/** An InstancedMesh2 of the village with the geometries of its levels. */
interface Owner {
  mesh: InstancedMesh2;
  levels: Levels;
}

interface Lantern {
  group: Group;
  light: PointLight;
}

function trianglesOf(geometry: BufferGeometry): number {
  const index = geometry.getIndex();
  return (index === null ? geometry.getAttribute('position').count : index.count) / 3;
}

runExample((context) => {
  const { renderer, gui, addMetric } = context;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;

  const scene = new Scene();
  const camera = new PerspectiveCamera(50, 1, 0.5, viewDistance);
  const moon = addAtmosphere(scene, NIGHT, 170, 560, 150);
  const ground = createGround(1400, 175);
  const streets = createStreets();
  // After the houses, so the depth test skips the ground they cover: shading with several shadowed lights is expensive.
  ground.renderOrder = 1;
  streets.renderOrder = 1;
  const sky = new Sky(NIGHT, camera);
  const stars = new Stars(NIGHT, camera);
  scene.add(sky, stars, ground, streets);

  // One structure material lit by the moon and the lanterns, one glowing glass material: lit windows and lamps.
  const structure = new MeshLambertMaterial({ vertexColors: true });
  const glass = new MeshBasicMaterial({ vertexColors: true, color: new Color().setScalar(1.3) });
  const materials = [structure, glass];

  const tower = new Mesh(createTowerGeometry(), materials);
  tower.position.set(0, groundHeight(0, 0) - 0.3, 0);
  tower.castShadow = true;
  tower.receiveShadow = true;
  scene.add(tower);

  const kinds = createHouseKinds();
  const plan = planVillage(kinds);
  const owners: Owner[] = [];

  // #region InstancedMesh2
  /** `count` instances, with a simpler view level beyond `simpleDistance`. */
  function createOwner(
    levels: Levels, material: Material | Material[], count: number,
    simpleDistance: number, place: (instance: TemporaryEntity) => void
  ): void {
    const mesh = new InstancedMesh2(levels.detail, material, { capacity: count });
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.addLOD(levels.simple, material, simpleDistance, 0.1);
    mesh.addInstances(count, place);
    // The view, each moon cascade and each face of each lantern culls
    // only the branches in range.
    mesh.computeBVH();
    scene.add(mesh);
    owners.push({ mesh, levels });
  }

  /** Shadow passes draw proxies: the near one, the far one beyond 60 m. */
  function setShadowLOD(value: boolean): void {
    for (const { mesh, levels } of owners) {
      mesh.clearShadowLOD();
      if (!value) continue;
      mesh.addShadowLOD(levels.shadow);
      if (levels.shadowFar !== null) {
        mesh.addShadowLOD(levels.shadowFar, shadowFarDistance, 0.1);
      }
    }
  }
  // #endregion

  const color = new Color();
  for (let kind = 0; kind < kinds.length; kind++) {
    const data = plan.houses[kind];
    createOwner(kinds[kind], materials, data.length / 8, 45, (instance) => {
      const offset = instance.id * 8;
      instance.position.set(data[offset], data[offset + 1], data[offset + 2]);
      instance.rotateY(data[offset + 3]);
      instance.scale.set(data[offset + 4], data[offset + 5], data[offset + 6]);
      const tint = data[offset + 7] * (tints.length - 1);
      instance.color = color.copy(tints[Math.floor(tint)]).lerp(tints[Math.ceil(tint)], tint % 1);
    });
  }
  const cypressData = plan.cypresses;
  createOwner(createCypressLevels(), structure, cypressData.length / 6, 60, (instance) => {
    const offset = instance.id * 6;
    instance.position.set(cypressData[offset], cypressData[offset + 1], cypressData[offset + 2]);
    instance.rotateY(cypressData[offset + 3]);
    instance.scale.set(cypressData[offset + 4], cypressData[offset + 5], cypressData[offset + 4]);
  });
  const lampData = plan.lamps;
  createOwner(createLampLevels(), materials, lampData.length / 4, 40, (instance) => {
    const offset = instance.id * 4;
    instance.position.set(lampData[offset], lampData[offset + 1], lampData[offset + 2]);
    instance.rotateY(lampData[offset + 3]);
  });

  // Lamps do not light the street: an additive glow on the ground under each one does.
  const glowTexture = createGlowTexture(128, context.backend === 'webgl' ? 1 / 2.2 : 1);
  const pools = createLightPools(lampData, 3.6, new MeshBasicMaterial({
    map: glowTexture, color: warm.clone().multiplyScalar(0.5), transparent: true, blending: AdditiveBlending, depthWrite: false, fog: false
  }));
  pools.renderOrder = 2;
  scene.add(pools);

  // Paper lanterns: each one a point light whose shadow renders six faces.
  const lanternGeometry = createLanternGeometry();
  const lanternMaterial = new MeshBasicMaterial({ vertexColors: true, color: new Color(2.2, 0.95, 0.32) });
  const haloMaterial = new SpriteMaterial({ map: glowTexture, color: warm, opacity: 0.85, blending: AdditiveBlending, depthWrite: false, fog: false });
  const lanterns: Lantern[] = [];
  for (let i = 0; i < maxLanterns; i++) {
    const light = new PointLight(warm, lanternIntensity, lightRange, 2);
    light.castShadow = true;
    light.shadow.mapSize.set(512, 512);
    light.shadow.camera.near = 0.3;
    light.shadow.bias = -0.002;
    const halo = new Sprite(haloMaterial);
    halo.scale.setScalar(4.5);
    const orb = new Mesh(lanternGeometry, lanternMaterial);
    orb.scale.setScalar(1.5);
    const group = new Group();
    group.add(orb, halo, light);
    lanterns.push({ group, light });
  }

  const settings = { shadowLOD: true, lanterns: 3, moonShadows: true, follow: true };

  function setLanternCount(count: number): void {
    for (let i = 0; i < maxLanterns; i++) {
      const { group } = lanterns[i];
      if (i < count && group.parent === null) scene.add(group);
      if (i >= count && group.parent !== null) scene.remove(group);
    }
  }

  /** The procession walks the loop of the plan; `head` is the arc length of its first lantern. */
  const point = new Vector3();
  const direction = new Vector3();
  let head = 1500;
  let time = 0;

  function moveLanterns(delta: number): void {
    head += delta * lanternSpeed;
    time += delta;
    for (let i = 0; i < settings.lanterns; i++) {
      const { group, light } = lanterns[i];
      plan.procession.sample(head - i * lanternSpacing, point, direction);
      const sway = Math.sin(time * 0.7 + i * 1.9) * 0.45;
      const x = point.x - direction.z * sway;
      const z = point.z + direction.x * sway;
      group.position.set(x, groundHeight(x, z) + lanternHeight + Math.sin(time * 1.3 + i * 2.3) * 0.18, z);
      light.intensity = lanternIntensity * (1 + 0.05 * Math.sin(time * 9 + i * 4.1) + 0.03 * Math.sin(time * 23 + i));
    }
  }

  /** Middle of the procession, where the camera looks. */
  function procession(target: Vector3): Vector3 {
    plan.procession.sample(head - ((settings.lanterns - 1) / 2) * lanternSpacing, target, direction);
    target.y = groundHeight(target.x, target.z) + lanternHeight;
    return target;
  }

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.minDistance = 6;
  controls.maxDistance = 300;
  controls.maxPolarAngle = 1.45;

  const eye = new Vector3();
  const look = new Vector3();

  /** On the street behind the last lantern, looking at the middle of the procession; `ease` 1 jumps there. */
  function ride(ease: number): void {
    plan.procession.sample(head - (settings.lanterns - 1) * lanternSpacing - cameraBehind, eye, direction);
    eye.y = groundHeight(eye.x, eye.z) + cameraHeight;
    camera.position.lerp(eye, ease);
    controls.target.lerp(procession(look), ease);
    camera.lookAt(controls.target);
  }

  setShadowLOD(settings.shadowLOD);
  setLanternCount(settings.lanterns);
  moveLanterns(0);
  ride(1);

  hint(gui.add(settings, 'shadowLOD').name('Shadow LOD'), 'Shadow passes draw simple proxies: a block and a roof for each house, a cone for each cypress. Off: they draw what the view draws.').onChange(setShadowLOD);
  hint(gui.add(settings, 'lanterns', 1, maxLanterns, 1).name('Lanterns'), 'Each lantern is a point light with shadows: six more shadow passes.').onChange(setLanternCount);
  hint(gui.add(settings, 'moonShadows').name('Moon shadows'), 'Moonlight casts shadows too, in two cascades.').onChange((value: boolean) => {
    moon.castShadow = value;
  });
  const follow = hint(gui.add(settings, 'follow').name('Follow lanterns'), 'The camera rides the street behind the procession. Drag to look around on your own.');
  controls.addEventListener('start', () => {
    settings.follow = false;
    follow.updateDisplay();
  });

  const showPasses = addMetric('Shadow passes');
  const showShadowTriangles = addMetric('Shadow triangles');
  const showViewTriangles = addMetric('View triangles');
  const showDrawCalls = addMetric('Draw calls');

  // Triangles of the view: after a render, `count` of each level mesh is its selection for the camera (shadow-only levels: 0).
  const staticMeshes: Object3D[] = [ground, streets, tower, pools, sky, stars];
  const frustum = new Frustum();
  const viewProjection = new Matrix4();
  const lanternTriangles = trianglesOf(lanternGeometry) + 2;

  function viewTriangles(): number {
    let total = settings.lanterns * lanternTriangles;
    for (const { mesh } of owners) {
      const objects = mesh.LODInfo?.objects ?? [mesh];
      for (const object of objects) total += object.count * trianglesOf(object.geometry);
    }
    frustum.setFromProjectionMatrix(viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    for (const object of staticMeshes) {
      const mesh = object as Mesh;
      if (!mesh.frustumCulled || frustum.intersectsObject(mesh)) total += trianglesOf(mesh.geometry);
    }
    return total;
  }

  return {
    scene,
    camera,
    update: (delta) => {
      moveLanterns(delta);
      if (settings.follow) ride(1 - Math.exp(-delta * 1.5));
      else controls.update(delta);
    },
    render: () => context.renderCounted(scene, camera),
    refresh: () => {
      const { triangles, drawCalls } = context.counts;
      const view = viewTriangles();
      showPasses(String(settings.lanterns * 6 + (moon.castShadow ? 2 : 0)));
      showShadowTriangles(formatCount(Math.max(triangles - view, 0)));
      showViewTriangles(formatCount(view));
      showDrawCalls(String(drawCalls));
    }
  };
});
