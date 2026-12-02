import type { BufferGeometry, Camera, IUniform, Object3D, WebGLProgramParametersWithUniforms } from 'three';
import {
  AmbientLight, Color, DataTexture, DirectionalLight, Material, Matrix3, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, MeshStandardMaterial, OrthographicCamera, PerspectiveCamera,
  PlaneGeometry, Scene, ShaderMaterial, SphereGeometry, Vector2, Vector3, Vector4, WebGLRenderer, WebGLRenderTarget, getConsoleFunction, setConsoleFunction
} from 'three';
import type { Node } from 'three/webgpu';
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial, WebGPURenderer } from 'three/webgpu';
import { float, materialReference, positionLocal, uniform, varying, vec3, vec4 } from 'three/tsl';
import { InstancedMesh2, instancedUniform, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';
import type { InstanceUniformLocation, InstanceUniformStages, InstanceUniformType, InstanceUniformValueOf } from '../../src/index.js';
import { watchRenderObjects } from '../helpers/renderObjects.js';

/** Value of any uniform type. */
type UniformValue = InstanceUniformValueOf<InstanceUniformType>;

/** Location of `name`, which must exist with `type`: its layout entry, the object `initUniformsPerInstance` returned for it. */
function location<T extends InstanceUniformType>(mesh: InstancedMesh2, name: string, type: T): InstanceUniformLocation<T> {
  const result = mesh._uniformLayout?.entries.get(name);
  if (result?.type !== type) throw new Error(`Missing uniform ${name}.`);
  return result as unknown as InstanceUniformLocation<T>;
}

/** Writes a uniform of `id` through the location of its declared type: scenarios name uniforms of every type. */
function setUniform(mesh: InstancedMesh2, id: number, name: string, value: UniformValue): void {
  const type = mesh._uniformLayout?.entries.get(name)?.type;
  if (type === undefined) throw new Error(`Missing uniform ${name}.`);
  mesh.setUniformAt(id, location(mesh, name, type), value);
}

export type UniformsBackend = 'webgl' | 'fallback' | 'webgpu';

/** A type read in one stage: the output color is a fixed function of the value (`expression`). */
export type TypeScenario = `${'vertex' | 'fragment'}-${InstanceUniformType}`;

/**
 * `<stage>-<type>`: one uniform of each type read in each stage by a custom material (classic `ShaderMaterial`, node
 * `MeshBasicNodeMaterial`). 'packed': several names of every size in one item. 'displacement': a vertex uniform moves vertices.
 * 'stages': vertex and fragment names, a vertex-only name read in the fragment and a name in both stages. 'standard': per-instance
 * `metalness`, `roughness`, `emissive` and the diffuse color (`diffuse` on classic, `color` on node renderers) of a
 * `MeshStandardMaterial`. 'standardNode' (node): the same on `MeshStandardNodeMaterial`. 'onBeforeCompile' (classic): a uniform
 * added by the user's hook. 'fallback' (node): one material shared by an initialized mesh, an ordinary mesh, a mesh without
 * uniforms and a mesh with another type. 'missingFallback' (node): the explicit node without fallback on an ordinary mesh.
 * 'boundReference' (node): a material reference bound to another material keeps reading it despite a uniform with its name.
 * 'displacementMap' (node): per-instance `displacementScale` and `displacementBias`, which three.js reads inside its own
 * `setupPosition` for a draw neither morphed nor skinned.
 * 'update': values written after the first frame. 'growth': growth, removal and reuse. 'layouts': two layouts sharing a material.
 * 'programs' (classic): equal layouts share programs, a different layout compiles one more. 'lod': sorted LOD levels with their
 * own materials. 'groups': material groups. 'override': `scene.overrideMaterial`. 'shadows': 'standard' casting shadows.
 * 'highIds': a fragment-only uniform of three consecutive stable IDs above 2^20, among a million instances drawn off-screen.
 */
export type UniformsScenario = TypeScenario | 'packed' | 'displacement' | 'stages' | 'standard' | 'standardNode' | 'onBeforeCompile' | 'fallback' | 'missingFallback' | 'boundReference'
  | 'displacementMap' | 'update' | 'growth' | 'layouts' | 'programs' | 'lod' | 'groups' | 'override' | 'shadows' | 'highIds';

export interface UniformsResult {
  backend: string;
  /** Pixels differing from the reference scene, per frame. */
  mismatches: number[];
  /** Non-black reference pixels, per frame. */
  coverage: number[];
  /** Programs compiled and mesh `dispose` events dispatched by writes after the first frame ('update'). */
  recompiled: number;
  /** Programs added by a mesh with an equal layout and by a mesh with a different layout ('programs'). */
  programs: number[];
  /** Error reported by three.js for the node build, which three.js 0.187.0 logs instead of throwing ('missingFallback'). */
  error: string | null;
}

const WIDTH = 64;
const HEIGHT = 64;
const X = [-1.2, 0, 1.2];
/** Above 2^20: on WebGL the stable ID crosses stages as a float, rounded back; neighbors read other values. */
const HIGH_ID = 1048577;

function shaderError(): never {
  throw new Error('Uniforms shader compilation failed');
}

interface Harness {
  backend: string;
  render(scene: Scene, camera: Camera): Promise<Uint8Array>;
  programs(): number;
}

async function withHarness<T>(kind: UniformsBackend, shadows: boolean, run: (harness: Harness) => Promise<T>): Promise<T> {
  const renderer = kind === 'webgl' ? new WebGLRenderer({ antialias: false }) : new WebGPURenderer({ antialias: false, forceWebGL: kind === 'fallback' });
  renderer.debug.onShaderError = shaderError;
  renderer.shadowMap.enabled = shadows;
  renderer.setSize(WIDTH, HEIGHT);
  renderer.setClearColor(0x000000, 1);
  const target = new WebGLRenderTarget(WIDTH, HEIGHT);
  try {
    if (renderer instanceof WebGPURenderer) await renderer.init();
    prepareInstancedRenderer(renderer);
    const classic = (renderer as unknown as { isWebGLRenderer?: boolean }).isWebGLRenderer === true;
    const backend = classic ? 'webgl' : (renderer as unknown as { backend: { isWebGPUBackend?: boolean } }).backend.isWebGPUBackend === true ? 'webgpu' : 'fallback';
    const gl = classic ? (renderer as WebGLRenderer).getContext() : backend === 'fallback' ? (renderer as unknown as { backend: { gl: WebGL2RenderingContext } }).backend.gl : null;
    return await run({
      backend,
      async render(scene, camera) {
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        let pixels: Uint8Array;
        if (classic) {
          pixels = new Uint8Array(WIDTH * HEIGHT * 4);
          (renderer as WebGLRenderer).readRenderTargetPixels(target, 0, 0, WIDTH, HEIGHT, pixels);
        } else {
          pixels = new Uint8Array(await (renderer as WebGPURenderer).readRenderTargetPixelsAsync(target, 0, 0, WIDTH, HEIGHT));
        }
        if (gl !== null) {
          const error = gl.getError();
          if (error !== gl.NO_ERROR) throw new Error(`WebGL error: ${String(error)}`);
        }
        return pixels;
      },
      programs() {
        return classic ? (renderer as WebGLRenderer).info.programs?.length ?? 0 : (renderer as WebGPURenderer).info.memory.programs;
      }
    });
  } finally {
    uninstallInstancedRenderer();
    renderer.setRenderTarget(null);
    target.dispose();
    await renderer.dispose();
    if (kind === 'webgl') (renderer as WebGLRenderer).forceContextLoss();
  }
}

type Disposable = BufferGeometry | Material | DirectionalLight;

class Resources {
  private readonly _items: Disposable[] = [];
  private readonly _meshes: InstancedMesh2[] = [];

  public add<T extends Disposable>(item: T): T {
    this._items.push(item);
    return item;
  }

  public mesh(mesh: InstancedMesh2): InstancedMesh2 {
    this._meshes.push(mesh);
    return mesh;
  }

  public dispose(): void {
    for (const mesh of this._meshes) {
      for (const object of mesh.LODInfo?.objects ?? [mesh]) {
        object._adapter.dispose();
        object._indexBuffer.adapter.dispose();
      }
      mesh._matrixBuffer.adapter.dispose();
      mesh._uniformBuffer?.adapter.dispose();
    }
    for (const item of this._items) item.dispose();
  }
}

function mismatches(actual: Uint8Array, expected: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < actual.length; i += 4) {
    if (actual[i] !== expected[i] || actual[i + 1] !== expected[i + 1] || actual[i + 2] !== expected[i + 2] || actual[i + 3] !== expected[i + 3]) count++;
  }
  return count;
}

