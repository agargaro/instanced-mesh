import type { Camera } from 'three';
import type { NodeFrame } from 'three/webgpu';
import type { InstanceBuffer } from '../../../core/InstanceBuffer.js';
import type { InstancedMesh2 } from '../../../core/InstancedMesh2.js';
import type { NodeRendererInternals } from '../../../install/ThreeInternals.js';
import { assertRendererContextActive } from '../../RendererContext.js';
import { getSkinInfluences } from '../../../utils/skinAttributes.js';
import { disposeRenderObjects } from '../../../install/node/RenderObjectRegistry.js';
import { getShadowPassCamera } from '../../../install/node/ShadowPass.js';
import { InstanceMatrixHistory } from './InstanceMatrixHistory.js';
import { InstancedMesh2AdapterBase } from './InstancedMesh2AdapterBase.js';

/** @internal */
export class NodeInstancedMesh2Adapter extends InstancedMesh2AdapterBase {
  private _history: InstanceMatrixHistory | null = null;

  public override resetInstance(id: number): void {
    InstanceMatrixHistory.get(this.mesh._matrixBuffer)?.reset(id);
  }

  /** Disposes the mesh's render objects so their graphs are rebuilt with the new inputs, without dispatching its `dispose` event. */
  public override invalidateShader(): void {
    disposeRenderObjects(this.mesh);
  }

  /** Checks the skin influence count: three.js calls it before looking up the render object, so this very draw can rebuild. */
  public beforeRender(): void {
    const mesh = this.mesh;
    const built = mesh._builtSkinInfluences;

    if (built === 0 || getSkinInfluences(mesh) === built) return;

    mesh._builtSkinInfluences = 0;
    this.invalidateShader();
  }

  public getPreviousMatrix(): InstanceBuffer {
    if (this._history === null) {
      assertRendererContextActive(this.context);
      this._history = InstanceMatrixHistory.acquire(this.mesh._matrixBuffer, this.mesh);
    }
    return this._history.previous;
  }

  /** Publishes, captures and uploads previous-frame matrices; runs before the matrix buffer is uploaded. */
  public prepareHistory(frameId: number): void {
    this._history?.prepare(frameId, this.mesh._indexBuffer.array, this.mesh.count);
  }

  /** Releases this history consumer; the last consumer releases history resources, never source buffers. */
  public dispose(): void {
    this._history?.release();
    this._history = null;
  }
}

/** @internal */
function nodeAdapter(mesh: InstancedMesh2): NodeInstancedMesh2Adapter {
  return mesh._adapter as NodeInstancedMesh2Adapter;
}

/** @internal Previous-frame matrices read by the instance graph of the mesh. */
export function previousInstanceMatrix(mesh: InstancedMesh2): InstanceBuffer {
  return nodeAdapter(mesh).getPreviousMatrix();
}

/**
 * @internal Selects and prepares the draw of the current render object, in `OnObjectUpdate`.
 * Previous-frame matrices are prepared first: uploading the matrices clears the changes the history reads.
 */
export function updateInstance(frame: NodeFrame): void {
  const adapter = nodeAdapter(frame.object as InstancedMesh2);
  const camera = frame.camera as Camera;
  const material = frame.material;
  const transparent = material !== null && material.transparent;
  adapter.prepareSelection(camera, frame.renderId, getShadowPassCamera() ?? camera, transparent);
  if ((frame.renderer as unknown as NodeRendererInternals)._precompilationState === null) {
    adapter.prepareHistory(frame.frameId);
  }

  adapter.prepareDraw(transparent);
}
