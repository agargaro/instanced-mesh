import type { Camera } from 'three';

import type { InstancedMesh2 } from './InstancedMesh2.js';

/** One level of a LOD list. */
export interface LODLevel {
  /** Distance from which the level is used, or fraction of the view height under which it is used. Unused for level 0. */
  readonly metric: number;
  /** Fraction of `metric` that relaxes the threshold while an instance uses this level, in `[0, 1)`. */
  readonly hysteresis: number;
  /** The mesh that draws the instances of this level. */
  readonly object: InstancedMesh2;
}

/** Levels of one LOD list, ordered from the most detailed. */
export interface LODRenderList {
  readonly levels: readonly LODLevel[];
}

/** LOD configuration of an `InstancedMesh2`. */
export interface LODInfo {
  /** Levels of main passes; level 0 is the owner mesh. `null` without levels. */
  readonly render: LODRenderList | null;
  /** Levels of shadow passes. `null` without levels: shadow passes then use `render`. */
  readonly shadowRender: LODRenderList | null;
  /** Meshes drawing the levels, one per geometry; the first one is the owner. */
  readonly objects: readonly InstancedMesh2[];
}

/** @internal Maximum number of levels per list, bounded by the hysteresis state type. */
export const maxLODLevels = 255;

/** @internal */
export class LODLevelData implements LODLevel {
  public constructor(public metric: number, public hysteresis: number, public readonly object: InstancedMesh2) {}
}

/** @internal */
export class LODCameraState {
  public constructor(public readonly camera: WeakRef<Camera>, public levelById: Uint8Array) {}
}

/** @internal */
export class LODList implements LODRenderList {
  public readonly levels: LODLevelData[] = [];
  public hasHysteresis = false;
  public readonly cameraStates: LODCameraState[] = [];
  public thresholds = new Float64Array(0);
  public relaxedThresholds = new Float64Array(0);
  public counts = new Uint32Array(0);
  public state: Uint8Array | null = null;
  public sizeFactor = 0;
  public readonly arrays: Uint32Array[] = [];
}

/** @internal */
export class LODInfoData implements LODInfo {
  public render: LODList | null = null;
  public shadowRender: LODList | null = null;
  public readonly objects: InstancedMesh2[];

  public constructor(owner: InstancedMesh2) {
    this.objects = [owner];
  }

  public getPassList(camera: Camera, cameraLOD: Camera): LODList | null {
    const shadowRender = this.shadowRender;

    return cameraLOD !== camera && shadowRender !== null ? shadowRender : this.render;
  }
}
