import {
  ACESFilmicToneMapping, AmbientLight, AnimationClip, AnimationMixer, BoxGeometry, Color, DirectionalLight, Fog, FogExp2, HemisphereLight, IcosahedronGeometry, InstancedMesh, Matrix4, Mesh,
  MeshBasicMaterial, MeshLambertMaterial, MeshNormalMaterial, MeshPhongMaterial, MeshStandardMaterial, NearestFilter, NearestMipMapLinearFilter, OctahedronGeometry,
  OrthographicCamera, PCFShadowMap, PerspectiveCamera, PlaneGeometry, Quaternion, Raycaster, RepeatWrapping, Scene, SphereGeometry, SpotLight, TorusGeometry, TorusKnotGeometry,
  Vector2, Vector3
} from 'three';
import type { BufferGeometry, Euler, Intersection, Material, MeshLambertMaterialParameters, Object3D, SkinnedMesh, Texture, WebGLProgramParametersWithUniforms } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { texture as textureNode, uniform, uv } from 'three/tsl';
import { MeshLambertNodeMaterial } from 'three/webgpu';
import { createSimplifiedGeometry } from '../../examples/shared/simplify.js';
import type { InstancedMesh2 } from './library.js';
import { autoRotateAngle, createMesh, levelObjects, Random, tempVector } from './common.js';
import type { BenchScene, ExampleDefinition, SceneContext } from './common.js';

const center = new Vector2(0, 0);

/** Raycast through the view center (stands in for the examples' pointer raycasting); returns the first instance ID or -1. */
class CenterRaycast {
  public readonly raycaster = new Raycaster();
  public readonly hits: Intersection[] = [];

  public cast(mesh: InstancedMesh2, camera: PerspectiveCamera | OrthographicCamera): number {
    this.raycaster.setFromCamera(center, camera);
    this.hits.length = 0;
    this.raycaster.intersectObject(mesh, false, this.hits);
    return this.hits.length > 0 ? this.hits[0].instanceId ?? -1 : -1;
  }
}

function counts(meshes: InstancedMesh2[]): number[] {
  const result: number[] = [];
  for (let i = 0, l = meshes.length; i < l; i++) result.push(meshes[i].count);
  return result;
}

async function loadGLTF(url: string): Promise<Object3D> {
  return (await new GLTFLoader().loadAsync(url)).scene;
}

function lodScene(context: SceneContext, orthographic: boolean): BenchScene {
  const random = new Random(10000);
  const aspect = context.width / context.height;
  const scene = new Scene();
  const camera = orthographic ? new OrthographicCamera(-20 * aspect, 20 * aspect, 20, -20, 0.1, 10000) : new PerspectiveCamera(50, aspect, 0.1, 10000);
  const mesh = createMesh(new SphereGeometry(5, 30, 15), new MeshLambertMaterial(), { capacity: 400000, distanceLOD: false });
  mesh.addLOD(new SphereGeometry(5, 20, 10), new MeshLambertMaterial(), 0.1);
  mesh.addLOD(new SphereGeometry(5, 10, 5), new MeshLambertMaterial(), 0.02);
  mesh.addLOD(new SphereGeometry(5, 5, 3), new MeshLambertMaterial(), 0.005);
  mesh.addInstances(400000, (instance, id) => {
    instance.position.x = random.range(-10000, 10000);
    instance.position.z = random.range(-10000, 10000);
    mesh.setColorAt(id, 'white');
  });
  mesh.computeBVH();
  scene.add(mesh, new AmbientLight(), new DirectionalLight().translateZ(3.5));
  const levels = levelObjects(mesh);
  return {
    scene,
    camera,
    update: (_frame, time) => {
      if (orthographic) {
        const ortho = camera as OrthographicCamera;
        ortho.position.set(300 * Math.sin(time * 0.2), 20, 300 * Math.cos(time * 0.2));
        ortho.rotation.set(-Math.PI / 2, 0, 0);
        ortho.zoom = 1 + 0.8 * Math.sin(time * 0.4);
        ortho.updateProjectionMatrix();
        return;
      }
      const angle = time * 0.3;
      const radius = 100 + 150 * (1 - Math.cos(time * 0.5));
      camera.position.set(Math.sin(angle) * radius, 20 + 0.3 * radius, Math.cos(angle) * radius);
      camera.lookAt(0, 0, 0);
    },
    counts: () => counts(levels)
  };
}

const lod: ExampleDefinition = {
  name: 'LOD', reference: false, port: 'full', antialias: true,
  note: '400k spheres, 4 screen-size LOD levels, BVH; scripted orbit (zoom in/out); pointer recoloring omitted',
  create: async (context) => Promise.resolve(lodScene(context, false))
};

const lodOrtho: ExampleDefinition = {
  name: 'LOD-ortho', reference: false, port: 'full', antialias: true,
  note: 'as LOD with a top-down orthographic camera; scripted pan and zoom 0.2-1.8',
  create: async (context) => Promise.resolve(lodScene(context, true))
};

const createEntities: ExampleDefinition = {
  name: 'createEntities', reference: false, port: 'full', antialias: true,
  note: '50k spheres with entities, 3 distance LODs, updateInstancesPosition of all instances per frame; scripted camera rotation instead of FlyControls',
  create: async (context) => {
    const count = 50000;
    const random = new Random(50000);
    const scene = new Scene();
    const camera = new PerspectiveCamera(50, context.width / context.height, 0.1, 2000);
    const mesh = createMesh(new SphereGeometry(1, 32, 16), new MeshNormalMaterial(), { capacity: count, entities: true });
    mesh.addLOD(new SphereGeometry(1, 16, 8), mesh.material, 50);
    mesh.addLOD(new SphereGeometry(1, 8, 4), mesh.material, 200);
    mesh.addLOD(new SphereGeometry(1, 4, 2), mesh.material, 500);
    const directions = new Float32Array(count * 3);
    mesh.addInstances(count, (instance, id) => {
      instance.position.set(random.next() * 2000, random.next() * 2000, random.next() * 2000).subScalar(1000);
      random.direction(tempVector).toArray(directions, id * 3);
    });
    scene.add(mesh);
    const levels = levelObjects(mesh);
    let step = 0;
    const move = (instance: { position: Vector3 }, id: number): void => {
      const position = instance.position;
      position.x += directions[id * 3] * step;
      position.y += directions[id * 3 + 1] * step;
      position.z += directions[id * 3 + 2] * step;
    };
    return Promise.resolve({
      scene,
      camera,
      update: (_frame, time, delta) => {
        camera.rotation.set(0.3 * Math.sin(time * 0.4), time * 0.25, 0);
        step = delta * 10;
        mesh.updateInstancesPosition(move);
      },
      counts: () => counts(levels)
    });
  }
};