function covered(pixels: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 10 || pixels[i + 1] > 10 || pixels[i + 2] > 10) count++;
  return count;
}

function sceneOf(objects: Object3D[]): Scene {
  const scene = new Scene();
  scene.add(...objects);
  return scene;
}

function camera2D(): OrthographicCamera {
  const camera = new OrthographicCamera(-2, 2, 2, -2, 0.1, 20);
  camera.position.z = 5;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return camera;
}

function perspective(): PerspectiveCamera {
  const camera = new PerspectiveCamera(60, 1, 0.1, 50);
  camera.position.z = 4;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return camera;
}

/** Three distinct values per type, chosen so that every expression stays in [0, 1] and transposed matrices draw differently. */
const VALUES: Record<InstanceUniformType, UniformValue[]> = {
  float: [0.2, 0.55, 0.9],
  vec2: [new Vector2(0.1, 0.9), new Vector2(0.5, 0.3), new Vector2(0.8, 0.6)],
  vec3: [new Vector3(0.9, 0.1, 0.2), new Vector3(0.2, 0.7, 0.4), new Color(0.3, 0.4, 0.95)],
  vec4: [new Vector4(1, 0.5, 0.25, 0.8), new Vector4(0.2, 0.9, 0.6, 0.5), new Vector4(0.7, 0.3, 1, 1)],
  mat3: [
    new Matrix3().set(0.9, 0.1, 0, 0, 0.2, 0.8, 0.3, 0.6, 0.1),
    new Matrix3().set(0.1, 0.8, 0.1, 0.7, 0, 0.3, 0.2, 0.2, 0.6),
    new Matrix3().set(0.4, 0, 0.6, 0.9, 0.05, 0, 0, 1, 0)
  ],
  mat4: [
    new Matrix4().set(0.5, 0.1, 0, 0.2, 0, 0.6, 0.3, 0.1, 0.2, 0, 0.4, 0.05, 0, 0, 0, 1),
    new Matrix4().set(0.1, 0.5, 0.2, 0, 0.6, 0, 0.1, 0.2, 0, 0.3, 0.5, 0.1, 0, 0, 0, 1),
    new Matrix4().set(0, 0.2, 0.7, 0.1, 0.3, 0.3, 0, 0, 0.6, 0.1, 0.1, 0.2, 0, 0, 0, 1)
  ]
};

