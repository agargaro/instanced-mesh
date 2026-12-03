import type { InstanceBuffer } from '../../core/InstanceBuffer.js';
import type { ColorMaskState } from '../../install/webgl-shared/ColorMask.js';

/** Texels per row of the staging texture that holds the packed records, and its base-2 logarithm. */
const stagingWidth = 1024;
const stagingShift = 10;
/** Capabilities that would alter or drop the scattered texels. */
const fragmentCaps = ['BLEND', 'DEPTH_TEST', 'STENCIL_TEST', 'SCISSOR_TEST', 'RASTERIZER_DISCARD', 'SAMPLE_ALPHA_TO_COVERAGE', 'SAMPLE_COVERAGE', 'DITHER'] as const;

const vertexShader = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform usampler2D records;
uniform vec2 targetSize;
uniform int itemShift;
uniform int itemTexels;
uniform int recordTexels;
out float source;
void main() {
  int head = gl_InstanceID * recordTexels;
  int id = int(texelFetch(records, ivec2(head & ${String(stagingWidth - 1)}, head >> ${String(stagingShift)}), 0).r);
  int row = id >> itemShift;
  int column = (id - (row << itemShift)) * itemTexels + gl_VertexID;
  vec2 position = (vec2(float(column), float(row)) + 0.5) / targetSize * 2.0 - 1.0;
  gl_Position = vec4(position, 0.0, 1.0);
  gl_PointSize = 1.0;
  source = float(head + 1 + gl_VertexID);
}`;

const fragmentShader = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform usampler2D records;
in float source;
out vec4 color;
void main() {
  int texel = int(source + 0.5);
  color = uintBitsToFloat(texelFetch(records, ivec2(texel & ${String(stagingWidth - 1)}, texel >> ${String(stagingShift)}), 0));
}`;

export class GLScatter {
  private readonly _gl: WebGL2RenderingContext;
  private readonly _colorMask: ColorMaskState;
  private readonly _framebuffers = new Map<WebGLTexture, WebGLFramebuffer>();
  private _supported: boolean | null = null;
  private _maxStagingRows = 0;
  private _program: WebGLProgram | null = null;
  private _recordsLocation: WebGLUniformLocation | null = null;
  private _targetSizeLocation: WebGLUniformLocation | null = null;
  private _itemShiftLocation: WebGLUniformLocation | null = null;
  private _itemTexelsLocation: WebGLUniformLocation | null = null;
  private _recordTexelsLocation: WebGLUniformLocation | null = null;
  private _staging: WebGLTexture | null = null;
  private _stagingRows = 0;
  private _vao: WebGLVertexArrayObject | null = null;
  private _savedDrawFramebuffer: WebGLFramebuffer | null = null;
  private _savedReadFramebuffer: WebGLFramebuffer | null = null;
  private _savedProgram: WebGLProgram | null = null;
  private _savedVao: WebGLVertexArrayObject | null = null;
  private readonly _savedViewport = new Int32Array(4);
  private readonly _savedMask = [true, true, true, true];
  private readonly _savedCaps = new Uint8Array(fragmentCaps.length);

  /** `colorMask` is the mask of `gl` tracked since installation (see `trackColorMask`). */
  public constructor(gl: WebGL2RenderingContext, colorMask: ColorMaskState) {
    this._gl = gl;
    this._colorMask = colorMask;
  }

  /**
   * Scatters the listed instances of `buffer` into `target`, `width` by `height` texels with a power of two of items per row, bound on the texture unit `unit`.
   * @returns `false` without float render targets or when the records exceed the staging texture.
   */
  public scatter(target: WebGLTexture, width: number, height: number, unit: number, buffer: InstanceBuffer): boolean {
    if (!this.isSupported()) return false;

    const changes = buffer.changes;
    const recordTexels = changes.recordStride / 4;
    const texels = changes.count * recordTexels;

    if (texels > stagingWidth * this._maxStagingRows) return false;

    changes.pack(buffer.array);

    const itemTexels = changes.itemSize / 4;

    this.uploadRecords(changes.recordsUint, texels);
    this.save();
    this.draw(target, width, height, unit, itemTexels, recordTexels, changes.count);
    this.restore();
    this._gl.bindTexture(this._gl.TEXTURE_2D, target);

    return true;
  }

  /** Releases the framebuffer kept for `target`. */
  public release(target: WebGLTexture): void {
    const framebuffer = this._framebuffers.get(target);

    if (framebuffer === undefined) return;
    this._gl.deleteFramebuffer(framebuffer);
    this._framebuffers.delete(target);
  }

  public dispose(): void {
    const gl = this._gl;
    const framebuffers = Array.from(this._framebuffers.values());

    for (let i = 0, l = framebuffers.length; i < l; i++) {
      gl.deleteFramebuffer(framebuffers[i]);
    }

    gl.deleteProgram(this._program);
    gl.deleteTexture(this._staging);
    gl.deleteVertexArray(this._vao);
    this._framebuffers.clear();
    this._program = null;
    this._staging = null;
    this._stagingRows = 0;
    this._vao = null;
  }

  private isSupported(): boolean {
    if (this._supported === null) {
      const gl = this._gl;

      this._maxStagingRows = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
      this._supported = gl.getExtension('EXT_color_buffer_float') !== null;
      if (!this._supported) {
        console.warn('InstancedMesh2: EXT_color_buffer_float is not available; data textures upload the changed range instead of scattering.');
      }
    }

    return this._supported;
  }

