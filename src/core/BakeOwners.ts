import type { InstancedMesh2 } from './InstancedMesh2.js';

/** @internal Meshes playing a bake, held weakly: each one recomputes its bounds when the bake gets frames. */
export class BakeOwners {
  private readonly _refs = new Set<WeakRef<InstancedMesh2>>();

  public add(ref: WeakRef<InstancedMesh2>): void {
    this._refs.add(ref);
  }

  public delete(ref: WeakRef<InstancedMesh2>): void {
    this._refs.delete(ref);
  }

  /** Meshes still alive; forgets collected meshes. */
  public collect(): InstancedMesh2[] {
    const refs = Array.from(this._refs);
    const owners: InstancedMesh2[] = [];

    for (let i = 0, l = refs.length; i < l; i++) {
      const owner = refs[i].deref();

      if (owner === undefined) {
        this._refs.delete(refs[i]);
      } else {
        owners.push(owner);
      }
    }

    return owners;
  }

  /** Recomputes the bounds of every mesh still alive, after frames were added to the bake. */
  public refresh(): void {
    const owners = this.collect();

    for (let i = 0, l = owners.length; i < l; i++) {
      owners[i].refreshBakeBounds();
    }
  }
}