/** Smooth deterministic height field replacing simplex-noise (not installed in the new repository). */
function height(x: number, z: number): number {
  return 0.5 * Math.sin(x / 23.7) * Math.cos(z / 31.3) + 0.3 * Math.sin((x + z) / 17.1) + 0.2 * Math.cos((x - z) / 41.9);
}

/** The legacy example's atlas material: a per-instance `offset` uniform (shadowed by the library) selects a tile of the map. */
class TileLambertMaterial extends MeshLambertMaterial {
  public constructor(private readonly _tileSizeX: number, private readonly _tileSizeY: number, parameters: MeshLambertMaterialParameters) {
    super(parameters);
  }

  public override onBeforeCompile(parameters: WebGLProgramParametersWithUniforms): void {
    const image = (this.map as Texture).image as { width: number; height: number };
    parameters.uniforms['tileSize'] = { value: new Vector2(this._tileSizeX / image.width, this._tileSizeY / image.height) };
    parameters.fragmentShader = parameters.fragmentShader.replace('void main() {', `uniform vec2 offset;
uniform vec2 tileSize;
void main() {`)
      .replace('#include <map_fragment>', 'diffuseColor *= texture2D( map, vMapUv * tileSize + offset * tileSize );');
  }
}

/** Node renderers ignore `onBeforeCompile`: the same tile lookup in TSL, reading the per-instance `offset` (as `examples/custom-material`). */
function tileMaterial(context: SceneContext, map: Texture, alphaTest: number): Material {
  const instancedUniform = context.lib.instancedUniform;
  if ((context.renderer as { isWebGPURenderer?: boolean }).isWebGPURenderer !== true || instancedUniform === null) return new TileLambertMaterial(32, 32, { map, alphaTest });
  const image = map.image as { width: number; height: number };
  const material = new MeshLambertNodeMaterial({ alphaTest });
  material.colorNode = textureNode(map, uv().add(instancedUniform('offset', 'vec2')).mul(uniform(new Vector2(32 / image.width, 32 / image.height))));
  return material;
}

const tileOffsets = {
  grass: new Vector2(0, 15), stone: new Vector2(1, 15), snow: new Vector2(2, 11), plant: new Vector2(14, 10), flower1: new Vector2(12, 15), flower2: new Vector2(13, 15)
};

const customMaterial: ExampleDefinition = {
  name: 'customMaterial', reference: false, port: 'partial', antialias: false,
  note: 'Per-instance vec2 tile offset (initUniformsPerInstance/setUniformAt) read by the onBeforeCompile TileLambertMaterial: 65,536 boxes + plants (BVH, colors), auto-rotating camera, center raycast per frame with recoloring; simplex-noise replaced by a sine height field. Node renderers draw the same lookup with a MeshLambertNodeMaterial reading instancedUniform',
  create: async (context) => {
    const side = 256;
    const count = side * side;
    const random = new Random(count);
    const map = await context.loadTexture(`${context.assets}texture.png`);
    map.magFilter = NearestFilter;
    map.minFilter = NearestMipMapLinearFilter;
    const scene = new Scene();
    scene.background = new Color(0xbdddf1);
    const camera = new PerspectiveCamera(50, context.width / context.height, 0.1, 2000);
    const boxes = createMesh(new BoxGeometry(), tileMaterial(context, map, 0), { capacity: count });
    const boxOffset = boxes.initUniformsPerInstance({ fragment: { offset: 'vec2' } }).offset;
    const plantPositions: number[] = [];
    const plantOffsets: Vector2[] = [];
    boxes.addInstances(count, (box, id) => {
      boxes.setColorAt(id, 'white');
      box.position.x = (id % side) - side / 2;
      box.position.z = Math.floor(id / side) - side / 2;
      box.position.y = Math.floor(height(box.position.x / 3, box.position.z / 3) * 20);
      const offset = box.position.y + height(box.position.x, box.position.y) * 2;
      boxes.setUniformAt(id, boxOffset, offset > 10 ? tileOffsets.snow : offset > -5 ? tileOffsets.stone : tileOffsets.grass);
      if (offset <= -5 && random.next() <= 0.1) {
        plantPositions.push(box.position.x, box.position.y + 1, box.position.z);
        const choice = random.next();
        plantOffsets.push(choice > 0.5 ? tileOffsets.plant : choice > 0.25 ? tileOffsets.flower1 : tileOffsets.flower2);
      }
    });
    const plantCount = plantPositions.length / 3 * 4;
    const plants = createMesh(new PlaneGeometry(), tileMaterial(context, map, 0.9), { capacity: Math.max(plantCount, 1) });
    const plantOffset = plants.initUniformsPerInstance({ fragment: { offset: 'vec2' } }).offset;
    plants.addInstances(plantCount, (plant, id) => {
      const base = Math.floor(id / 4) * 3;
      plant.position.set(plantPositions[base], plantPositions[base + 1], plantPositions[base + 2]);
      plant.rotateY(Math.PI / 2 * (id % 4));
      plants.setUniformAt(id, plantOffset, plantOffsets[Math.floor(id / 4)]);
    });
    boxes.computeBVH();
    plants.computeBVH();
    const light = new DirectionalLight('white', 2);
    light.position.set(0.5, 0.866, 0);
    scene.add(boxes, plants, new AmbientLight('white', 0.8), light);
    const ray = new CenterRaycast();
    const white = new Color('white');
    const color = new Color();
    let hit = -1;
    const start = Math.atan2(-30, 30);
    return {
      scene,
      camera,
      update: (_frame, time) => {
        const angle = start + autoRotateAngle(time);
        camera.position.set(30 + Math.sin(angle) * 42.43, 15, -30 + Math.cos(angle) * 42.43);
        camera.lookAt(30, 0, -30);
        camera.updateMatrixWorld();
        hit = ray.cast(boxes, camera);
        if (hit >= 0 && boxes.getColorAt(hit, color).equals(white)) boxes.setColorAt(hit, random.next() * 0xffffff);
      },
      counts: () => [boxes.count, plants.count, hit]
    };
  }
};

