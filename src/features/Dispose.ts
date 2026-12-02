import { InstancedMesh2 } from '../core/InstancedMesh2.js';
import type { InstanceBuffer } from '../core/InstanceBuffer.js';

declare module '../core/InstancedMesh2.js' {
  interface InstancedMesh2 {
    /** @internal */ disposeResources(): void;
  }
}

InstancedMesh2.prototype.disposeResources = function (this: InstancedMesh2) {
  this._adapter.dispose();
  this._indexBuffer.adapter.dispose();
  if (this._lodOwner !== null) return;

  this._matrixBuffer.adapter.dispose();
  disposeBuffer(this._colorBuffer);
  disposeBuffer(this._boneBuffer);
  disposeBuffer(this._morphBuffer);
  disposeBuffer(this._uniformBuffer);
  disposeBuffer(this._animationBuffer);
  disposeLevels(this);
};

function disposeBuffer(buffer: InstanceBuffer | null): void {
  if (buffer !== null) {
    buffer.adapter.dispose();
  }
}

function disposeLevels(owner: InstancedMesh2): void {
  const info = owner._LODInfo;

  if (info === null) return;

  const objects = info.objects;

  for (let i = 0, l = objects.length; i < l; i++) {
    if (objects[i] !== owner) {
      objects[i].dispose();
    }
  }
}
