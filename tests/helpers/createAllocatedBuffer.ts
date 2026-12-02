import { Mesh } from 'three';
import { DrawIndexBuffer } from '../../src/core/DrawIndexBuffer.js';
import { InstanceBuffer } from '../../src/core/InstanceBuffer.js';

export function createAllocatedBuffer(itemSize: number, capacity: number): InstanceBuffer {
  const buffer = new InstanceBuffer(itemSize, 0);
  buffer.increaseCapacity(capacity);
  return buffer;
}

export function createDrawIndexBuffer(capacity: number): DrawIndexBuffer {
  return new DrawIndexBuffer(new Mesh(), capacity);
}