const customMaterialTextureArray: ExampleDefinition = {
  name: 'customMaterialTextureArray', reference: false, port: 'partial', antialias: true,
  note: 'NOT PORTABLE: initUniformsPerInstance/setUniform (per-instance texture index) and the custom GLSL ShaderMaterial with the legacy instanced_* chunks. Measured: 1,000 spheres with MeshBasicMaterial(map), static camera',
  create: async (context) => {
    const random = new Random(1000);
    const map = await context.loadTexture(`${context.assets}planks.jpg`);
    const scene = new Scene();
    const camera = new PerspectiveCamera(70, context.width / context.height, 0.1, 2000);
    camera.position.z = 10;
    const mesh = createMesh(new SphereGeometry(0.25, 16, 16), new MeshBasicMaterial({ map }), { capacity: 1000 });
    mesh.addInstances(1000, (instance) => {
      instance.position.set(random.next() - 0.5, random.next() - 0.5, random.next() - 0.5).multiplyScalar(20);
    });
    scene.add(mesh);
    return { scene, camera, update: () => undefined, counts: () => [mesh.count] };
  }
};

const dynamicBVH: ExampleDefinition = {
  name: 'dynamicBVH', reference: false, port: 'full', antialias: true,
  note: '50k octahedrons with entities, BVH (margin 75, getBBoxFromBSphere), all moved with updateMatrixPosition per frame, spot + directional light on the camera (camera added to the scene), center raycast per frame; slow scripted yaw',
  create: async (context) => {
    const count = 50000;
    const random = new Random(count);
    const scene = new Scene();
    const camera = new PerspectiveCamera(70, context.width / context.height, 0.1, 1500);
    camera.position.z = 10;
    const mesh = createMesh(new OctahedronGeometry(1, 2), new MeshLambertMaterial({ flatShading: true }), { capacity: count, entities: true });
    const directions = new Float32Array(count * 3);
    mesh.addInstances(count, (instance, id) => {
      random.direction(tempVector).toArray(directions, id * 3);
      random.direction(instance.position).multiplyScalar(random.range(0.05, 1) * 3000);
      instance.scale.multiplyScalar(random.range(1, 5));
    });
    mesh.computeBVH({ margin: 75, getBBoxFromBSphere: true });
    const dirLight = new DirectionalLight('white', 0.1);
    const spotLight = new SpotLight('white', 3000, 0, Math.PI / 6, 0.5, 1.4);
    camera.add(dirLight, spotLight);
    scene.add(mesh, camera, dirLight.target, spotLight.target);
    const ray = new CenterRaycast();
    const instances = mesh.instances as NonNullable<InstancedMesh2['instances']>;
    let hit = -1;
    return Promise.resolve({
      scene,
      camera,
      update: (_frame, time, delta) => {
        camera.rotation.set(0, time * 0.1, 0);
        camera.updateMatrixWorld();
        camera.getWorldDirection(spotLight.target.position).multiplyScalar(100).add(camera.position);
        camera.getWorldDirection(dirLight.target.position).multiplyScalar(100).add(camera.position);
        const speed = delta * 10;
        for (let i = 0; i < count; i++) {
          const instance = instances[i];
          const position = instance.position;
          position.x += directions[i * 3] * speed;
          position.y += directions[i * 3 + 1] * speed;
          position.z += directions[i * 3 + 2] * speed;
          instance.updateMatrixPosition();
        }
        hit = ray.cast(mesh, camera);
      },
      counts: () => [mesh.count, hit]
    });
  }
};

const fastRaycasting: ExampleDefinition = {
  name: 'fastRaycasting', reference: false, port: 'full', antialias: true,
  note: '150k boxes (random rotation, colors), BVH, auto-rotating camera, center raycast per frame with recoloring (continuousRaycasting); light on the camera (camera added to the scene)',
  create: async (context) => {
    const count = 150000;
    const random = new Random(count);
    const scene = new Scene();
    scene.background = new Color('white');
    const camera = new PerspectiveCamera(70, context.width / context.height, 0.1, 30);
    const mesh = createMesh(new BoxGeometry(0.1, 0.1, 0.1), new MeshLambertMaterial(), { capacity: count });
    mesh.addInstances(count, (instance, id) => {
      instance.position.setFromSphericalCoords(random.range(0.5, 30), random.range(0, Math.PI * 2), random.range(0, Math.PI * 2));
      random.quaternion(instance.quaternion);
      mesh.setColorAt(id, 'white');
    });
    mesh.computeBVH();
    camera.add(new DirectionalLight());
    scene.add(mesh, new AmbientLight(), camera);
    const ray = new CenterRaycast();
    const white = new Color('white');
    const color = new Color();
    let hit = -1;
    return Promise.resolve({
      scene,
      camera,
      update: (_frame, time) => {
        const angle = autoRotateAngle(time);
        camera.position.set(Math.sin(angle) * 3, 0, Math.cos(angle) * 3);
        camera.lookAt(0, 0, 0);
        camera.updateMatrixWorld();
        hit = ray.cast(mesh, camera);
        if (hit >= 0 && mesh.getColorAt(hit, color).equals(white)) mesh.setColorAt(hit, random.next() * 0xffffff);
      },
      counts: () => [mesh.count, hit]
    });
  }
};

const instancedMeshParse: ExampleDefinition = {
  name: 'instancedMeshParse', reference: false, port: 'full', antialias: true,
  note: '8,000 icosahedrons with random colors (MeshBasicMaterial) converted from a three.js InstancedMesh with createInstancedMesh2From at setup (legacy, and new since its Conversion feature landed during this work; the 1 s Mesh-to-IM2 swap of the example is not reproduced), static camera',
  create: async (context) => {
    const amount = 20;
    const count = amount * amount * amount;
    const offset = (amount - 1) / 2;
    const random = new Random(count);
    const scene = new Scene();
    const camera = new PerspectiveCamera(50, context.width / context.height, 0.1, 2000);
    camera.position.z = 1;
    const createFrom = context.lib.createFrom;
    if (createFrom === null) throw new Error('createInstancedMesh2From is missing');
    const source = new InstancedMesh(new IcosahedronGeometry(0.5, 3), new MeshBasicMaterial(), count);
    const matrix = new Matrix4();
    const color = new Color();
    for (let id = 0; id < count; id++) {
      matrix.makeTranslation(offset - Math.floor(id / (amount * amount)), offset - (Math.floor(id / amount) % amount), offset - (id % amount));
      source.setMatrixAt(id, matrix);
      source.setColorAt(id, color.setHex(random.next() * 0xffffff));
    }
    const mesh = createFrom(source);
    scene.add(mesh);
    return Promise.resolve({ scene, camera, update: () => undefined, counts: () => [mesh.count] });
  }
};

