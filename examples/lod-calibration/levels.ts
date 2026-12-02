import { BufferAttribute } from 'three';
import type { BufferGeometry } from 'three';
import { simplify, simplifyReady } from '@three.ez/simplify-geometry';

/** Appearance errors of the quality range of `@three.ez/simplify-geometry` 0.0.1, which 1.0 no longer exports. */
const qualityRangeLOD = [0.004, 0.01, 0.035, 0.07];
import type { CalibrationModel } from './model.js';

/** Parameters of `@three.ez/simplify-geometry` for one level. */
export interface SimplifySettings {
  /** Fraction of the triangles to aim for: 0 keeps as few as the error allows, 1 keeps the model as it is. */
  ratio: number;
  /** Largest error allowed, relative to the largest side of the model (in model units with `errorAbsolute`). */
  error: number;
  lockBorder: boolean;
  /** Removes small disconnected parts. */
  prune: boolean;
  sparse: boolean;
  errorAbsolute: boolean;
}

/** A simplified level and the screen size under which `addLOD` uses it (projected radius over half the view height). */
export interface LevelSettings extends SimplifySettings {
  screen: number;
}

export interface SimplifiedGeometry {
  geometry: BufferGeometry;
  triangles: number;
  /** Error reached by meshoptimizer, in model units. */
  error: number;
}

export interface CalibrationExport {
  model: string;
  /** Vertical field of view used to convert screen sizes into the `distance` of each level. */
  fov: number;
  /** Bounding-sphere radius of the base level: the `r` of the screen-size metric, at instance scale 1. */
  radius: number;
  /** View height and pixel error of `pixelError`. */
  referenceHeight: number;
  base: SimplifySettings & { triangles: number };
  levels: Array<LevelSettings & { triangles: number; resultError: number; pixelError: number; distance: number }>;
}

export const DEFAULT_BASE: SimplifySettings = { ratio: 0.5, error: 1, lockBorder: true, prune: false, sparse: false, errorAbsolute: false };

/** The levels of the baked armies: quality range, the farthest pruned. */
export function createDefaultLevels(): LevelSettings[] {
  const screens = [0.2, 0.15, 0.1, 0.05];
  return screens.map((screen, i) => ({
    screen, ratio: 0, error: qualityRangeLOD[i], lockBorder: false, prune: i === screens.length - 1, sparse: false, errorAbsolute: false
  }));
}

/** A new level after `previous`: half its screen size and twice its error. */
export function createNextLevel(previous: LevelSettings | undefined): LevelSettings {
  if (previous === undefined) return { screen: 0.2, ratio: 0, error: 0.01, lockBorder: false, prune: false, sparse: false, errorAbsolute: false };
  return { ...previous, screen: previous.screen / 2, error: Math.min(previous.error * 2, 1) };
}

/** Identifies the geometry a configuration produces: the screen size is not part of it. */
export function simplifyKey(settings: SimplifySettings): string {
  return `${String(settings.ratio)}|${String(settings.error)}|${String(settings.lockBorder)}|${String(settings.prune)}|${String(settings.sparse)}|${String(settings.errorAbsolute)}`;
}

/** A copy of the model with the triangles meshoptimizer keeps; with `ratio >= 1` the model itself, unchanged. */
export async function simplifyModel(model: CalibrationModel, settings: SimplifySettings): Promise<SimplifiedGeometry> {
  const source = model.geometry;
  const index = source.getIndex();
  const position = source.getAttribute('position');
  if (index === null || !(index.array instanceof Uint32Array) || !(position.array instanceof Float32Array)) {
    throw new Error('Simplification needs a 32-bit index and float positions.');
  }
  if (settings.ratio >= 1) return { geometry: source.clone(), triangles: index.count / 3, error: 0 };

  await simplifyReady();
  const [indices, error] = simplify(index.array, position.array, settings);
  const geometry = source.clone();
  geometry.setIndex(new BufferAttribute(indices, 1));
  return { geometry, triangles: indices.length / 3, error: settings.errorAbsolute ? error : error * model.extent };
}

/** Pixels an error of `error` model units covers on a view `height` pixels tall, for a model of `radius` drawn at `screen`. */
export function getPixelError(error: number, screen: number, radius: number, height: number): number {
  return error * screen / radius * height / 2;
}

/** The screen size at which an error of `error` model units covers `pixels` pixels; `Infinity` without error. */
export function getScreenForPixelError(error: number, pixels: number, radius: number, height: number): number {
  return error > 0 ? 2 * pixels * radius / (error * height) : Infinity;
}

/** Reads the settings of an exported calibration, keeping the defaults for missing or invalid values. */
export function parseCalibration(json: unknown): { base: SimplifySettings; levels: LevelSettings[] } {
  const data = json as Partial<CalibrationExport> | null;
  if (data === null || typeof data !== 'object' || !Array.isArray(data.levels)) throw new Error('Not a LOD calibration: no levels.');
  const base = readSettings(data.base, DEFAULT_BASE);
  const levels = data.levels.map((level: Partial<LevelSettings>) => {
    const fallback = createNextLevel(undefined);
    return { ...readSettings(level, fallback), screen: readNumber(level.screen, fallback.screen) };
  });
  return { base, levels };
}

function readSettings(value: Partial<SimplifySettings> | undefined, fallback: SimplifySettings): SimplifySettings {
  const source = value ?? {};
  return {
    ratio: readNumber(source.ratio, fallback.ratio),
    error: readNumber(source.error, fallback.error),
    lockBorder: readBoolean(source.lockBorder, fallback.lockBorder),
    prune: readBoolean(source.prune, fallback.prune),
    sparse: readBoolean(source.sparse, fallback.sparse),
    errorAbsolute: readBoolean(source.errorAbsolute, fallback.errorAbsolute)
  };
}

function readNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}
