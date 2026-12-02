import type { Object3D } from 'three';
import type { NodeRenderObject } from '../ThreeInternals.js';

/** Render objects whose node graphs were built for each InstancedMesh2, recorded by the render cache key patch. */
const renderObjects = new WeakMap<Object3D, NodeRenderObject[]>();

/** Records a render object whose graph is built; drops the recorded ones three.js disposed since. */
export function recordRenderObject(renderObject: NodeRenderObject): void {
  const object = renderObject.object;

  if (!isLive(object, renderObject)) return;

  let list = renderObjects.get(object);

  if (list === undefined) {
    list = [];
    renderObjects.set(object, list);
  } else {
    removeDisposed(object, list);
  }

  if (list.indexOf(renderObject) === -1) {
    list.push(renderObject);
  }
}

/** Disposes the built render objects of `object` without dispatching its `dispose` event. */
export function disposeRenderObjects(object: Object3D): void {
  const list = renderObjects.get(object);

  if (list === undefined) return;

  renderObjects.delete(object);

  for (let i = 0, l = list.length; i < l; i++) {
    const renderObject = list[i];

    if (isLive(object, renderObject)) {
      renderObject.dispose();
    }
  }
}

function isLive(object: Object3D, renderObject: NodeRenderObject): boolean {
  return object.hasEventListener('dispose', renderObject.onObjectDispose);
}

function removeDisposed(object: Object3D, list: NodeRenderObject[]): void {
  let kept = 0;

  for (let i = 0, l = list.length; i < l; i++) {
    const renderObject = list[i];

    if (isLive(object, renderObject)) {
      list[kept++] = renderObject;
    }
  }

  list.length = kept;
}
