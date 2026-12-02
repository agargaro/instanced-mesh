import { WebGLRenderer } from 'three';

/** WebGL constants, state queries and buffer calls used by preparation and draw-index attributes, without GPU work. */
export function createGLStub(): WebGL2RenderingContext {
  return {
    ARRAY_BUFFER: 0x8892,
    DYNAMIC_DRAW: 0x88e8,
    UNSIGNED_INT: 0x1405,
    TEXTURE_2D: 0x0de1,
    TEXTURE0: 0x84c0,
    COLOR_WRITEMASK: 0x0c23,
    MAX_TEXTURE_SIZE: 0x0d33,
    getParameter: (name: number) => (name === 0x0c23 ? [true, true, true, true] : 16384),
    colorMask: () => undefined,
    createBuffer: () => ({}),
    bindBuffer: () => undefined,
    bufferData: () => undefined,
    bufferSubData: () => undefined,
    deleteBuffer: () => undefined
  } as unknown as WebGL2RenderingContext;
}

/** CPU-only classic renderer: enough for preparation, construction and draw scopes, never for rendering. */
export function classicRenderer(gl = createGLStub()): WebGLRenderer {
  const properties = new WeakMap<object, object>();
  return Object.assign(Object.create(WebGLRenderer.prototype) as WebGLRenderer, {
    isWebGLRenderer: true,
    dispose: () => undefined,
    getContext: () => gl,
    info: { render: { frame: 0 } },
    properties: {
      get(object: object): object {
        let value = properties.get(object);
        if (value === undefined) {
          value = {};
          properties.set(object, value);
        }
        return value;
      }
    },
    state: {
      activeTexture: () => undefined,
      bindTexture: () => undefined,
      pixelStorei: () => undefined,
      useProgram: () => true
    },
    capabilities: { maxTextures: 16, maxTextureSize: 16384 }
  });
}
