import { afterEach, beforeEach, vi } from 'vitest';
import { getRendererContext } from '../../src/install/ActiveInstallation.js';
import { uninstallInstancedRenderer } from '../../src/install/Installation.js';
import { prepareBufferContext } from './prepareBufferContext.js';
import { TestBufferAdapter } from './TestBufferAdapter.js';

export function setupBufferContext(): void {
  beforeEach(() => {
    prepareBufferContext();
    vi.spyOn(getRendererContext(), 'createDataAdapter').mockImplementation((buffer) => new TestBufferAdapter(buffer));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    uninstallInstancedRenderer();
  });
}
