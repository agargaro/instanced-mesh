import { Matrix4, MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Scene } from 'three';
import { RenderPipeline } from 'three/webgpu';
import type { UniformNode, WebGPURenderer } from 'three/webgpu';
import { mrt, output, pass, uniform, vec4, velocity } from 'three/tsl';
import { InstancedMesh2 } from '../../src/index.js';
import { InstanceMatrixHistory } from '../../src/renderers/adapters/mesh/InstanceMatrixHistory.js';
import { runExample } from '../shared/example.js';
import { Random } from '../shared/random.js';
import { trackUploads } from './uploads.js';

type Pattern = 'contiguous' | 'clustered' | 'sparse' | 'random';
type View = 'color' | 'velocity';

const sides = { '65,536': 256, '262,144': 512, '1,048,576': 1024 };
const patterns: Pattern[] = ['contiguous', 'clustered', 'sparse', 'random'];
const clusterSize = 256;
const idleColor = 0x263b49;
const updatedColor = 0x62d6bb;

function getSide(): number {
  const value = Number(new URLSearchParams(location.search).get('side'));
  return value === 256 || value === 1024 ? value : 512;
}

/** IDs written each frame: a block of rows, clusters of consecutive IDs spread over the grid, evenly strided IDs or seeded random IDs. */
function createIds(pattern: Pattern, updated: number, count: number): Uint32Array {
  const ids = new Uint32Array(updated);
  if (pattern === 'contiguous') {
    for (let i = 0; i < updated; i++) ids[i] = i;
  } else if (pattern === 'clustered') {
    const clusters = Math.ceil(updated / clusterSize);
    const stride = Math.floor(count / clusters);
    for (let i = 0; i < updated; i++) ids[i] = Math.min(Math.floor(i / clusterSize) * stride + (i % clusterSize), count - 1);
  } else if (pattern === 'sparse') {
    for (let i = 0; i < updated; i++) ids[i] = Math.floor(i * count / updated);
  } else {
    const random = new Random(updated);
    for (let i = 0; i < updated; i++) ids[i] = Math.floor(random.next() * count);
  }
  return ids;
}