/** Value of a type that differs from every entry of `VALUES`: assigned to the material uniforms that instances must shadow. */
function zeroOf(type: InstanceUniformType): UniformValue {
  switch (type) {
    case 'float': return 0;
    case 'vec2': return new Vector2();
    case 'vec3': return new Vector3();
    case 'vec4': return new Vector4();
    case 'mat3': return new Matrix3().set(0, 0, 0, 0, 0, 0, 0, 0, 0);
    case 'mat4': return new Matrix4().set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
  }
}

function glslColor(type: InstanceUniformType, name: string): string {
  switch (type) {
    case 'float': return `vec3( ${name}, 1.0 - ${name}, 0.5 )`;
    case 'vec2': return `vec3( ${name}, 0.25 )`;
    case 'vec3': return name;
    case 'vec4': return `( ${name}.xyz * ${name}.w )`;
    case 'mat3': return `( ${name} * vec3( 0.2, 0.3, 0.5 ) )`;
    case 'mat4': return `( ${name} * vec4( 0.2, 0.3, 0.5, 1.0 ) ).xyz`;
  }
}

/** GLSL of the color drawn for a value of `type` named `name`; `swizzle` reverses the channels. */
function glslExpression(type: InstanceUniformType, name: string, swizzle = false): string {
  const expression = glslColor(type, name);
  return swizzle ? `( ${expression} ).zyx` : expression;
}

function nodeColor(type: InstanceUniformType, value: Node): Node<'vec3'> {
  switch (type) {
    case 'float': return vec3(value as Node<'float'>, float(1).sub(value as Node<'float'>), 0.5);
    case 'vec2': return vec3(value as Node<'vec2'>, 0.25);
    case 'vec3': return value as Node<'vec3'>;
    case 'vec4': {
      const vector = value as Node<'vec4'>;
      return vector.xyz.mul(vector.w);
    }
    case 'mat3': return (value as Node<'mat3'>).mul(vec3(0.2, 0.3, 0.5));
    case 'mat4': return (value as Node<'mat4'>).mul(vec4(0.2, 0.3, 0.5, 1)).xyz;
  }
}

/** TSL equivalent of `glslExpression`. */
function nodeExpression(type: InstanceUniformType, value: Node, swizzle = false): Node<'vec3'> {
  const expression = nodeColor(type, value);
  return swizzle ? expression.zyx : expression;
}

/** Reads of a custom material: each name with its type and the value drawn by the reference (`null`: the instance value). */
interface Read {
  name: string;
  type: InstanceUniformType;
  value: UniformValue | null;
}

/**
 * Custom unlit material. `fragment` reads become the output color in the fragment stage, `vertex` reads in the vertex stage (through
 * a varying); `offset` names a float that displaces vertices along y. Classic: a `ShaderMaterial` declaring every name as a uniform
 * (instances shadow it, references set it). Node: a `MeshBasicNodeMaterial` reading `instancedUniform` or, for references, `uniform`.
 */
