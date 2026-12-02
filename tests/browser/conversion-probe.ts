import type { Camera, Material, Texture } from 'three';
import {
  AttachedBindMode, Bone, BoxGeometry, BufferGeometry, Color, DataTexture, DetachedBindMode, DoubleSide, Euler, Float32BufferAttribute, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshNormalMaterial,
  OrthographicCamera, Quaternion, Scene, Skeleton, SkinnedMesh, SphereGeometry, Uint16BufferAttribute, Vector3, WebGLRenderer, WebGLRenderTarget
} from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { createInstancedMesh2From, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';
import type { InstancedMesh2 } from '../../src/index.js';

export type ConversionBackend = 'webgl' | 'fallback' | 'webgpu';

/**
 * 'instanced': transformed parent, rotation, nonuniform and negative scales, colors, `count` below the capacity. 'morph':
 * per-instance morph weights. 'groups': material array over geometry groups. 'attached'/'detached': a posed `SkinnedMesh`
 * with a bind matrix, converted and drawn as one instance posed with `setBonesAt`. 'shared': source and result drawing the
 * shared geometry in one scene, then the source removed. 'normals': as 'instanced' with a sphere (oblique normals, which
 * nonuniform scales bend), `MeshNormalMaterial` and no colors, so the instance transform of normals is compared with three.js.
 * 'tangents': a sphere with tangents and an oblique normal map, rotated and nonuniformly scaled (positive scales: an ordinary
 * mesh with a negative determinant flips its winding), compared with ordinary meshes because three.js node instancing does not
 * transform tangents.
 */
export type ConversionScenario = 'instanced' | 'normals' | 'tangents' | 'morph' | 'groups' | 'attached' | 'detached' | 'shared';

export interface ConversionResult {
  backend: string;
  /** Pixels differing from the source rendered alone, per frame. */
  mismatches: number[];
  /** Non-black reference pixels, per frame. */
  coverage: number[];
}

const WIDTH = 64;
const HEIGHT = 64;

function shaderError(): never {
  throw new Error('Conversion shader compilation failed');
}

/** Runs a scenario on a prepared renderer and always releases the installation and the renderer. */
async function withRenderer<T>(kind: ConversionBackend, run: (backend: string, render: (scene: Scene, camera: Camera) => Promise<Uint8Array>) => Promise<T>): Promise<T> {
  const renderer = kind === 'webgl' ? new WebGLRenderer({ antialias: false }) : new WebGPURenderer({ antialias: false, forceWebGL: kind === 'fallback' });
  renderer.debug.onShaderError = shaderError;
  renderer.setSize(WIDTH, HEIGHT);
  renderer.setClearColor(0x000000, 1);
  const target = new WebGLRenderTarget(WIDTH, HEIGHT);
  try {
    if (renderer instanceof WebGPURenderer) await renderer.init();
    prepareInstancedRenderer(renderer);
    const classic = (renderer as unknown as { isWebGLRenderer?: boolean }).isWebGLRenderer === true;
    const backend = classic ? 'webgl' : (renderer as unknown as { backend: { isWebGPUBackend?: boolean } }).backend.isWebGPUBackend === true ? 'webgpu' : 'fallback';
    const gl = classic ? (renderer as WebGLRenderer).getContext() : backend === 'fallback' ? (renderer as unknown as { backend: { gl: WebGL2RenderingContext } }).backend.gl : null;
    return await run(backend, async (scene, camera) => {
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
    });
  } finally {
    uninstallInstancedRenderer();
    renderer.setRenderTarget(null);
    target.dispose();
    await renderer.dispose();
    if (kind === 'webgl') (renderer as WebGLRenderer).forceContextLoss();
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

function camera2D(): OrthographicCamera {
  const camera = new OrthographicCamera(-3, 3, 3, -3, 0.1, 20);
  camera.position.z = 10;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return camera;
}

/** TRS matrices with rotation, nonuniform and negative scales, inside the view. */
function matrixOf(id: number): Matrix4 {
  return new Matrix4().compose(
    new Vector3(id * 1.2 - 1.8, id % 2 === 0 ? 0.6 : -0.6, 0),
    new Quaternion().setFromEuler(new Euler(0.2 * id, -0.3, 0.4 + id * 0.5)),
    new Vector3(id % 2 === 0 ? -0.6 : 0.8, 0.5 + id * 0.15, id === 1 ? -0.7 : 0.6)
  );
}

const COLORS = [0xff0000, 0x00ff00, 0x0000ff, 0xffff00, 0xff00ff].map((hex) => new Color(hex));

/** As `matrixOf` with every scale positive. */
function positiveMatrixOf(id: number): Matrix4 {
  return new Matrix4().compose(
    new Vector3(id * 1.2 - 1.8, id % 2 === 0 ? 0.6 : -0.6, 0),
    new Quaternion().setFromEuler(new Euler(0.2 * id, -0.3, 0.4 + id * 0.5)),
    new Vector3(id % 2 === 0 ? 0.6 : 0.8, 0.5 + id * 0.15, id === 1 ? 0.7 : 0.6)
  );
}

/** Constant tangent-space normal tilted along the tangent and the bitangent, so shading depends on the tangent frame. */
function tiltedNormalMap(): DataTexture {
  const n = new Vector3(0.6, 0.35, 0.72).normalize();
  const data = new Uint8Array(4 * 4 * 4);
  for (let i = 0; i < 16; i++) data.set([Math.round((n.x * 0.5 + 0.5) * 255), Math.round((n.y * 0.5 + 0.5) * 255), Math.round((n.z * 0.5 + 0.5) * 255), 255], i * 4);
  const texture = new DataTexture(data, 4, 4);
  texture.needsUpdate = true;
  return texture;
}

/** Box with two relative morph targets: one leans the top along x, one widens it. */
function morphGeometry(): BoxGeometry {
  const geometry = new BoxGeometry(0.6, 1.2, 0.6, 1, 4, 1);
  const position = geometry.getAttribute('position');
  const lean = new Float32Array(position.count * 3);
  const widen = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i++) {
    lean[i * 3] = 0.5 * (position.getY(i) + 0.6);
    widen[i * 3] = position.getX(i);
  }
  geometry.morphAttributes.position = [new Float32BufferAttribute(lean, 3), new Float32BufferAttribute(widen, 3)];
  geometry.morphTargetsRelative = true;
  return geometry;
}

/** Strip whose upper half follows bone 1 and lower half bone 0. */
function skinnedGeometry(): BoxGeometry {
  const geometry = new BoxGeometry(0.5, 2, 0.5, 1, 8, 1);
  const position = geometry.getAttribute('position');
  const indices = new Uint16Array(position.count * 4);
  const weights = new Float32Array(position.count * 4);
  for (let i = 0; i < position.count; i++) {
    indices[i * 4] = position.getY(i) > 0 ? 1 : 0;
    weights[i * 4] = 1;
  }
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(indices, 4));
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
  return geometry;
}

/** The converted mesh drawn in place of its source, compared with the source drawn alone. */
export async function conversionProbe(kind: ConversionBackend, scenario: ConversionScenario): Promise<ConversionResult> {
  return withRenderer(kind, async (backend, render) => {
    const geometries: BufferGeometry[] = [];
    const materials: Material[] = [];
    const converted: InstancedMesh2[] = [];
    const sources: InstancedMesh[] = [];
    const result: ConversionResult = { backend, mismatches: [], coverage: [] };
    const camera = camera2D();
    const compare = async (actual: Scene, expected: Scene): Promise<void> => {
      const pixels = await render(expected, camera);
      result.mismatches.push(mismatches(await render(actual, camera), pixels));
      result.coverage.push(covered(pixels));
    };
    const material = (color = 0xffffff): MeshBasicMaterial => {
      const created = new MeshBasicMaterial({ color, side: DoubleSide });
      materials.push(created);
      return created;
    };
    const textures: Texture[] = [];
    const normalMaterial = (): MeshNormalMaterial => {
      const created = new MeshNormalMaterial({ side: DoubleSide });
      materials.push(created);
      return created;
    };
    const normalMapMaterial = (): MeshNormalMaterial => {
      const normalMap = tiltedNormalMap();
      textures.push(normalMap);
      const created = new MeshNormalMaterial({ normalMap });
      materials.push(created);
      return created;
    };
    try {
      if (scenario === 'attached' || scenario === 'detached') {
        const geometry = skinnedGeometry();
        geometries.push(geometry);
        const bones = [new Bone(), new Bone()];
        bones[0].position.y = -1;
        bones[1].position.y = 1;
        bones[0].add(bones[1]);
        bones[0].updateMatrixWorld(true);
        const skeleton = new Skeleton(bones);
        const source = new SkinnedMesh(geometry, material());
        source.position.set(0.4, -0.2, 0);
        source.scale.set(1.2, 0.9, 1);
        source.updateMatrixWorld(true);
        source.bindMode = scenario === 'attached' ? AttachedBindMode : DetachedBindMode;
        source.bind(skeleton, new Matrix4().makeTranslation(0.3, 0, 0));
        bones[1].rotation.z = 0.7;
        bones[0].rotation.z = -0.2;
        bones[0].updateMatrixWorld(true);
        const expected = new Scene().add(source);
        const pixels = await render(expected, camera);
        expected.remove(source);

        const mesh = createInstancedMesh2From(source);
        converted.push(mesh);
        mesh.addInstances(1);
        mesh.setBonesAt(0);
        result.mismatches.push(mismatches(await render(new Scene().add(mesh), camera), pixels));
        result.coverage.push(covered(pixels));
        skeleton.dispose();
        return result;
      }

      const geometry = scenario === 'morph' ? morphGeometry() : scenario === 'normals' || scenario === 'tangents' ? new SphereGeometry(0.6, 16, 12) : new BoxGeometry(1, 1, 1, 2, 1, 1);
      if (scenario === 'tangents') geometry.computeTangents();
      geometries.push(geometry);
      if (scenario === 'groups') {
        geometry.clearGroups();
        geometry.addGroup(0, 24, 0);
        geometry.addGroup(24, geometry.getIndex()!.count - 24, 1);
      }
      const source = new InstancedMesh(geometry, scenario === 'groups' ? [material(0xff8000), material(0x0080ff)] : scenario === 'normals' ? normalMaterial() : scenario === 'tangents' ? normalMapMaterial() : material(), 5);
      sources.push(source);
      for (let id = 0; id < 5; id++) source.setMatrixAt(id, scenario === 'tangents' ? positiveMatrixOf(id) : matrixOf(id));
      if (scenario !== 'groups' && scenario !== 'normals' && scenario !== 'tangents') for (let id = 0; id < 5; id++) source.setColorAt(id, COLORS[id]);
      if (scenario === 'morph') {
        const weights = new Mesh();
        for (let id = 0; id < 5; id++) {
          weights.morphTargetInfluences = [id * 0.25, 1 - id * 0.2];
          source.setMorphAt(id, weights);
        }
      }
      source.count = 4;
      source.position.set(0.2, -0.1, 0);
      source.rotation.z = 0.15;
      source.scale.set(0.9, 1.1, 1);

      if (scenario === 'shared') {
        source.scale.set(0.5, 0.5, 0.5);
        const original = source.clone();
        const copy = source.clone();
        sources.push(original);
        sources.push(copy);
        copy.position.x += 1.5;
        const mesh = createInstancedMesh2From(source);
        converted.push(mesh);
        mesh.position.x += 1.5;
        await compare(new Scene().add(source, mesh), new Scene().add(original, copy));
        await compare(new Scene().add(mesh), new Scene().add(copy));
        return result;
      }

      const parent = new Group();
      parent.position.set(-0.2, 0.3, 0);
      parent.rotation.z = -0.25;
      parent.scale.set(1.1, 0.8, 1);

      if (scenario === 'tangents') {
        parent.add(source);
        parent.updateMatrixWorld(true);
        const references = new Scene();
        for (let id = 0; id < 4; id++) {
          const ordinary = new Mesh(geometry, source.material);
          ordinary.matrixAutoUpdate = false;
          ordinary.matrix.multiplyMatrices(source.matrixWorld, positiveMatrixOf(id));
          ordinary.matrixWorld.copy(ordinary.matrix);
          ordinary.matrixWorldAutoUpdate = false;
          ordinary.frustumCulled = false;
          references.add(ordinary);
        }
        const mesh = createInstancedMesh2From(source);
        converted.push(mesh);
        parent.remove(source);
        parent.add(mesh);
        await compare(new Scene().add(parent), references);
        return result;
      }

      if (scenario === 'morph') {
        // three.js InstancedMesh morphing is not a reliable reference here (classic WebGL draws nothing): ordinary meshes are.
        parent.add(source);
        parent.updateMatrixWorld(true);
        const references = new Scene();
        for (let id = 0; id < 4; id++) {
          const ordinary = new Mesh(geometry, material(COLORS[id].getHex()));
          ordinary.morphTargetInfluences = [id * 0.25, 1 - id * 0.2];
          ordinary.matrixAutoUpdate = false;
          ordinary.matrix.multiplyMatrices(source.matrixWorld, matrixOf(id));
          ordinary.matrixWorld.copy(ordinary.matrix);
          ordinary.matrixWorldAutoUpdate = false;
          ordinary.frustumCulled = false;
          references.add(ordinary);
        }
        const mesh = createInstancedMesh2From(source);
        converted.push(mesh);
        parent.remove(source);
        parent.add(mesh);
        await compare(new Scene().add(parent), references);
        return result;
      }

      const expected = new Scene().add(parent.add(source));
      const pixels = await render(expected, camera);
      const mesh = createInstancedMesh2From(source);
      converted.push(mesh);
      parent.remove(source);
      parent.add(mesh);
      result.mismatches.push(mismatches(await render(expected, camera), pixels));
      result.coverage.push(covered(pixels));
      return result;
    } finally {
      for (const mesh of converted) {
        mesh._adapter.dispose();
        mesh._indexBuffer.adapter.dispose();
        mesh._matrixBuffer.adapter.dispose();
        mesh._colorBuffer?.adapter.dispose();
        mesh._morphBuffer?.adapter.dispose();
        mesh._boneBuffer?.adapter.dispose();
      }
      for (const source of sources) source.dispose();
      for (const geometry of geometries) geometry.dispose();
      for (const created of materials) created.dispose();
      for (const texture of textures) texture.dispose();
    }
  });
}
