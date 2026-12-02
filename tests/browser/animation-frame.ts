/**
 * Resolves after two animation frames. three.js node renderers advance `NodeFrame.frameId` only in their own
 * `requestAnimationFrame` loop, and once-per-frame updates (shadow maps of a light and camera) skip a second render in the same
 * frame. Probes that change a scene between manual renders wait for a new frame so those updates run again.
 */
export async function nextAnimationFrame(): Promise<void> {
  for (let i = 0; i < 2; i++) {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        resolve();
      });
    });
  }
}
