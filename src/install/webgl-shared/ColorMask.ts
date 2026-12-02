import { patchMethod } from '../MethodPatcher.js';

export class ColorMaskState {
  public red = true;
  public green = true;
  public blue = true;
  public alpha = true;
}

export function trackColorMask(gl: WebGL2RenderingContext): ColorMaskState {
  const state = new ColorMaskState();
  const mask = gl.getParameter(gl.COLOR_WRITEMASK) as boolean[];

  state.red = mask[0];
  state.green = mask[1];
  state.blue = mask[2];
  state.alpha = mask[3];
  patchMethod(gl, 'colorMask', (original) => function (this: WebGL2RenderingContext, red: boolean, green: boolean, blue: boolean, alpha: boolean): void {
    state.red = red;
    state.green = green;
    state.blue = blue;
    state.alpha = alpha;
    original.call(this, red, green, blue, alpha);
  });

  return state;
}