  private uploadRecords(records: Uint32Array, texels: number): void {
    const gl = this._gl;
    const rows = Math.floor(texels / stagingWidth);
    const rest = texels - rows * stagingWidth;

    gl.bindTexture(gl.TEXTURE_2D, this.getStaging(Math.ceil(texels / stagingWidth)));
    if (rows > 0) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, stagingWidth, rows, gl.RGBA_INTEGER, gl.UNSIGNED_INT, records, 0);
    }

    if (rest > 0) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, rows, rest, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, records, rows * stagingWidth * 4);
    }
  }

  private getStaging(rows: number): WebGLTexture {
    if (this._staging !== null && this._stagingRows >= rows) return this._staging;

    const gl = this._gl;
    const height = Math.min(2 ** Math.ceil(Math.log2(rows)), this._maxStagingRows);
    const staging = gl.createTexture();

    gl.deleteTexture(this._staging);
    gl.bindTexture(gl.TEXTURE_2D, staging);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32UI, stagingWidth, height);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this._staging = staging;
    this._stagingRows = height;

    return staging;
  }

  /** Draws `itemTexels` points per record, one instance per record. */
  private draw(target: WebGLTexture, width: number, height: number, unit: number, itemTexels: number, recordTexels: number, records: number): void {
    const gl = this._gl;

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.getFramebuffer(target));
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.getProgram());
    gl.uniform1i(this._recordsLocation, unit);
    gl.uniform2f(this._targetSizeLocation, width, height);
    gl.uniform1i(this._itemShiftLocation, 31 - Math.clz32(width / itemTexels));
    gl.uniform1i(this._itemTexelsLocation, itemTexels);
    gl.uniform1i(this._recordTexelsLocation, recordTexels);
    gl.bindVertexArray(this._vao ??= gl.createVertexArray());
    gl.drawArraysInstanced(gl.POINTS, 0, itemTexels, records);
  }

  private getFramebuffer(target: WebGLTexture): WebGLFramebuffer {
    let framebuffer = this._framebuffers.get(target);

    if (framebuffer === undefined) {
      const gl = this._gl;

      framebuffer = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
      this._framebuffers.set(target, framebuffer);
    }

    return framebuffer;
  }

  private getProgram(): WebGLProgram {
    if (this._program !== null) return this._program;

    const gl = this._gl;
    const program = gl.createProgram();

    gl.attachShader(program, compileShader(gl, gl.VERTEX_SHADER, vertexShader));
    gl.attachShader(program, compileShader(gl, gl.FRAGMENT_SHADER, fragmentShader));
    gl.linkProgram(program);
    if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) throw new Error(`InstancedMesh2 scatter program: ${String(gl.getProgramInfoLog(program))}`);

    this._recordsLocation = gl.getUniformLocation(program, 'records');
    this._targetSizeLocation = gl.getUniformLocation(program, 'targetSize');
    this._itemShiftLocation = gl.getUniformLocation(program, 'itemShift');
    this._itemTexelsLocation = gl.getUniformLocation(program, 'itemTexels');
    this._recordTexelsLocation = gl.getUniformLocation(program, 'recordTexels');

    return this._program = program;
  }

  // eslint-disable-next-line max-lines-per-function -- hot path: runs on every scatter upload
  private save(): void {
    const gl = this._gl;
    const mask = this._colorMask;
    const savedMask = this._savedMask;
    const savedCaps = this._savedCaps;
    const program = gl.getParameter(gl.CURRENT_PROGRAM) as WebGLProgram | null;

    this._savedDrawFramebuffer = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    this._savedReadFramebuffer = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    this._savedProgram = program !== null && gl.getProgramParameter(program, gl.DELETE_STATUS) !== true ? program : null;
    this._savedVao = gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null;
    this._savedViewport.set(gl.getParameter(gl.VIEWPORT) as Int32Array);
    savedMask[0] = mask.red;
    savedMask[1] = mask.green;
    savedMask[2] = mask.blue;
    savedMask[3] = mask.alpha;
    for (let i = 0, l = fragmentCaps.length; i < l; i++) {
      savedCaps[i] = Number(gl.isEnabled(gl[fragmentCaps[i]]));
    }

    for (let i = 0, l = fragmentCaps.length; i < l; i++) {
      gl.disable(gl[fragmentCaps[i]]);
    }

    gl.colorMask(true, true, true, true);
  }

  private restore(): void {
    const gl = this._gl;
    const viewport = this._savedViewport;
    const mask = this._savedMask;

    for (let i = 0, l = fragmentCaps.length; i < l; i++) {
      if (this._savedCaps[i] === 1) {
        gl.enable(gl[fragmentCaps[i]]);
      }
    }

    gl.colorMask(mask[0], mask[1], mask[2], mask[3]);
    gl.bindVertexArray(this._savedVao);
    gl.useProgram(this._savedProgram);
    gl.viewport(viewport[0], viewport[1], viewport[2], viewport[3]);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this._savedDrawFramebuffer);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this._savedReadFramebuffer);
  }
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);

  if (shader === null) throw new Error('InstancedMesh2 scatter shader could not be created.');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS) !== true) throw new Error(`InstancedMesh2 scatter shader: ${String(gl.getShaderInfoLog(shader))}`);

  return shader;
}
