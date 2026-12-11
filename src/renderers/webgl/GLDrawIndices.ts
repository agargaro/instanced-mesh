import type { BufferGeometry, Mesh } from 'three';
import { GLBufferAttribute } from 'three';
import type { Node } from 'three/webgpu';
import type { DrawIndexBuffer, DrawIndexAdapter } from '../../core/DrawIndexBuffer.js';

/** @internal */
export interface GLDrawIndexAttributeJSON {
  itemSize: number;
  type: string;
  array: number[];
  normalized: boolean;
}

export interface DrawIndexAttributeFlags {
  readonly isDrawIndexAttribute?: boolean;
}

/** @internal Geometry attribute holding the stable ID of each draw slot, read by the classic instancing shader. */
export const drawIdAttributeName = 'ezim2Id';
export const drawIdGLSL = `int( ${drawIdAttributeName} )`;

const elementSize = 4;

/** @internal */
export class GLDrawIndexAttribute extends GLBufferAttribute implements DrawIndexAttributeFlags {
  public readonly isDrawIndexAttribute = true;
  public readonly isInstancedBufferAttribute = true;
  public readonly meshPerAttribute = 1;
  public capacity = 0;
  /** Meshes drawing this geometry, disposed ones included; the attribute leaves the geometry with the last one. */
  public users = 0;
  /** Meshes not disposed; the storage is released with the last one. */
  public active = 0;
  public uploadedBy: GLDrawIndices | null = null;
  public uploadedVersion = -1;
  public uploadedReversed = false;

  public constructor(buffer: WebGLBuffer, type: number) {
    super(buffer, type, 1, elementSize, 0);
  }

  /** Empty attribute, so `Object3D.toJSON` does not throw when it writes `instanceMatrix`; the serialization patch omits it. */
  public toJSON(): GLDrawIndexAttributeJSON {
    return { itemSize: 1, type: 'Uint32Array', array: [], normalized: false };
  }
}

/** @internal */
export class GLDrawIndexAttributes {
  private readonly _gl: WebGL2RenderingContext;
  private readonly _attributes = new WeakMap<BufferGeometry, GLDrawIndexAttribute>();

  public constructor(gl: WebGL2RenderingContext) {
    this._gl = gl;
  }

  /** Registers a mesh drawing `geometry`; an active mesh needs storage for `length` indices. */
  public acquire(geometry: BufferGeometry, length: number, active: boolean): GLDrawIndexAttribute {
    let attribute = this._attributes.get(geometry);
    if (attribute === undefined) {
      const gl = this._gl;
      attribute = new GLDrawIndexAttribute(this.createBuffer(0), gl.UNSIGNED_INT);
      this._attributes.set(geometry, attribute);
      defineDrawIdAttribute(geometry, attribute);
    }
    attribute.users++;
    if (active) {
      this.activate(attribute, length);
    }

    return attribute;
  }

  /** Marks a disposed mesh as drawing again and grows the storage for `length` indices. */
  public activate(attribute: GLDrawIndexAttribute, length: number): void {
    attribute.active++;
    this.reserve(attribute, length);
  }

  /** Marks a mesh as disposed; the last active mesh releases the storage and keeps an empty buffer object. */
  public deactivate(attribute: GLDrawIndexAttribute): void {
    if (--attribute.active === 0) {
      this.releaseStorage(attribute);
    }
  }

  /** Grows the GPU storage of the same buffer object, so vertex array objects stay valid; contents are uploaded again. */
  public reserve(attribute: GLDrawIndexAttribute, length: number): void {
    if (length <= attribute.capacity) return;
    const gl = this._gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, attribute.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, length * elementSize, gl.DYNAMIC_DRAW);
    attribute.capacity = length;
    attribute.count = length;
    attribute.uploadedBy = null;
  }

  public upload(attribute: GLDrawIndexAttribute, owner: GLDrawIndices, buffer: DrawIndexBuffer, count: number): void {
    const version = buffer.version;
    const reversed = buffer.reversed;
    if (attribute.uploadedBy === owner && attribute.uploadedVersion === version && attribute.uploadedReversed === reversed) return;
    const gl = this._gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, attribute.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, buffer.array, 0, count);
    attribute.uploadedBy = owner;
    attribute.uploadedVersion = version;
    attribute.uploadedReversed = reversed;
  }

  /** Unregisters a mesh that no longer draws `geometry`; the last one removes the attribute from it. */
  public release(geometry: BufferGeometry, attribute: GLDrawIndexAttribute, active: boolean): void {
    if (active) {
      attribute.active--;
    }

    if (--attribute.users !== 0) {
      if (active && attribute.active === 0) {
        this.releaseStorage(attribute);
      }

      return;
    }

    this._attributes.delete(geometry);
    if (getDrawIdAttribute(geometry) === attribute) {
      geometry.deleteAttribute(drawIdAttributeName);
    }

    this._gl.deleteBuffer(attribute.buffer);
  }

  private releaseStorage(attribute: GLDrawIndexAttribute): void {
    const gl = this._gl;

    gl.bindBuffer(gl.ARRAY_BUFFER, attribute.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, 0, gl.DYNAMIC_DRAW);
    attribute.capacity = 0;
    attribute.count = 0;
    attribute.uploadedBy = null;
  }

  private createBuffer(length: number): WebGLBuffer {
    const gl = this._gl;
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, length * elementSize, gl.DYNAMIC_DRAW);
    return buffer;
  }
}

