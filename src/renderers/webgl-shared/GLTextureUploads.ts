import type { DataTexture, TypedArray } from 'three';
import type { InstanceBuffer } from '../../core/InstanceBuffer.js';
import type { RendererContext } from '../RendererContext.js';
import type { ColorMaskState } from '../../install/webgl-shared/ColorMask.js';
import type { TextureUploadState } from '../../install/ThreeInternals.js';
import type { TextureUploadStrategy } from '../adapters/buffer/TextureInstanceData.js';
import { assertRendererContextActive } from '../RendererContext.js';
import { GLScatter } from './GLScatter.js';

export interface TextureUploadImage {
  data: TypedArray;
  width: number;
  height: number;
}

const channels = 4;

export abstract class GLTextureUploads implements TextureUploadStrategy {
  private _scatter: GLScatter | null = null;

  protected constructor(private readonly _context: RendererContext, private readonly _colorMask: ColorMaskState) {}

  public uploadRange(texture: DataTexture, start: number, end: number): boolean {
    const resource = this.getUploadResource(texture);

    if (resource === undefined) return false;

    uploadTexels(this.bind(resource, texture.unpackAlignment), getImage(texture), start, end);

    return true;
  }

  /** Without float render targets, or with more records than the staging texture holds, the changed range is uploaded instead. */
  public scatter(texture: DataTexture, buffer: InstanceBuffer): boolean {
    const resource = this.getUploadResource(texture);

    if (resource === undefined) return false;

    const gl = this.bind(resource, texture.unpackAlignment);

    const image = getImage(texture);

    if (this.getScatter(gl).scatter(resource, image.width, image.height, this.getUnit(), buffer)) return true;

    const changes = buffer.changes;
    const texelsPerInstance = buffer.itemSize / channels;

    return this.uploadRange(texture, changes.rangeStart * texelsPerInstance, (changes.rangeEnd + 1) * texelsPerInstance);
  }

  public release(texture: DataTexture): void {
    const resource = this._scatter === null ? undefined : this.getResource(texture);

    if (resource !== undefined) {
      this._scatter?.release(resource);
    }
  }

  public dispose(): void {
    this._scatter?.dispose();
    this._scatter = null;
  }

  private getUploadResource(texture: DataTexture): WebGLTexture | undefined {
    assertRendererContextActive(this._context);

    return this.getResource(texture);
  }

  private getScatter(gl: WebGL2RenderingContext): GLScatter {
    return this._scatter ??= new GLScatter(gl, this._colorMask);
  }

  protected abstract getResource(texture: DataTexture): WebGLTexture | undefined;

  /** Binds `resource` on the upload unit through the renderer's state, sets the unpack state and returns the context. */
  protected abstract bind(resource: WebGLTexture, alignment: number): WebGL2RenderingContext;

  /** Index of the upload texture unit, the last one. */
  protected abstract getUnit(): number;
}

/** Binds `resource` on `unit` and sets the unpack flags of one upload, as three.js does before each of its uploads. */
export function bindForUpload(gl: WebGL2RenderingContext, state: TextureUploadState, unit: number, resource: WebGLTexture, alignment: number): void {
  state.activeTexture(gl.TEXTURE0 + unit);
  state.bindTexture(gl.TEXTURE_2D, resource, gl.TEXTURE0 + unit);
  state.pixelStorei(gl.UNPACK_ALIGNMENT, alignment);
  state.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  state.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  state.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
}

// eslint-disable-next-line max-lines-per-function -- hot path: runs on every range upload
function uploadTexels(gl: WebGL2RenderingContext, image: TextureUploadImage, start: number, end: number): void {
  const width = image.width;
  const firstRow = Math.floor(start / width);
  const lastRow = Math.floor((end - 1) / width);
  const startColumn = start - firstRow * width;
  const endColumn = end - lastRow * width;

  if (firstRow === lastRow) {
    uploadRect(gl, image, startColumn, firstRow, end - start, 1);
    return;
  }

  const wholeStart = startColumn === 0 ? firstRow : firstRow + 1;
  const wholeEnd = endColumn === width ? lastRow + 1 : lastRow;

  if (startColumn !== 0) {
    uploadRect(gl, image, startColumn, firstRow, width - startColumn, 1);
  }

  if (wholeEnd > wholeStart) {
    uploadRect(gl, image, 0, wholeStart, width, wholeEnd - wholeStart);
  }

  if (endColumn !== width) {
    uploadRect(gl, image, 0, lastRow, endColumn, 1);
  }
}

function uploadRect(gl: WebGL2RenderingContext, image: TextureUploadImage, x: number, y: number, width: number, height: number): void {
  gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, width, height, gl.RGBA, gl.FLOAT, image.data, (y * image.width + x) * channels);
}

function getImage(texture: DataTexture): TextureUploadImage {
  const image = texture.image;

  if (!hasTextureData(image)) throw new Error('Texture upload requires CPU data.');

  return image;
}

function hasTextureData(image: DataTexture['image']): image is TextureUploadImage {
  return image.data !== null;
}