runExample(({ renderer, backend, gui }) => {
  const side = getSide();
  const count = side * side;
  const scene = new Scene();
  const camera = new OrthographicCamera(-side * 0.55, side * 0.55, side * 0.55, -side * 0.55, 0.1, 20);
  camera.position.z = 10;

  const tiles = new InstancedMesh2(new PlaneGeometry(1, 1), new MeshBasicMaterial(), { capacity: count });
  tiles.addInstances(count, (instance, id) => {
    instance.position.set(id % side - (side - 1) / 2, Math.floor(id / side) - (side - 1) / 2, 0);
    instance.scale.setScalar(0.8);
    tiles.setColorAt(id, idleColor);
  });
  tiles.perObjectFrustumCulled = false;
  scene.add(tiles);
  const matrices = tiles.matricesBuffer;

  const config = { side, pattern: 'sparse' as Pattern, updated: 1000, speed: 4 };
  const timings = { updateMs: 0, renderMs: 0 };
  const uploads = { matrices: 'none', matricesMB: 0, previous: 'none', previousMB: 0 };
  const view = { mode: 'color' as View };
  const matrix = new Matrix4();
  const matrixUploads = trackUploads(matrices);
  let previousUploads: ReturnType<typeof trackUploads> | null = null;
  let ids: Uint32Array = new Uint32Array(0);
  let highlighted: Uint32Array = new Uint32Array(0);
  let updateTime = 0;
  let renderTime = 0;
  let frames = 0;
  let sampleStart = performance.now();

  function select(): void {
    for (let i = 0, l = highlighted.length; i < l; i++) tiles.setColorAt(highlighted[i], idleColor);
    for (let i = 0, l = ids.length; i < l; i++) tiles.setMatrixAt(ids[i], matrix.makeScale(0.8, 0.8, 1).setPosition(ids[i] % side - (side - 1) / 2, Math.floor(ids[i] / side) - (side - 1) / 2, 0));
    ids = createIds(config.pattern, Math.min(config.updated, count), count);
    for (let i = 0, l = ids.length; i < l; i++) tiles.setColorAt(ids[i], updatedColor);
    highlighted = ids;
  }

  /** Velocity view: the scene pass writes velocities, shown as |x| in red and |y| in green over a dimmed color. */
  function createVelocityPipeline(): { pipeline: RenderPipeline; gain: UniformNode<'float', number> } {
    const scenePass = pass(scene, camera);
    scenePass.setMRT(mrt({ output, velocity }));
    const gain = uniform(20000);
    const motion = scenePass.getTextureNode('velocity');
    const color = scenePass.getTextureNode('output');
    const pipeline = new RenderPipeline(renderer as WebGPURenderer, vec4(motion.xy.abs().mul(gain), 0, 1).add(color.mul(0.15)));
    return { pipeline, gain };
  }

  select();

  gui.add(config, 'side', sides).name('instances').onChange((value: number) => {
    const url = new URL(location.href);
    url.searchParams.set('side', String(value));
    location.href = url.href;
  });
  gui.add(matrices, 'partialUpdate').name('partialUpdate');
  gui.add(config, 'pattern', patterns).name('updated IDs').onChange(select);
  gui.add(config, 'updated', 0, count, 1).name('updated per frame').onFinishChange(select);
  gui.add(config, 'speed', 0, 10, 0.1).name('pulse speed');
  gui.add(tiles, 'perObjectFrustumCulled').name('per-instance culling');
  gui.add(timings, 'updateMs').name('setMatrixAt ms').disable().listen();
  gui.add(timings, 'renderMs').name('render CPU ms').disable().listen();

  const uploadFolder = gui.addFolder('Uploads in the last frame');
  uploadFolder.add(uploads, 'matrices').disable().listen();
  uploadFolder.add(uploads, 'matricesMB').name('matrices MB').disable().listen();

  const velocityView = backend === 'webgl' ? null : createVelocityPipeline();
  if (velocityView !== null) {
    const velocityFolder = gui.addFolder('Previous-frame matrices');
    velocityFolder.add(view, 'mode', ['color', 'velocity']).name('view');
    velocityFolder.add(velocityView.gain, 'value', 100, 100000, 100).name('velocity gain');
    velocityFolder.add(uploads, 'previous').name('previous upload').disable().listen();
    velocityFolder.add(uploads, 'previousMB').name('previous MB').disable().listen();
  }

  return {
    scene,
    camera,
    update: (_delta, elapsed) => {
      const start = performance.now();
      const phase = elapsed * config.speed;
      for (let i = 0, l = ids.length; i < l; i++) {
        const id = ids[i];
        const scale = 0.55 + 0.35 * Math.sin(phase + id * 0.01);
        tiles.setMatrixAt(id, matrix.makeScale(scale, scale, 1).setPosition(id % side - (side - 1) / 2, Math.floor(id / side) - (side - 1) / 2, 0));
      }
      updateTime += performance.now() - start;
    },
    render: () => {
      const start = performance.now();
      if (velocityView !== null && view.mode === 'velocity') velocityView.pipeline.render();
      else renderer.render(scene, camera);
      renderTime += performance.now() - start;
    },
    afterRender: () => {
      matrixUploads.endFrame();
      uploads.matrices = matrixUploads.report.kind;
      uploads.matricesMB = matrixUploads.report.megabytes;
      const history = previousUploads === null ? InstanceMatrixHistory.get(tiles._matrixBuffer) : undefined;
      if (history !== undefined) previousUploads = trackUploads(history.previous);
      if (previousUploads !== null) {
        previousUploads.endFrame();
        uploads.previous = previousUploads.report.kind;
        uploads.previousMB = previousUploads.report.megabytes;
      }

      frames++;
      const now = performance.now();
      if (now - sampleStart < 500) return;
      timings.updateMs = Math.round(updateTime / frames * 100) / 100;
      timings.renderMs = Math.round(renderTime / frames * 100) / 100;
      updateTime = renderTime = frames = 0;
      sampleStart = now;
    }
  };
});
