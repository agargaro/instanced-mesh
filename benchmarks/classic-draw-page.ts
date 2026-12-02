import type { BufferGeometry, Material } from 'three';
import { InstancedMesh, Matrix4, MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Scene, WebGLRenderer, WebGLRenderTarget } from 'three';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../src/index.js';

export interface ClassicDrawOptions {
  meshes: number;
  instances: number;
  samples: number;
  frames: number;
  warmup: number;
}

export interface ClassicDrawCase {
  name: string;
  draws: number;
  frameMs: { median: number; min: number; max: number };
  drawUs: number;
}

export interface ClassicDrawReport {
  userAgent: string;
  gpu: string;
  /** Whether draw indices are a geometry attribute (identifies the measured source). */
  indexAttribute: boolean;
  cases: ClassicDrawCase[];
}

interface CaseConfig {
  name: string;
  mesh2: boolean;
  groups: boolean;
  sharedGeometry: boolean;
  moving: boolean;
}

interface BuiltCase {
  config: CaseConfig;
  scene: Scene;
  frame(step: number): void;
  samples: number[];
}

const SIZE = 128;
const configs: CaseConfig[] = [
  { name: 'InstancedMesh, static', mesh2: false, groups: false, sharedGeometry: true, moving: false },
  { name: 'InstancedMesh2, static, shared geometry', mesh2: true, groups: false, sharedGeometry: true, moving: false },
  { name: 'InstancedMesh2, static, geometry per mesh', mesh2: true, groups: false, sharedGeometry: false, moving: false },
  { name: 'InstancedMesh, two groups, static', mesh2: false, groups: true, sharedGeometry: true, moving: false },
  { name: 'InstancedMesh2, two groups, static', mesh2: true, groups: true, sharedGeometry: true, moving: false },
  { name: 'InstancedMesh, one matrix moved per mesh', mesh2: false, groups: false, sharedGeometry: true, moving: true },
  { name: 'InstancedMesh2, one matrix moved per mesh', mesh2: true, groups: false, sharedGeometry: true, moving: true }
];