function customMaterial(kind: UniformsBackend, reads: { vertex?: Read[]; fragment?: Read[]; offset?: Read | undefined; swizzle?: boolean }): Material {
  const vertexReads = reads.vertex ?? [];
  const fragmentReads = reads.fragment ?? [];
  const swizzle = reads.swizzle ?? false;
  const base = vertexReads.length + fragmentReads.length === 0 ? 1 : 0;
  if (kind === 'webgl') {
    const uniforms: Record<string, IUniform> = {};
    const declare = (list: Read[]): string => list.map((read) => {
      uniforms[read.name] = { value: read.value ?? zeroOf(read.type) };
      return `uniform ${read.type} ${read.name};\n`;
    }).join('');
    const offset = reads.offset;
    const vertexDeclarations = declare(offset === undefined ? vertexReads : [...vertexReads, offset]);
    const fragmentDeclarations = declare(fragmentReads);
    const sum = (list: Read[]): string => list.length === 0 ? 'vec3( 0.0 )' : list.map((read) => glslExpression(read.type, read.name, swizzle)).join(' + ');
    return new ShaderMaterial({
      uniforms,
      vertexShader: `${vertexDeclarations}varying vec3 vColor;
void main() {
  vColor = ${sum(vertexReads)};
  #include <begin_vertex>
  ${offset === undefined ? '' : `transformed.y += ${offset.name};`}
  #include <project_vertex>
}`,
      fragmentShader: `${fragmentDeclarations}varying vec3 vColor;
void main() {
  gl_FragColor = vec4( min( vec3( ${String(base)}.0 ) + vColor + ${sum(fragmentReads)}, vec3( 1.0 ) ), 1.0 );
}`
    });
  }

  const read = (entry: Read): Node => entry.value === null ? instancedUniform(entry.name, entry.type) : uniform(entry.value as never);
  let color: Node<'vec3'> = vec3(base);
  for (const entry of vertexReads) color = color.add(varying(nodeExpression(entry.type, read(entry), swizzle)));
  for (const entry of fragmentReads) color = color.add(nodeExpression(entry.type, read(entry), swizzle));
  const material = new MeshBasicNodeMaterial();
  material.colorNode = color.min(vec3(1));
  const offset = reads.offset;
  if (offset !== undefined) material.positionNode = positionLocal.add(vec3(0, read(offset) as Node<'float'>, 0));
  return material;
}

function instanceReads(list: Array<{ name: string; type: InstanceUniformType }>): Read[] {
  return list.map((entry) => ({ ...entry, value: null }));
}

function referenceReads(list: Array<{ name: string; type: InstanceUniformType }>, values: Record<string, UniformValue>): Read[] {
  return list.map((entry) => ({ ...entry, value: values[entry.name] }));
}

/** Ordinary mesh at the transform of an instance. */
function placed(mesh: InstancedMesh2, id: number, geometry: BufferGeometry, material: Material | Material[]): Mesh {
  mesh.updateWorldMatrix(true, false);
  const ordinary = new Mesh(geometry, material);
  ordinary.matrixAutoUpdate = false;
  ordinary.matrix.multiplyMatrices(mesh.matrixWorld, mesh.getMatrixAt(id, new Matrix4()));
  ordinary.matrixWorld.copy(ordinary.matrix);
  ordinary.frustumCulled = false;
  ordinary.castShadow = mesh.castShadow;
  return ordinary;
}

function lit(resources: Resources, objects: Object3D[], shadows = false): Scene {
  const light = resources.add(new DirectionalLight(0xffffff, 2));
  light.position.set(1, 2, 4);
  light.castShadow = shadows;
  light.shadow.mapSize.set(128, 128);
  const extra: Object3D[] = [];
  if (shadows) {
    const ground = new Mesh(resources.add(new PlaneGeometry(6, 6)), resources.add(new MeshLambertMaterial({ color: 0xffffff })));
    ground.position.z = -1;
    ground.receiveShadow = true;
    extra.push(ground);
  }
  return sceneOf([...objects, ...extra, light, light.target, new AmbientLight(0xffffff, 0.4)]);
}

const STANDARD_VALUES = [
  { metalness: 0, roughness: 0.2, emissive: new Color(0, 0, 0), color: new Color(1, 0.2, 0.2) },
  { metalness: 0.8, roughness: 0.6, emissive: new Color(0.1, 0.3, 0), color: new Color(0.2, 1, 0.2) },
  { metalness: 0.4, roughness: 1, emissive: new Color(0, 0, 0.4), color: new Color(0.3, 0.3, 1) }
];

