import { prepareInstancedRenderer } from '../../src/install/Installation.js';
import { classicRenderer } from './classicRenderer.js';

export function prepareBufferContext(): void {
  prepareInstancedRenderer(classicRenderer());
}