/** @internal */
export class GLDrawIndices implements DrawIndexAdapter {
  private readonly _buffer: DrawIndexBuffer;
  private readonly _attributes: GLDrawIndexAttributes;
  private _geometry: BufferGeometry;
  private _attribute: GLDrawIndexAttribute;
  private _active = true;
  private _registered = true;
  /** Set while the mesh is disposed: its `instanceMatrix` then hides the shared attribute from three.js. */
  public disposing = false;

  public constructor(buffer: DrawIndexBuffer, owner: Mesh, attributes: GLDrawIndexAttributes) {
    const geometry = owner.geometry;
    this._buffer = buffer;
    this._attributes = attributes;
    this._geometry = geometry;
    this._attribute = attributes.acquire(geometry, 0, true);
  }

  public get attribute(): GLDrawIndexAttribute {
    return this._attribute;
  }

  public resize(): void {
    if (this._active) {
      this._attributes.reserve(this._attribute, this._buffer.array.length);
    }
  }

  /** Uploads the drawn prefix right before the draw, reversed in place for the other direction; defines the attribute again if the geometry lost it. */
  public prepare(count: number, reversed: boolean): void {
    if (count === 0) return;
    const buffer = this._buffer;

    if (!this._active) {
      this.activate();
    }

    const geometry = this._geometry;
    const attribute = this._attribute;

    if (getDrawIdAttribute(geometry) !== attribute) {
      defineDrawIdAttribute(geometry, attribute);
    }

    buffer.orient(count, reversed);
    this._attributes.upload(attribute, this, buffer, count);
  }

  public attach(geometry: BufferGeometry): void {
    if (geometry === this._geometry) return;
    const attributes = this._attributes;
    const active = this._active;
    const attribute = attributes.acquire(geometry, this._buffer.array.length, active);

    if (this._registered) {
      attributes.release(this._geometry, this._attribute, active);
    }

    this._geometry = geometry;
    this._attribute = attribute;
    this._registered = true;
  }

  public createNode(_index: Node<'uint'>): Node<'uint'> {
    throw new Error('Classic WebGL draw indices have no node access.');
  }

  public createIdVarying(_id: Node<'uint'>, _name: string): Node<'uint'> {
    throw new Error('Classic WebGL draw indices have no node access.');
  }

  /** Releases the storage with the last active mesh of the geometry; the next draw activates the indices again. */
  public dispose(): void {
    if (!this._active) return;
    this._active = false;
    this._attributes.deactivate(this._attribute);
  }

  /** Unregisters the mesh from its geometry, whose last user removes the attribute and deletes its buffer object. */
  public detach(): void {
    if (!this._registered) return;
    this._registered = false;
    this._attributes.release(this._geometry, this._attribute, this._active);
    this._active = false;
  }

  private activate(): void {
    const attributes = this._attributes;
    const length = this._buffer.array.length;

    this._active = true;
    if (this._registered) {
      attributes.activate(this._attribute, length);
      return;
    }

    this._attribute = attributes.acquire(this._geometry, length, true);
    this._registered = true;
  }
}

function getDrawIdAttribute(geometry: BufferGeometry): unknown {
  return (geometry.attributes as Record<string, unknown>)[drawIdAttributeName];
}

function defineDrawIdAttribute(geometry: BufferGeometry, attribute: GLDrawIndexAttribute): void {
  Object.defineProperty(geometry.attributes, drawIdAttributeName, { value: attribute, writable: true, enumerable: false, configurable: true });
}