export const horseUrl = 'https://threejs.org/examples/models/gltf/Horse.glb';

/** Scene, lights and camera path of the morph example, shared with the three.js reference. */
export function morphStage(context: SceneContext): { scene: Scene; camera: PerspectiveCamera; moveCamera: (time: number) => void } {
  const camera = new PerspectiveCamera(50, context.width / context.height, 10, 20000);
  const scene = new Scene();
  scene.background = new Color(0x99ddff);
  scene.fog = new Fog(0x99ddff, 5000, 10000);
  const light = new DirectionalLight(0xffffff, 1);
  light.position.set(200, 1000, 50);
  const ground = new Mesh(new PlaneGeometry(1000000, 1000000), new MeshStandardMaterial({ color: 0x669933 }));
  ground.rotation.x = -Math.PI / 2;
  scene.add(light, new HemisphereLight(0x99ddff, 0x669933, 1 / 3), ground);
  return {
    scene,
    camera,
    moveCamera: (time) => {
      camera.position.set(Math.sin(time / 10) * 3000, 1500 + 1000 * Math.cos(time / 5), Math.cos(time / 10) * 3000);
      camera.lookAt(0, 0, 0);
    }
  };
}

const morph: ExampleDefinition = {
  name: 'morph', reference: false, port: 'full', antialias: true,
  note: '1,024 horses (Horse.glb), setMorphAt of every instance per frame from one AnimationMixer, scripted camera of the example',
  create: async (context) => {
    const count = 1024;
    const random = new Random(count);
    const offsets = new Float32Array(count);
    for (let i = 0; i < count; i++) offsets[i] = random.range(0, 3);
    const { scene, camera, moveCamera } = morphStage(context);
    const gltf = await new GLTFLoader().loadAsync(horseUrl);
    const dummy = gltf.scene.children[0] as Mesh;
    const horses = createMesh(dummy.geometry, dummy.material, { capacity: count });
    horses.addInstances(count, (instance, id) => {
      instance.position.set(random.range(-5000, 5000), 0, random.range(-5000, 5000));
      horses.setColorAt(id, `hsl(${random.range(0, 360)}, 50%, 66%)`);
    });
    const mixer = new AnimationMixer(gltf.scene);
    mixer.clipAction(gltf.animations[0]).play();
    scene.add(horses);
    return {
      scene,
      camera,
      update: (_frame, time) => {
        const t = time * 2;
        moveCamera(t);
        for (let i = 0; i < count; i++) {
          mixer.setTime(t + offsets[i]);
          horses.setMorphAt(i, dummy);
        }
      },
      counts: () => [horses.count]
    };
  }
};

export function multimaterialMaterials(): Material[] {
  return [new MeshBasicMaterial({ color: 'red' }), new MeshNormalMaterial(), new MeshNormalMaterial(), new MeshNormalMaterial(), new MeshNormalMaterial(), new MeshNormalMaterial()];
}

export function orbitCamera(camera: PerspectiveCamera, time: number): void {
  const angle = time * 0.2;
  camera.position.set(Math.sin(angle) * 10, 0, Math.cos(angle) * 10);
  camera.lookAt(0, 0, 0);
}

const multimaterial: ExampleDefinition = {
  name: 'multimaterial', reference: false, port: 'full', antialias: true,
  note: '100k boxes with 6 group materials on a spherical shell (r 20-1020); slow scripted orbit (r 10) instead of idle OrbitControls',
  create: async (context) => {
    const count = 100000;
    const random = new Random(count);
    const scene = new Scene();
    const camera = new PerspectiveCamera(50, context.width / context.height, 0.1, 2000);
    const boxes = createMesh(new BoxGeometry(), multimaterialMaterials(), { capacity: count });
    boxes.addInstances(count, (instance) => {
      random.direction(instance.position).multiplyScalar(random.next() * 1000 + 20);
    });
    scene.add(boxes);
    return Promise.resolve({
      scene,
      camera,
      update: (_frame, time) => {
        orbitCamera(camera, time);
      },
      counts: () => [boxes.count]
    });
  }
};

function mergeGroup(group: Object3D): { geometry: BufferGeometry; materials: Material[] } {
  const geometries: BufferGeometry[] = [];
  const materials: Material[] = [];
  const children = group.children;
  for (let i = 0, l = children.length; i < l; i++) {
    const child = children[i] as Mesh<BufferGeometry, Material>;
    geometries.push(child.geometry);
    materials.push(child.material);
  }
  return { geometry: mergeGeometries(geometries, true), materials };
}

const multimaterialTree: ExampleDefinition = {
  name: 'multimaterial_tree', reference: false, port: 'full', antialias: true,
  note: '2,000 pines (pine.glb, merged groups, 1 distance LOD from pine_low.glb), BVH, textured ground without three-hex-tiling; scripted orbit with varying distance',
  create: async (context) => {
    const count = 2000;
    const random = new Random(count);
    const scene = new Scene();
    scene.background = new Color('skyblue');
    const camera = new PerspectiveCamera(50, context.width / context.height, 0.1, 2000);
    scene.add(new AmbientLight(), new DirectionalLight('white', 3));
    const pine = mergeGroup((await loadGLTF(`${context.assets}pine.glb`)).children[0]);
    const lowGroup = (await loadGLTF(`${context.assets}pine_low.glb`)).children[0];
    const low = mergeGroup(lowGroup);
    low.geometry.scale(lowGroup.scale.x, lowGroup.scale.y, lowGroup.scale.z);
    low.geometry.rotateX(lowGroup.rotation.x);
    low.geometry.rotateY(lowGroup.rotation.y);
    low.geometry.rotateZ(lowGroup.rotation.z);
    low.geometry.translate(lowGroup.position.x, lowGroup.position.y, lowGroup.position.z);
    const trees = createMesh(pine.geometry, pine.materials, { capacity: count });
    trees.addLOD(low.geometry, low.materials, 10);
    trees.addInstances(count, (instance) => {
      instance.position.x = random.next() * 400 - 200;
      instance.position.z = random.next() * 400 - 200;
    });
    trees.computeBVH();
    scene.add(trees);
    const normalMap = await context.loadTexture(`${context.assets}grass_normal.jpg`);
    const map = await context.loadTexture(`${context.assets}grass.jpg`);
    for (const texture of [normalMap, map]) {
      texture.wrapS = RepeatWrapping;
      texture.wrapT = RepeatWrapping;
      texture.repeat.set(500, 500);
    }
    const ground = new Mesh(new PlaneGeometry(1000, 1000, 10, 10), new MeshStandardMaterial({ color: 0xbbbbbb, map, normalMap }));
    ground.rotateX(-Math.PI / 2);
    scene.add(ground);
    const levels = levelObjects(trees);
    return {
      scene,
      camera,
      update: (_frame, time) => {
        const angle = time * 0.2;
        const radius = 10 + 25 * (1 - Math.cos(time * 0.3));
        camera.position.set(Math.sin(angle) * radius, 2 + radius * 0.2, Math.cos(angle) * radius);
        camera.lookAt(0, 0, 0);
      },
      counts: () => counts(levels)
    };
  }
};