function median(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * CPU time of `renderer.render` per frame (command submission, not GPU time) for InstancedMesh2 and equivalent three.js
 * InstancedMesh scenes on the classic WebGLRenderer. Every InstancedMesh2 scene is first checked pixel by pixel against its
 * InstancedMesh counterpart. Samples of all cases are interleaved.
 */
export function runClassicDraw(options: ClassicDrawOptions): ClassicDrawReport {
  const renderer = new WebGLRenderer({ antialias: false });
  renderer.debug.onShaderError = () => {
    throw new Error('Shader compilation failed');
  };
  const gl = renderer.getContext();
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = String(gl.getParameter(debug === null ? gl.RENDERER : debug.UNMASKED_RENDERER_WEBGL));
  const target = new WebGLRenderTarget(SIZE, SIZE);
  const columns = Math.ceil(Math.sqrt(options.meshes * options.instances));
  const camera = new OrthographicCamera(0, columns, columns, 0, 0.1, 10);
  camera.position.z = 5;
  const materials = [new MeshBasicMaterial({ color: 0x38bdf8 }), new MeshBasicMaterial({ color: 0xf97316 })];
  const shared = createGeometry();
  const plainGeometry = new PlaneGeometry(0.5, 0.5, 2, 1);
  const geometries: BufferGeometry[] = [shared, plainGeometry];
  const meshes2: InstancedMesh2[] = [];
  const meshes: InstancedMesh[] = [];
  const matrix = new Matrix4();

  function createGeometry(): PlaneGeometry {
    const geometry = new PlaneGeometry(0.5, 0.5, 2, 1);
    geometry.addGroup(0, 6, 0);
    geometry.addGroup(6, 6, 1);
    return geometry;
  }

  function position(mesh: number, instance: number, step: number): Matrix4 {
    const cell = mesh * options.instances + instance;
    return matrix.makeTranslation(cell % columns + 0.5 + (instance === 0 ? (step % 2) * 0.25 : 0), Math.floor(cell / columns) + 0.5, 0);
  }

  function build(config: CaseConfig): BuiltCase {
    const scene = new Scene();
    const material: Material | Material[] = config.groups ? materials : materials[0];
    const added: Array<InstancedMesh | InstancedMesh2> = [];
    for (let m = 0; m < options.meshes; m++) {
      let geometry: BufferGeometry = shared;
      if (!config.sharedGeometry) {
        geometry = createGeometry();
        geometries.push(geometry);
      }
      if (!config.groups) geometry = geometry === shared ? plainGeometry : geometry;
      if (config.mesh2) {
        const mesh = new InstancedMesh2(geometry, material, { capacity: options.instances });
        mesh.addInstances(options.instances, (instance, id) => {
          instance.position.setFromMatrixPosition(position(m, id, 0));
        });
        meshes2.push(mesh);
        added.push(mesh);
      } else {
        const mesh = new InstancedMesh(geometry, material, options.instances);
        for (let id = 0; id < options.instances; id++) mesh.setMatrixAt(id, position(m, id, 0));
        meshes.push(mesh);
        added.push(mesh);
      }
    }
    scene.add(...added);
    return {
      config,
      scene,
      samples: [],
      frame(step) {
        if (!config.moving) return;
        for (let m = 0; m < added.length; m++) {
          const mesh = added[m];
          mesh.setMatrixAt(0, position(m, 0, step));
          if (!config.mesh2) {
            const attribute = (mesh as InstancedMesh).instanceMatrix;
            attribute.clearUpdateRanges();
            attribute.addUpdateRange(0, 16);
            attribute.needsUpdate = true;
          }
        }
      }
    };
  }

  try {
    prepareInstancedRenderer(renderer);
    renderer.setRenderTarget(target);
    const built = configs.map(build);
    const images = new Map<string, Uint8Array>();
    for (const item of built) {
      item.frame(1);
      renderer.render(item.scene, camera);
      const pixels = new Uint8Array(SIZE * SIZE * 4);
      renderer.readRenderTargetPixels(target, 0, 0, SIZE, SIZE, pixels);
      if (gl.getError() !== gl.NO_ERROR) throw new Error(`WebGL error in ${item.config.name}`);
      const key = `${String(item.config.groups)}-${String(item.config.moving)}`;
      const reference = images.get(key);
      if (reference === undefined) images.set(key, pixels);
      else if (!reference.every((value, i) => value === pixels[i])) throw new Error(`${item.config.name} differs from its InstancedMesh reference`);
    }
    for (let step = 0; step < options.warmup; step++) {
      for (const item of built) {
        item.frame(step);
        renderer.render(item.scene, camera);
      }
    }
    let step = 0;
    for (let sample = 0; sample < options.samples; sample++) {
      for (const item of built) {
        gl.finish();
        const start = performance.now();
        for (let frame = 0; frame < options.frames; frame++) {
          item.frame(step++);
          renderer.render(item.scene, camera);
        }
        item.samples.push((performance.now() - start) / options.frames);
      }
    }
    return {
      userAgent: navigator.userAgent,
      gpu,
      indexAttribute: Object.hasOwn(shared.attributes, 'ezim2Id'),
      cases: built.map((item) => {
        const draws = options.meshes * (item.config.groups ? 2 : 1);
        const frameMedian = median(item.samples);
        return {
          name: item.config.name,
          draws,
          frameMs: { median: frameMedian, min: Math.min(...item.samples), max: Math.max(...item.samples) },
          drawUs: frameMedian * 1000 / draws
        };
      })
    };
  } finally {
    for (const mesh of meshes2) {
      mesh._matrixBuffer.adapter.dispose();
      mesh._indexBuffer.adapter.dispose();
    }
    for (const mesh of meshes) mesh.dispose();
    uninstallInstancedRenderer();
    renderer.setRenderTarget(null);
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
    target.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}

Object.assign(window, { runClassicDraw });