/** Per-instance uniforms compared with ordinary meshes whose materials carry the same values. */
export async function uniformsProbe(kind: UniformsBackend, scenario: UniformsScenario): Promise<UniformsResult> {
  return withHarness(kind, scenario === 'shadows', async (harness) => {
    const resources = new Resources();
    try {
      const result: UniformsResult = { backend: harness.backend, mismatches: [], coverage: [], recompiled: 0, programs: [], error: null };
      const camera = scenario === 'lod' ? perspective() : camera2D();
      const compare = async (scene: Scene, expected: Scene): Promise<void> => {
        const actual = await harness.render(scene, camera);
        const pixels = await harness.render(expected, camera);
        result.mismatches.push(mismatches(actual, pixels));
        result.coverage.push(covered(pixels));
      };
      const plane = (): PlaneGeometry => resources.add(new PlaneGeometry(0.8, 0.8, 2, 2));
      const row = (geometry: BufferGeometry, material: Material | Material[], capacity = 3, maxCapacity?: number): InstancedMesh2 => {
        const mesh = resources.mesh(new InstancedMesh2(geometry, material, maxCapacity === undefined ? { capacity } : { capacity, maxCapacity }));
        mesh.addInstances(Math.min(capacity, 3), (instance, id) => {
          instance.position.x = X[id];
        });
        return mesh;
      };

      if (scenario.includes('-')) {
        const [stage, type] = scenario.split('-') as ['vertex' | 'fragment', InstanceUniformType];
        const reads = [{ name: 'u', type }];
        const material = resources.add(customMaterial(kind, { [stage]: instanceReads(reads) }));
        const mesh = row(plane(), material);
        mesh.initUniformsPerInstance({ [stage]: { u: type } });
        for (let id = 0; id < 3; id++) setUniform(mesh, id, 'u', VALUES[type][id]);
        const references = [0, 1, 2].map((id) => placed(mesh, id, mesh.geometry, resources.add(customMaterial(kind, { [stage]: referenceReads(reads, { u: VALUES[type][id] }) }))));
        await compare(sceneOf([mesh]), sceneOf(references));
        return result;
      }

      if (scenario === 'highIds') {
        const reads = [{ name: 'u', type: 'vec3' as const }];
        const material = resources.add(customMaterial(kind, { fragment: instanceReads(reads) }));
        const ids = [HIGH_ID - 1, HIGH_ID, HIGH_ID + 1];
        const mesh = resources.mesh(new InstancedMesh2(plane(), material, { capacity: HIGH_ID + 2 }));
        mesh.addInstances(HIGH_ID + 2, (instance, id) => {
          instance.position.x = id >= ids[0] ? X[id - ids[0]] : 10;
        });
        mesh.initUniformsPerInstance({ fragment: { u: 'vec3' } });
        for (let i = 0; i < 3; i++) setUniform(mesh, ids[i], 'u', VALUES.vec3[i]);
        setUniform(mesh, ids[0] - 1, 'u', new Vector3(1, 1, 1));
        const references = [0, 1, 2].map((i) => placed(mesh, ids[i], mesh.geometry, resources.add(customMaterial(kind, { fragment: referenceReads(reads, { u: VALUES.vec3[i] }) }))));
        await compare(sceneOf([mesh]), sceneOf(references));
        return result;
      }

      if (scenario === 'packed' || scenario === 'stages' || scenario === 'displacement') {
        const schema: InstanceUniformStages = scenario === 'packed'
          ? { fragment: { a: 'float', b: 'vec3', c: 'vec2', d: 'mat3', e: 'float' } }
          : scenario === 'stages'
            ? { vertex: { offset: 'float', both: 'vec3' }, fragment: { tint: 'vec3', both: 'vec3', offset: 'float' } }
            : { vertex: { offset: 'float' } };
        const scale = (value: UniformValue, factor: number): UniformValue => {
          if (typeof value === 'number') return value * factor;
          if (value instanceof Matrix3) return value.clone().multiplyScalar(factor);
          return (value as Vector2).clone().multiplyScalar(factor);
        };
        const value = (name: string, type: InstanceUniformType, id: number): UniformValue => {
          if (name === 'offset') return [0.3, -0.4, 0.1][id];
          return scale(VALUES[type][(id + name.charCodeAt(0)) % 3], scenario === 'packed' ? 0.2 : 0.3);
        };
        const entries = (stage: 'vertex' | 'fragment'): Array<{ name: string; type: InstanceUniformType }> => Object.entries(schema[stage] ?? {})
          .map(([name, type]) => ({ name, type }));
        const vertexColor = scenario === 'stages' ? entries('vertex').filter((entry) => entry.name !== 'offset') : [];
        const fragmentColor = scenario === 'displacement' ? [] : entries('fragment');
        const offsetEntry = scenario === 'packed' ? undefined : { name: 'offset', type: 'float' as const };
        const material = resources.add(customMaterial(kind, {
          vertex: instanceReads(vertexColor), fragment: instanceReads(fragmentColor), offset: offsetEntry === undefined ? undefined : { ...offsetEntry, value: null }
        }));
        const mesh = row(plane(), material);
        mesh.initUniformsPerInstance(schema);
        const names = new Map<string, InstanceUniformType>([...entries('vertex'), ...entries('fragment')].map((entry) => [entry.name, entry.type]));
        for (let id = 0; id < 3; id++) for (const [name, type] of names) setUniform(mesh, id, name, value(name, type, id));
        const references = [0, 1, 2].map((id) => {
          const values: Record<string, UniformValue> = {};
          for (const [name, type] of names) values[name] = value(name, type, id);
          return placed(mesh, id, mesh.geometry, resources.add(customMaterial(kind, {
            vertex: referenceReads(vertexColor, values), fragment: referenceReads(fragmentColor, values),
            offset: offsetEntry === undefined ? undefined : { ...offsetEntry, value: values['offset'] }
          })));
        });
        await compare(sceneOf([mesh]), sceneOf(references));
        return result;
      }

      if (scenario === 'standard' || scenario === 'standardNode' || scenario === 'shadows') {
        const colorName = kind === 'webgl' ? 'diffuse' : 'color';
        const create = (): MeshStandardMaterial => resources.add(scenario === 'standardNode' ? new MeshStandardNodeMaterial() as unknown as MeshStandardMaterial : new MeshStandardMaterial());
        const geometry = resources.add(new SphereGeometry(0.5, 24, 12));
        const material = create();
        material.metalness = 0.5;
        material.roughness = 0.5;
        material.emissive.set(0.5, 0, 0.5);
        const mesh = row(geometry, material);
        mesh.castShadow = scenario === 'shadows';
        mesh.initUniformsPerInstance({ fragment: { metalness: 'float', roughness: 'float', emissive: 'vec3', [colorName]: 'vec3' } });
        for (let id = 0; id < 3; id++) {
          const values = STANDARD_VALUES[id];
          setUniform(mesh, id, 'metalness', values.metalness);
          setUniform(mesh, id, 'roughness', values.roughness);
          setUniform(mesh, id, 'emissive', values.emissive);
          setUniform(mesh, id, colorName, values.color);
        }
        const references = [0, 1, 2].map((id) => {
          const values = STANDARD_VALUES[id];
          const reference = create();
          reference.metalness = values.metalness;
          reference.roughness = values.roughness;
          reference.emissive.copy(values.emissive);
          reference.color.copy(values.color);
          return placed(mesh, id, geometry, reference);
        });
        await compare(lit(resources, [mesh], scenario === 'shadows'), lit(resources, references, scenario === 'shadows'));
        return result;
      }

      if (scenario === 'displacementMap') {
        const map = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
        map.needsUpdate = true;
        const displaced = (scale: number, bias: number): MeshBasicNodeMaterial => {
          const material = resources.add(new MeshBasicNodeMaterial({ color: 0xffffff }));
          Object.assign(material, { displacementMap: map, displacementScale: scale, displacementBias: bias });
          return material;
        };
        const scales = [0, 0.15, 0.25];
        const biases = [0.05, 0, -0.1];
        const geometry = resources.add(new SphereGeometry(0.3, 24, 12));
        const mesh = row(geometry, displaced(0, 0));
        mesh.initUniformsPerInstance({ vertex: { displacementScale: 'float', displacementBias: 'float' } });
        for (let id = 0; id < 3; id++) {
          setUniform(mesh, id, 'displacementScale', scales[id]);
          setUniform(mesh, id, 'displacementBias', biases[id]);
        }
        const references = [0, 1, 2].map((id) => placed(mesh, id, geometry, displaced(scales[id], biases[id])));
        try {
          await compare(sceneOf([mesh]), sceneOf(references));
        } finally {
          map.dispose();
        }
        return result;
      }

      if (scenario === 'onBeforeCompile') {
        const tinted = (tint: Color): MeshBasicMaterial => {
          const material = resources.add(new MeshBasicMaterial({ color: 0xffffff }));
          material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms): void => {
            shader.uniforms['tint'] = { value: tint };
            shader.fragmentShader = `uniform vec3 tint;\n${shader.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\n  diffuseColor.rgb *= tint;')}`;
          };
          return material;
        };
        const mesh = row(plane(), tinted(new Color(0, 0, 0)));
        mesh.initUniformsPerInstance({ fragment: { tint: 'vec3' } });
        const tints = VALUES.vec3 as Array<Vector3 | Color>;
        for (let id = 0; id < 3; id++) setUniform(mesh, id, 'tint', tints[id]);
        const references = [0, 1, 2].map((id) => placed(mesh, id, mesh.geometry, tinted(new Color().fromArray(tints[id].toArray([])))));
        await compare(sceneOf([mesh]), sceneOf(references));
        return result;
      }

      if (scenario === 'fallback' || scenario === 'missingFallback') {
        const tints = VALUES.vec3;
        const fallbackColor = new Color(0.2, 0.4, 0.6);
        const geometry = plane();
        const reference = (tint: UniformValue): MeshBasicNodeMaterial => {
          const material = resources.add(new MeshBasicNodeMaterial());
          material.colorNode = uniform(tint as Color);
          return material;
        };
        if (scenario === 'missingFallback') {
          const material = resources.add(new MeshBasicNodeMaterial());
          material.colorNode = instancedUniform('tint', 'vec3');
          const previous = getConsoleFunction();
          setConsoleFunction((type: string, message: string) => {
            if (type === 'error') result.error = message;
          });
          try {
            await harness.render(sceneOf([new Mesh(geometry, material)]), camera);
          } finally {
            setConsoleFunction(previous);
          }
          return result;
        }
        const material = resources.add(new MeshBasicNodeMaterial());
        material.colorNode = instancedUniform('tint', 'vec3', uniform(fallbackColor) as unknown as Node<'vec3'>);
        const initialized = row(geometry, material);
        initialized.position.y = 1.2;
        initialized.initUniformsPerInstance({ fragment: { tint: 'vec3' } });
        for (let id = 0; id < 3; id++) setUniform(initialized, id, 'tint', tints[id]);
        const ordinary = new Mesh(geometry, material);
        ordinary.position.set(X[0], -1.2, 0);
        const plain = resources.mesh(new InstancedMesh2(geometry, material, { capacity: 1 }));
        plain.addInstances(1, (instance) => instance.position.set(X[1], -1.2, 0));
        const otherType = resources.mesh(new InstancedMesh2(geometry, material, { capacity: 1 }));
        otherType.addInstances(1, (instance) => instance.position.set(X[2], -1.2, 0));
        otherType.initUniformsPerInstance({ fragment: { tint: 'float' } });
        setUniform(otherType, 0, 'tint', 1);
        const references = [0, 1, 2].map((id) => placed(initialized, id, geometry, reference(tints[id])));
        for (let i = 0; i < 3; i++) {
          const fallback = new Mesh(geometry, reference(fallbackColor));
          fallback.position.set(X[i], -1.2, 0);
          references.push(fallback);
        }
        await compare(sceneOf([initialized, ordinary, plain, otherType]), sceneOf(references));
        return result;
      }

      if (scenario === 'boundReference') {
        const source = resources.add(new MeshBasicMaterial({ color: 0x33cc66 }));
        const material = resources.add(new MeshBasicNodeMaterial());
        material.colorNode = materialReference('color', 'color', source) as unknown as Node<'vec3'>;
        const mesh = row(plane(), material);
        mesh.initUniformsPerInstance({ fragment: { color: 'vec3' } });
        for (let id = 0; id < 3; id++) setUniform(mesh, id, 'color', VALUES.vec3[id]);
        const references = [0, 1, 2].map((id) => {
          const reference = resources.add(new MeshBasicNodeMaterial());
          reference.colorNode = uniform(source.color);
          return placed(mesh, id, mesh.geometry, reference);
        });
        await compare(sceneOf([mesh]), sceneOf(references));
        return result;
      }

      if (scenario === 'update' || scenario === 'growth') {
        const reads = [{ name: 'u', type: 'float' as const }];
        const material = resources.add(customMaterial(kind, { fragment: instanceReads(reads) }));
        const growth = scenario === 'growth';
        const mesh = row(plane(), material, growth ? 1 : 3, growth ? 600 : undefined);
        mesh.initUniformsPerInstance({ fragment: { u: 'float' } });
        const values = [0.2, 0.55, 0.9];
        const expected = (ids: number[], drawn: number[]): Scene => sceneOf(ids.map((id, i) => placed(mesh, id, mesh.geometry, resources.add(customMaterial(kind, {
          fragment: referenceReads(reads, { u: drawn[i] })
        })))));
        if (!growth) {
          for (let id = 0; id < 3; id++) setUniform(mesh, id, 'u', values[id]);
          await compare(sceneOf([mesh]), expected([0, 1, 2], values));
          const disposed = watchRenderObjects(mesh);
          const programs = harness.programs();
          setUniform(mesh, 1, 'u', 0.35);
          await compare(sceneOf([mesh]), expected([0, 1, 2], [0.2, 0.35, 0.9]));
          result.recompiled = disposed() + harness.programs() - programs;
          return result;
        }
        setUniform(mesh, 0, 'u', 0.7);
        for (const capacity of [2, 17, 65, 513]) {
          mesh.resizeCapacity(capacity);
          await compare(sceneOf([mesh]), expected([0], [0.7]));
        }
        mesh.addInstances(400, (instance, id) => {
          instance.position.set(id === 1 ? X[1] : id === 400 ? X[2] : 20, 0, 0);
        });
        setUniform(mesh, 1, 'u', 0.4);
        setUniform(mesh, 400, 'u', 0.4);
        await compare(sceneOf([mesh]), expected([0, 1, 400], [0.7, 0.4, 0.4]));
        mesh.removeInstances(1, 400);
        mesh.addInstances(2, (instance, id) => {
          instance.position.x = id === 1 ? X[1] : X[2];
        });
        await compare(sceneOf([mesh]), expected([0, 1, 400], [0.7, 0, 0]));
        return result;
      }

      if (scenario === 'layouts' || scenario === 'programs') {
        const reads = [{ name: 'tint', type: 'vec3' as const }];
        const material = resources.add(customMaterial(kind, { fragment: instanceReads(reads) }));
        const geometry = plane();
        const first = row(geometry, material);
        first.position.y = 1;
        first.initUniformsPerInstance({ fragment: { tint: 'vec3' } });
        const second = row(geometry, material);
        second.position.y = -1;
        second.initUniformsPerInstance(scenario === 'layouts' ? { fragment: { tint: 'vec3', big: 'vec4' } } : { fragment: { tint: 'vec3' } });
        const third = row(geometry, material);
        third.initUniformsPerInstance({ fragment: { tint: 'vec3', big: 'vec4' } });
        for (let id = 0; id < 3; id++) {
          setUniform(first, id, 'tint', VALUES.vec3[id]);
          setUniform(second, id, 'tint', VALUES.vec3[2 - id]);
          if (scenario === 'layouts') setUniform(second, id, 'big', new Vector4(1, 1, 1, 1));
          setUniform(third, id, 'tint', VALUES.vec3[(id + 1) % 3]);
        }
        const references = (meshes: InstancedMesh2[]): Scene => sceneOf(meshes.flatMap((mesh) => [0, 1, 2].map((id) => placed(mesh, id, geometry, resources.add(customMaterial(kind, {
          fragment: referenceReads(reads, { tint: mesh.getUniformAt(id, location(mesh, 'tint', 'vec3'), new Vector3()) })
        }))))));
        if (scenario === 'layouts') {
          await compare(sceneOf([first, second]), references([first, second]));
          return result;
        }
        await harness.render(sceneOf([first]), camera);
        const base = harness.programs();
        await harness.render(sceneOf([first, second]), camera);
        result.programs.push(harness.programs() - base);
        third.position.y = 0;
        await harness.render(sceneOf([first, second, third]), camera);
        result.programs.push(harness.programs() - base);
        return result;
      }

      if (scenario === 'lod') {
        const reads = [{ name: 'u', type: 'float' as const }];
        const levelGeometry = resources.add(new PlaneGeometry(1.2, 0.6));
        const levelMaterial = resources.add(customMaterial(kind, { fragment: instanceReads(reads), swizzle: true }));
        const mesh = resources.mesh(new InstancedMesh2(plane(), resources.add(customMaterial(kind, { fragment: instanceReads(reads) })), { capacity: 3 }));
        mesh.sortObjects = true;
        mesh.addInstances(3, (instance, id) => {
          instance.position.set([-0.8, 3, 0.6][id], 0, [0, -8, -1][id]);
        });
        mesh.addLOD(levelGeometry, levelMaterial, 6);
        mesh.initUniformsPerInstance({ fragment: { u: 'float' } });
        const values = [0.2, 0.55, 0.9];
        for (let id = 0; id < 3; id++) setUniform(mesh, id, 'u', values[id]);
        const references = [0, 1, 2].map((id) => id === 1
          ? placed(mesh, id, levelGeometry, resources.add(customMaterial(kind, { fragment: referenceReads(reads, { u: values[id] }), swizzle: true })))
          : placed(mesh, id, mesh.geometry, resources.add(customMaterial(kind, { fragment: referenceReads(reads, { u: values[id] }) }))));
        await compare(sceneOf([mesh]), sceneOf(references));
        return result;
      }

      // groups, override
      const reads = [{ name: 'u', type: 'vec2' as const }];
      const geometry = resources.add(new PlaneGeometry(0.8, 0.8, 2, 1));
      const materials = (values: Record<string, UniformValue> | null): Material[] => [false, true].map((swizzle) => resources.add(customMaterial(kind, {
        fragment: values === null ? instanceReads(reads) : referenceReads(reads, values), swizzle
      })));
      let material: Material | Material[] = materials(null);
      if (scenario === 'groups') {
        geometry.addGroup(0, 6, 0);
        geometry.addGroup(6, 6, 1);
      } else {
        material = resources.add(new MeshBasicMaterial({ color: 0xff00ff }));
      }
      const mesh = row(geometry, material);
      mesh.initUniformsPerInstance({ fragment: { u: 'vec2' } });
      for (let id = 0; id < 3; id++) setUniform(mesh, id, 'u', VALUES.vec2[id]);
      const scene = sceneOf([mesh]);
      if (scenario === 'override') scene.overrideMaterial = materials(null)[1];
      const references = [0, 1, 2].map((id) => {
        const referenceMaterials = materials({ u: VALUES.vec2[id] });
        return placed(mesh, id, geometry, scenario === 'groups' ? referenceMaterials : referenceMaterials[1]);
      });
      await compare(scene, sceneOf(references));
      return result;
    } finally {
      resources.dispose();
    }
  });
}