const overrideMaterial: ExampleDefinition = {
  name: 'overrideMaterial', reference: false, port: 'full', antialias: true,
  note: '3 small meshes (frustumCulled false) + 3 Mesh; every 60 frames toggles scene.overrideMaterial and adds one colored instance to each mesh (setInterval 1 s); renders every frame (no smart rendering)',
  create: async (context) => {
    const random = new Random(9);
    const scene = new Scene();
    const camera = new PerspectiveCamera(50, context.width / context.height, 0.1, 2000);
    camera.position.z = 10;
    const material = new MeshLambertMaterial({ emissive: 0x009900 });
    const material2 = new MeshLambertMaterial({ emissive: 0x000099 });
    const boxes = createMesh(new BoxGeometry(), material, { capacity: 1 });
    const boxes2 = createMesh(new BoxGeometry(), material2, { capacity: 1000 });
    const boxes3 = createMesh(new BoxGeometry(), material2, { capacity: 1000 });
    const meshes = [boxes, boxes2, boxes3];
    const rows = [1.5, 0, -1.5];
    const initial = [1, 3, 5];
    for (let m = 0; m < 3; m++) {
      meshes[m].addInstances(initial[m], (instance, id) => {
        instance.position.set(id - 5, rows[m], 0);
      });
      meshes[m].frustumCulled = false;
    }
    const box = new Mesh(new BoxGeometry(), material).translateX(-7).translateY(1.5);
    const box2 = new Mesh(new BoxGeometry(), material2).translateX(-7);
    const box3 = new Mesh(new BoxGeometry(), material2).translateX(-7).translateY(-1.5);
    const override = new MeshStandardMaterial();
    scene.add(box, boxes, box2, boxes2, boxes3, box3, new AmbientLight());
    return Promise.resolve({
      scene,
      camera,
      update: (frame) => {
        if (frame === 0 || frame % 60 !== 0) return;
        scene.overrideMaterial = scene.overrideMaterial === override ? null : override;
        for (let m = 0; m < 3; m++) {
          meshes[m].addInstances(1, (instance, id) => {
            instance.position.set(id - 5, rows[m], 0);
            meshes[m].setColorAt(id, random.next() * 0xffffff);
          });
        }
      },
      counts: () => counts(meshes)
    });
  }
};

function orthographicWidth(context: SceneContext, width: number): OrthographicCamera {
  const halfHeight = width / 2 * context.height / context.width;
  const camera = new OrthographicCamera(-width / 2, width / 2, halfHeight, -halfHeight, 0.1, 2000);
  camera.position.z = 10;
  return camera;
}

const removeInstance: ExampleDefinition = {
  name: 'remove-instance', reference: false, port: 'full', antialias: true,
  note: '5 boxes with entities; removes IDs 1 and 2 at frames 30 and 60 (warmup); static afterwards',
  create: async (context) => {
    const scene = new Scene();
    scene.background = new Color('skyblue');
    const camera = orthographicWidth(context, 5);
    const boxes = createMesh(new BoxGeometry(), new MeshBasicMaterial(), { capacity: 5, entities: true });
    boxes.addInstances(5, (instance, id) => instance.position.setX(id));
    scene.add(boxes);
    return Promise.resolve({
      scene,
      camera,
      update: (frame) => {
        if (frame === 30) boxes.removeInstances(1);
        if (frame === 60) boxes.removeInstances(2);
      },
      counts: () => [boxes.count]
    });
  }
};

const removeInstances: ExampleDefinition = {
  name: 'remove-instances', reference: false, port: 'full', antialias: true,
  note: '100 boxes with BVH; the example\'s remove 10 / add 5 / remove 10 / add 5 sequence repeated every 15 frames for the whole run',
  create: async (context) => {
    const scene = new Scene();
    scene.background = new Color('skyblue');
    const camera = orthographicWidth(context, 110);
    const boxes = createMesh(new BoxGeometry(), new MeshBasicMaterial(), { capacity: 100 });
    boxes.addInstances(100, (instance, id) => instance.position.setX(id - 50));
    boxes.computeBVH();
    scene.add(boxes);
    const add = (instance: { position: Vector3 }, id: number): void => {
      instance.position.set(id - 50, 10, 0);
    };
    return Promise.resolve({
      scene,
      camera,
      update: (frame) => {
        if (frame === 0 || frame % 15 !== 0) return;
        const phase = (frame / 15) % 4;
        if (phase === 0) boxes.removeInstances(1, 2, 3, 4, 5, 6, 7, 8, 9, 10);
        else if (phase === 2) boxes.removeInstances(20, 21, 22, 23, 24, 25, 26, 27, 28, 29);
        else boxes.addInstances(5, add);
      },
      counts: () => [boxes.count]
    });
  }
};

