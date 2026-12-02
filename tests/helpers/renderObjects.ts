import type { Object3D } from 'three';

/** The fields of a three.js render object the render object registry reads. */
export interface FakeRenderObject {
  object: Object3D;
  onObjectDispose: () => void;
  dispose(): void;
}

/**
 * Stand-in for a three.js 0.187.0 render object built for `object`: as `RenderObject`, it listens to the object's `dispose` event
 * until it is disposed, and its `dispose` removes that listener first. `onDispose` runs at each disposal.
 */
export function fakeRenderObject(object: Object3D, onDispose: () => void = () => undefined): FakeRenderObject {
  const renderObject: FakeRenderObject = {
    object,
    onObjectDispose: () => {
      renderObject.dispose();
    },
    dispose: () => {
      object.removeEventListener('dispose' as never, renderObject.onObjectDispose);
      onDispose();
    }
  };
  object.addEventListener('dispose' as never, renderObject.onObjectDispose);
  return renderObject;
}

/**
 * Counts, when called, the render objects of `object` disposed since `watchRenderObjects`: three.js render objects listen to the
 * object's `dispose` event until they are disposed, so the listeners registered now and removed later are disposed render objects.
 */
export function watchRenderObjects(object: Object3D): () => number {
  const listeners = (object as unknown as { _listeners?: Record<string, (() => void)[] | undefined> })._listeners?.['dispose'] ?? [];
  const watched = listeners.slice();

  return () => watched.filter((listener) => !object.hasEventListener('dispose' as never, listener)).length;
}

/** Whether a render object still listens to its object, as three.js render objects do until they are disposed. */
export function isLiveRenderObject(renderObject: FakeRenderObject): boolean {
  return renderObject.object.hasEventListener('dispose' as never, renderObject.onObjectDispose);
}
