import type { Intersection, Material, MeshLambertMaterialParameters, Texture, WebGLProgramParametersWithUniforms } from 'three';
import {
  AmbientLight, BoxGeometry, Color, DirectionalLight, MeshLambertMaterial, NearestFilter, NearestMipMapLinearFilter, PerspectiveCamera, PlaneGeometry, Raycaster, Scene,
  TextureLoader, Vector2
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { MeshLambertNodeMaterial } from 'three/webgpu';
import { texture, uniform, uv } from 'three/tsl';
import { InstancedMesh2, instancedUniform } from '../../src/index.js';
import { runExample } from '../shared/example.js';
import { legacyAssets } from '../shared/legacy.js';
import { Random } from '../shared/random.js';

const side = 256;
const count = side ** 2;
const tile = 32;

/** Classic WebGL: the legacy atlas material, whose `offset` uniform the per-instance uniform shadows. */
class TileLambertMaterial extends MeshLambertMaterial {
  public constructor(private readonly _tileSize: Vector2, parameters: MeshLambertMaterialParameters) {
    super(parameters);
  }

  public override onBeforeCompile(parameters: WebGLProgramParametersWithUniforms): void {
    parameters.uniforms['tileSize'] = { value: this._tileSize };
    parameters.fragmentShader = parameters.fragmentShader
      .replace('void main() {', 'uniform vec2 offset;\nuniform vec2 tileSize;\nvoid main() {')
      .replace('#include <map_fragment>', 'diffuseColor *= texture2D( map, vMapUv * tileSize + offset * tileSize );');
  }
}

/** Node renderers: the same tile lookup in TSL, reading the per-instance `offset` with `instancedUniform`. */
function tileNodeMaterial(map: Texture, tileSize: Vector2, alphaTest: number): MeshLambertNodeMaterial {
  const material = new MeshLambertNodeMaterial({ alphaTest });
  material.colorNode = texture(map, uv().add(instancedUniform('offset', 'vec2')).mul(uniform(tileSize)));
  return material;
}

/** Smooth deterministic height field (the legacy example used simplex-noise, not a dependency here). */
function height(x: number, z: number): number {
  return 0.5 * Math.sin(x / 23.7) * Math.cos(z / 31.3) + 0.3 * Math.sin((x + z) / 17.1) + 0.2 * Math.cos((x - z) / 41.9);
}

const offsets = {
  grass: new Vector2(0, 15), stone: new Vector2(1, 15), snow: new Vector2(2, 11), plant: new Vector2(14, 10), flower1: new Vector2(12, 15), flower2: new Vector2(13, 15)
};

runExample(async ({ backend, canvas, gui }) => {
  const random = new Random(1);
  const map = await new TextureLoader().loadAsync(`${legacyAssets}texture.png`);
  map.magFilter = NearestFilter;
  map.minFilter = NearestMipMapLinearFilter;
  const image = map.image as { width: number; height: number };
  const tileSize = new Vector2(tile / image.width, tile / image.height);
  const material = (alphaTest: number): Material => backend === 'webgl'
    ? new TileLambertMaterial(tileSize, { map, alphaTest })
    : tileNodeMaterial(map, tileSize, alphaTest);

  const scene = new Scene();
  scene.background = new Color(0xbdddf1);
  const camera = new PerspectiveCamera(50, 1, 0.1, 1000);
  camera.position.set(0, 15, 0);

  const boxes = new InstancedMesh2(new BoxGeometry(), material(0), { capacity: count });
  const { offset } = boxes.initUniformsPerInstance({ fragment: { offset: 'vec2' } });
  const plantPositions: number[] = [];
  const plantOffsets: Vector2[] = [];
  boxes.addInstances(count, (box, id) => {
    boxes.setColorAt(id, 'white');
    box.position.x = (id % side) - side / 2;
    box.position.z = Math.floor(id / side) - side / 2;
    box.position.y = Math.floor(height(box.position.x / 3, box.position.z / 3) * 20);
    const noise = box.position.y + height(box.position.x, box.position.y) * 2;
    const boxOffset = noise > 10 ? offsets.snow : noise > -5 ? offsets.stone : offsets.grass;
    boxes.setUniformAt(id, offset, boxOffset);
    if (boxOffset === offsets.grass && random.next() <= 0.1) {
      plantPositions.push(box.position.x, box.position.y + 1, box.position.z);
      const choice = random.next();
      plantOffsets.push(choice > 0.5 ? offsets.plant : choice > 0.25 ? offsets.flower1 : offsets.flower2);
    }
  });

  const plantCount = plantOffsets.length * 4;
  const plants = new InstancedMesh2(new PlaneGeometry(), material(0.9), { capacity: plantCount });
  const plantOffset = plants.initUniformsPerInstance({ fragment: { offset: 'vec2' } }).offset;
  plants.addInstances(plantCount, (plant, id) => {
    const base = Math.floor(id / 4) * 3;
    plant.position.set(plantPositions[base], plantPositions[base + 1], plantPositions[base + 2]);
    plant.rotateY(Math.PI / 2 * (id % 4));
    plant.setUniform(plantOffset, plantOffsets[Math.floor(id / 4)]);
  });

  boxes.computeBVH();
  plants.computeBVH();

  const light = new DirectionalLight('white', 2);
  light.position.set(0.5, 0.866, 0);
  scene.add(boxes, plants, new AmbientLight('white', 0.8), light);

  const controls = new OrbitControls(camera, canvas);
  controls.target.set(30, 0, -30);
  controls.autoRotate = true;

  // The legacy example recolored the hovered box: raycast the pointer every frame through the BVH.
  const raycaster = new Raycaster();
  const pointer = new Vector2(2, 2);
  const hits: Intersection[] = [];
  const white = new Color('white');
  const color = new Color();
  canvas.addEventListener('pointermove', (event) => {
    pointer.set(event.clientX / canvas.clientWidth * 2 - 1, -(event.clientY / canvas.clientHeight) * 2 + 1);
  });

  gui.add(controls, 'autoRotate');
  gui.add(plants, 'count').name('plants drawn').disable().listen();

  return {
    scene,
    camera,
    update: () => {
      controls.update();
      raycaster.setFromCamera(pointer, camera);
      hits.length = 0;
      raycaster.intersectObject(boxes, false, hits);
      const id = hits.length > 0 ? hits[0].instanceId ?? -1 : -1;
      if (id >= 0 && boxes.getColorAt(id, color).equals(white)) boxes.setColorAt(id, random.next() * 0xffffff);
    }
  };
});