const shadowLOD: ExampleDefinition = {
  name: 'shadowLOD', reference: false, port: 'full', antialias: true,
  note: '200k boxes, 6 group materials, 1 distance LOD, 3 shadow LODs, BVH, directional shadow 2048; auto-rotating camera at distance 100',
  create: async (context) => {
    const count = 200000;
    const random = new Random(count);
    context.renderer.shadowMap.enabled = true;
    const scene = new Scene();
    scene.background = new Color(0xd3d3d3);
    const camera = new PerspectiveCamera(50, context.width / context.height, 0.1, 2000);
    const mesh = createMesh(new BoxGeometry(), multimaterialMaterials(), { capacity: count });
    mesh.castShadow = true;
    mesh.addLOD(new SphereGeometry(1, 8, 4), new MeshPhongMaterial({ color: 0x00e6e6 }), 100);
    mesh.addShadowLOD(new BoxGeometry(2, 2, 2));
    mesh.addShadowLOD(new TorusKnotGeometry(0.8, 0.2, 32, 8), 80);
    mesh.addShadowLOD(new TorusGeometry(0.8, 0.2, 32, 8), 110);
    mesh.addInstances(count, (instance) => {
      instance.position.setX(random.next() * 3000 - 1500).setZ(random.next() * 3000 - 1500);
    });
    mesh.computeBVH();
    const ground = new Mesh(new PlaneGeometry(3000, 3000, 10, 10), new MeshPhongMaterial());
    ground.receiveShadow = true;
    ground.translateY(-1);
    ground.rotateX(-Math.PI / 2);
    const light = new DirectionalLight();
    light.castShadow = true;
    light.shadow.mapSize.set(2048, 2048);
    light.shadow.camera.left = -100;
    light.shadow.camera.right = 100;
    light.shadow.camera.top = 100;
    light.shadow.camera.bottom = -100;
    light.shadow.camera.updateProjectionMatrix();
    light.position.set(0, 30, 50);
    scene.add(mesh, ground, new AmbientLight(), light);
    const levels = levelObjects(mesh);
    const elevation = Math.asin(1 / Math.sqrt(3));
    return Promise.resolve({
      scene,
      camera,
      update: (_frame, time) => {
        const angle = Math.PI / 4 + autoRotateAngle(time);
        const horizontal = 100 * Math.cos(elevation);
        camera.position.set(Math.sin(angle) * horizontal, 100 * Math.sin(elevation), Math.cos(angle) * horizontal);
        camera.lookAt(0, 0, 0);
      },
      counts: () => counts(levels)
    });
  }
};

const excludedBones: ReadonlySet<string> = new Set([
  'mixamorigLeftHand', 'mixamorigLeftHandThumb1', 'mixamorigLeftHandThumb2', 'mixamorigLeftHandThumb3',
  'mixamorigLeftHandIndex1', 'mixamorigLeftHandIndex2', 'mixamorigLeftHandIndex3',
  'mixamorigLeftHandMiddle1', 'mixamorigLeftHandMiddle2', 'mixamorigLeftHandMiddle3',
  'mixamorigLeftHandRing1', 'mixamorigLeftHandRing2', 'mixamorigLeftHandRing3',
  'mixamorigLeftHandPinky1', 'mixamorigLeftHandPinky2', 'mixamorigLeftHandPinky3',
  'mixamorigRightHand', 'mixamorigRightHandThumb1', 'mixamorigRightHandThumb2', 'mixamorigRightHandThumb3',
  'mixamorigRightHandIndex1', 'mixamorigRightHandIndex2', 'mixamorigRightHandIndex3',
  'mixamorigRightHandMiddle1', 'mixamorigRightHandMiddle2', 'mixamorigRightHandMiddle3',
  'mixamorigRightHandRing1', 'mixamorigRightHandRing2', 'mixamorigRightHandRing3',
  'mixamorigRightHandPinky1', 'mixamorigRightHandPinky2', 'mixamorigRightHandPinky3',
  'mixamorigLeftFoot', 'mixamorigLeftToeBase', 'mixamorigRightFoot', 'mixamorigRightToeBase'
]);

