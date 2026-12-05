import { describe, expect, it, vi } from 'vitest';
import { BakeOwners } from '../../src/core/BakeOwners.js';
import type { InstancedMesh2 } from '../../src/index.js';

describe('bake owners', () => {
  it('refreshes the meshes still alive, once each, and forgets collected ones', () => {
    const owners = new BakeOwners();
    const refreshBakeBounds = vi.fn();
    let target: { refreshBakeBounds: () => void } | undefined = { refreshBakeBounds };
    const ref = { deref: () => target } as unknown as WeakRef<InstancedMesh2>;
    owners.add(ref);
    owners.add(ref);
    owners.refresh();
    expect(refreshBakeBounds).toHaveBeenCalledOnce();
    target = undefined;
    owners.refresh();
    target = { refreshBakeBounds };
    owners.refresh();
    expect(refreshBakeBounds).toHaveBeenCalledOnce();
  });

  it('stops refreshing deleted meshes', () => {
    const owners = new BakeOwners();
    const refreshBakeBounds = vi.fn();
    const ref = { deref: () => ({ refreshBakeBounds }) } as unknown as WeakRef<InstancedMesh2>;
    owners.add(ref);
    owners.delete(ref);
    owners.refresh();
    expect(refreshBakeBounds).not.toHaveBeenCalled();
  });
});