const skeleton: ExampleDefinition = {
  name: 'skeleton', reference: false, port: 'full', antialias: true,
  note: '5,000 soldiers (Soldier.glb), 4 meshoptimizer LODs, poses captured in onFrustumEnter at 5-60 updates/s by camera distance (full clip at level 0, clip without hands/feet with excluded bones beyond). Built with the constructor + initSkeleton on both sides (legacy example uses createInstancedMesh2From, missing in the new library); two mixers instead of the legacy binding swap; legacy draws inside the scaled armature, new at the scene root with the armature rotation applied to the same instance offsets (detached bind semantics); LOD distances in the mesh space on legacy (x 1/scale) and world space on new; the new library culls with computeSkinBoundingBoxFromClips bounds, legacy with bind-pose bounds',
  create: async (context) => {
    const count = 5000;
    const gltf = await new GLTFLoader().loadAsync('https://threejs.org/examples/models/gltf/Soldier.glb');
    const root = gltf.scene;
    const group = root.children[0];
    const soldierScale = group.scale.x;
    const source = group.children[0] as SkinnedMesh<BufferGeometry, MeshStandardMaterial>;
    group.children[1].visible = false;
    source.removeFromParent();
    const clip = gltf.animations[1];
    const tracks = [];
    for (let i = 0, l = clip.tracks.length; i < l; i++) {
      if (!excludedBones.has(clip.tracks[i].name.split('.')[0])) tracks.push(clip.tracks[i]);
    }
    const reducedClip = new AnimationClip(`${clip.name}-reduced`, clip.duration, tracks);
    const mixer = new AnimationMixer(root);
    const action = mixer.clipAction(clip).play();
    const reducedMixer = new AnimationMixer(root);
    const reducedAction = reducedMixer.clipAction(reducedClip).play();
    const duration = clip.duration;
    const geometry = source.geometry;
    const material = source.material;
    const soldiers = createMesh(await createSimplifiedGeometry(geometry, { ratio: 0.1, error: 1, lockBorder: true }), material, { capacity: count });
    const legacy = context.lib.legacy;
    const armature = new Quaternion().multiplyQuaternions(group.quaternion, source.quaternion);
    if (legacy) {
      soldiers.position.copy(source.position);
      soldiers.quaternion.copy(source.quaternion);
      soldiers.scale.copy(source.scale);
      group.add(soldiers);
    }
    const levelScale = legacy ? 1 / soldierScale : 1;
    const meshScale = legacy ? soldierScale : 1;
    soldiers.addLOD(await createSimplifiedGeometry(geometry, { ratio: 0.07, error: 1 }), material, 10 * levelScale);
    soldiers.addLOD(await createSimplifiedGeometry(geometry, { ratio: 0.05, error: 1 }), material, 30 * levelScale);
    soldiers.addLOD(await createSimplifiedGeometry(geometry, { ratio: 0.03, error: 1 }), material, 50 * levelScale);
    soldiers.addLOD(await createSimplifiedGeometry(geometry, { ratio: 0.02, error: 1, prune: true }), material, 70 * levelScale);
    if (legacy) {
      soldiers.initSkeleton(source.skeleton, true);
    } else {
      soldiers.initSkeleton(source.skeleton, true, source.bindMatrix);
    }
    const random = new Random(1);
    const positions = new Float32Array(count * 3);
    const times = new Float32Array(count);
    const offsets = new Float32Array(count);
    const speeds = new Float32Array(count);
    soldiers.addInstances(count, (instance, id) => {
      instance.position.set(random.range(-50, 50), random.range(-100, 100), 0);
      if (legacy) instance.position.divideScalar(soldierScale);
      else instance.position.applyQuaternion(armature);
      instance.position.toArray(positions, id * 3);
      soldiers.setColorAt(id, `hsl(${random.range(0, 360)}, 50%, 75%)`);
      offsets[id] = random.range(0, 5);
      speeds[id] = random.range(1, 1.5);
    });
    const scene = new Scene();
    scene.background = new Color(0x99ddff);
    const ground = new Mesh(new PlaneGeometry(200, 200), new MeshStandardMaterial({ color: 0x082000 }));
    ground.rotation.x = -Math.PI / 2;
    scene.add(new HemisphereLight(0x99ddff, 0x669933, 5), new DirectionalLight('white', 5), root, ground);
    if (!legacy) scene.add(soldiers);
    scene.fog = new Fog(0x99ddff, 90, 100);
    scene.updateMatrixWorld(true);
    if (!legacy) soldiers.computeSkinBoundingBoxFromClips([clip], 30);

    const camera = new PerspectiveCamera(50, context.width / context.height, 0.1, 100);
    const cameraLocal = new Vector3();
    const inverse = new Matrix4();
    let delta = 0;
    let elapsed = 0;
    let updates = 0;
    const capture = (id: number, level: number): void => {
      const time = (elapsed * speeds[id] + offsets[id]) % duration;
      updates++;
      if (level === 0) {
        action.time = time;
        mixer.update(0);
        soldiers.setBonesAt(id);
      } else {
        reducedAction.time = time;
        reducedMixer.update(0);
        soldiers.setBonesAt(id, true, excludedBones);
      }
    };
    for (let id = 0; id < count; id++) capture(id, 0);
    soldiers.onFrustumEnter = (id, _camera, _cameraLOD, level = 0) => {
      const dx = positions[id * 3] - cameraLocal.x;
      const dy = positions[id * 3 + 1] - cameraLocal.y;
      const dz = positions[id * 3 + 2] - cameraLocal.z;
      const distance = Math.sqrt(dx * dx + dy * dy + dz * dz) * meshScale;
      const interval = 1 / Math.min(60, Math.max(5, 70 - distance));
      let time = times[id] + delta;
      if (time >= interval) {
        time %= interval;
        capture(id, level);
      }
      times[id] = time;
      return true;
    };
    const levels = levelObjects(soldiers);
    return {
      scene,
      camera,
      update: (_frame, time, frameDelta) => {
        delta = frameDelta;
        elapsed = time;
        updates = 0;
        const t = time * 2 + 30;
        camera.position.set(Math.sin(t / 10) * 15, 3 + Math.cos(t / 5), Math.cos(t / 10) * 15);
        camera.lookAt(0, 0, 0);
        camera.updateMatrixWorld();
        soldiers.updateWorldMatrix(true, false);
        inverse.copy(soldiers.matrixWorld).invert();
        cameraLocal.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(inverse);
      },
      counts: () => {
        const result = counts(levels);
        result.push(updates);
        return result;
      }
    };
  }
};

function sortingScene(context: SceneContext, radix: boolean): BenchScene {
  const count = 20000;
  const random = new Random(count);
  const scene = new Scene();
  scene.background = new Color('white');
  const camera = new PerspectiveCamera(50, context.width / context.height, 0.1, 2000);
  const material = new MeshNormalMaterial({ transparent: true, opacity: 0.5, depthWrite: false });
  const mesh = createMesh(new SphereGeometry(1, 16, 8), material, { capacity: count, entities: true });
  mesh.addInstances(count, (instance) => {
    instance.position.set(random.next(), random.next(), random.next()).multiplyScalar(100).subScalar(50);
  });
  mesh.sortObjects = true;
  const createRadixSort = context.lib.createRadixSort;
  if (radix && createRadixSort !== null) Reflect.set(mesh, 'customSort', createRadixSort(mesh));
  scene.add(mesh);
  return {
    scene,
    camera,
    update: (_frame, time) => {
      const angle = autoRotateAngle(time);
      camera.position.set(Math.sin(angle) * 10, 0, Math.cos(angle) * 10);
      camera.lookAt(0, 0, 0);
    },
    counts: () => [mesh.count]
  };
}

const sorting: ExampleDefinition = {
  name: 'sorting', reference: false, port: 'full', antialias: true,
  note: '20k transparent spheres sorted back to front each frame; legacy with the example\'s customSort = createRadixSort, new with its built-in sort (no customSort/createRadixSort API); auto-rotating camera',
  create: async (context) => Promise.resolve(sortingScene(context, true))
};

const sortingDefault: ExampleDefinition = {
  name: 'sorting (legacy default sort)', reference: false, port: 'full', antialias: true,
  note: 'variant of sorting: legacy with customSort = null (Array.prototype.sort), new unchanged',
  create: async (context) => Promise.resolve(sortingScene(context, false))
};

const trees: ExampleDefinition = {
  name: 'trees', reference: false, port: 'full', antialias: true,
  note: '1,000,000 trees (tree.glb), 1 LOD (box at 1000, beyond camera.far 1000 as in the example), 2 shadow LODs, BVH, PCF 2048 shadow (PCFSoftShadowMap is deprecated in r186 and maps to PCF) following the camera, ACES tone mapping, animated fog/sun; Sky omitted (its ShaderMaterial does not run on WebGPURenderer; background = fog color); scripted pan at height 40',
  create: async (context) => {
    const count = 1000000;
    const random = new Random(count);
    const renderer = context.renderer;
    renderer.toneMapping = ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.5;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFShadowMap;
    const camera = new PerspectiveCamera(50, context.width / context.height, 0.1, 1000);
    const scene = new Scene();
    const tree = (await loadGLTF(`${context.assets}tree.glb`)).children[0] as Mesh<BufferGeometry, MeshStandardMaterial>;
    const mesh = createMesh(tree.geometry, tree.material, { capacity: count });
    mesh.castShadow = true;
    mesh.addLOD(new BoxGeometry(100, 1000, 100), new MeshLambertMaterial({ color: 'darkgreen' }), 1000);
    mesh.addShadowLOD(mesh.geometry);
    mesh.addShadowLOD(new BoxGeometry(100, 1000, 100), 200);
    mesh.addInstances(count, (instance) => {
      instance.position.setX(random.next() * 20000 - 10000).setZ(random.next() * 20000 - 10000);
      instance.scale.setScalar(random.next() * 0.01 + 0.01);
      instance.rotateY(random.next() * Math.PI * 2).rotateZ(random.next() * 0.3 - 0.15);
    });
    mesh.computeBVH();
    const ground = new Mesh(new PlaneGeometry(20000, 20000, 10, 10), new MeshLambertMaterial({ color: 0x004622 }));
    ground.receiveShadow = true;
    ground.rotateX(-Math.PI / 2);
    const fog = new FogExp2('white', 0.0004);
    scene.fog = fog;
    const background = new Color();
    scene.background = background;
    const light = new DirectionalLight();
    light.castShadow = true;
    light.shadow.mapSize.set(2048, 2048);
    light.shadow.camera.left = -200;
    light.shadow.camera.right = 200;
    light.shadow.camera.top = 200;
    light.shadow.camera.bottom = -200;
    light.shadow.camera.far = 2000;
    light.shadow.camera.updateProjectionMatrix();
    scene.add(mesh, ground, new AmbientLight(), light, light.target);
    const sun = new Vector3();
    const offset = new Vector3();
    const target = new Vector3();
    const levels = levelObjects(mesh);
    return {
      scene,
      camera,
      update: (_frame, time) => {
        sun.setFromSphericalCoords(1, Math.PI / -1.9 + time * 0.02, Math.PI / 1.4);
        fog.color.setHSL(0, 0, sun.y);
        background.copy(fog.color);
        target.set(-25 + 30 * time, 10, 10);
        const angle = time * 0.1;
        camera.position.set(target.x + Math.sin(angle) * 60, 50, target.z + Math.cos(angle) * 60);
        camera.lookAt(target);
        light.intensity = sun.y > 0.05 ? 10 : Math.max(0, (sun.y / 0.05) * 10);
        offset.copy(sun).multiplyScalar(1000);
        light.position.copy(camera.position).add(offset);
        light.target.position.copy(camera.position).sub(offset);
      },
      counts: () => counts(levels)
    };
  }
};

const tween: ExampleDefinition = {
  name: 'tween', reference: false, port: 'full', antialias: true,
  note: '20 planes with entities and Euler; the @three.ez/main Tween (5 s yoyo of rotation, position and color) replaced by a cosine yoyo applied to every entity per frame (updateMatrix + color)',
  create: async (context) => {
    const count = 20;
    const scene = new Scene();
    const camera = new PerspectiveCamera(50, context.width / context.height, 0.1, 2000);
    camera.position.z = 2;
    const planes = createMesh(new PlaneGeometry(), new MeshBasicMaterial(), { capacity: count, entities: true, euler: true });
    planes.addInstances(count, (instance, id) => {
      instance.scale.multiplyScalar(1 - id * 0.05);
      planes.setColorAt(id, id % 2 === 0 ? 'red' : 'blue');
    });
    scene.add(planes);
    const starts = [new Color('red'), new Color('blue')];
    const ends = [new Color('yellow'), new Color('violet')];
    const color = new Color();
    const instances = planes.instances as NonNullable<InstancedMesh2['instances']>;
    return Promise.resolve({
      scene,
      camera,
      update: (_frame, time) => {
        const phase = (time / 5) % 2;
        const progress = phase < 1 ? phase : 2 - phase;
        const k = 0.5 - 0.5 * Math.cos(Math.PI * progress);
        for (let id = 0; id < count; id++) {
          const instance = instances[id];
          (instance.rotation as Euler).z = (Math.PI / 2) * id * k;
          instance.position.z = 0.1 * id * k;
          planes.setColorAt(id, color.lerpColors(starts[id % 2], ends[id % 2], k));
          instance.updateMatrix();
        }
      },
      counts: () => [planes.count]
    });
  }
};

const uniforms: ExampleDefinition = {
  name: 'uniforms', reference: false, port: 'partial', antialias: true,
  note: 'Per-instance metalness, roughness and emissive (initUniformsPerInstance/setUniform) on 50 torus knots (MeshStandardMaterial) with entities rotated by updateInstances per frame; HDR environment replaced by ambient + directional light',
  create: async (context) => {
    const count = 50;
    const random = new Random(count);
    const scene = new Scene();
    const camera = new PerspectiveCamera(50, context.width / context.height, 0.1, 2000);
    camera.position.z = 50;
    const mesh = createMesh(new TorusKnotGeometry(1, 0.4, 128, 32), new MeshStandardMaterial(), { capacity: count, entities: true });
    const { metalness, roughness, emissive } = mesh.initUniformsPerInstance({ fragment: { metalness: 'float', roughness: 'float', emissive: 'vec3' } });
    mesh.addInstances(count, (instance) => {
      instance.position.set(random.next(), random.next(), random.next()).multiplyScalar(20).subScalar(10);
      random.quaternion(instance.quaternion);
      instance.setUniform(metalness, random.next());
      instance.setUniform(roughness, random.next());
      instance.setUniform(emissive, new Color(random.next() * 0xffffff));
    });
    const light = new DirectionalLight('white', 2);
    light.position.set(1, 2, 3);
    scene.add(mesh, new AmbientLight('white', 0.5), light);
    let step = 0;
    const rotate = (instance: { rotateX(angle: number): unknown }): void => {
      instance.rotateX(step);
    };
    return Promise.resolve({
      scene,
      camera,
      update: (_frame, _time, delta) => {
        step = delta;
        mesh.updateInstances(rotate);
      },
      counts: () => [mesh.count]
    });
  }
};

export const libraryExamples: readonly ExampleDefinition[] = [
  lod, lodOrtho, createEntities, customMaterial, customMaterialTextureArray, dynamicBVH, fastRaycasting, instancedMeshParse, morph, multimaterial,
  multimaterialTree, overrideMaterial, removeInstance, removeInstances, shadowLOD, skeleton, sorting, sortingDefault, trees, tween, uniforms
];
