import {
  BoxGeometry, BufferGeometry, Color, ConeGeometry, CylinderGeometry, Float32BufferAttribute, IcosahedronGeometry, LatheGeometry, PlaneGeometry,
  Vector2, Vector3
} from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { createRandom, hash3 } from '../shared/random.js';

/**
 * Geometries of one kind of object. Detailed geometries have two groups, drawn with two materials: the structure (lit, vertex
 * colors) and the glass of lit windows and lamps (unlit, glowing). Shadow proxies are closed shapes with only the structure.
 */
export interface Levels {
  detail: BufferGeometry;
  /** View geometry of far instances. */
  simple: BufferGeometry;
  /** Shadow proxy of instances near the camera. */
  shadow: BufferGeometry;
  /** Shadow proxy of far instances; `null`: the near proxy for every distance. */
  shadowFar: BufferGeometry | null;
}

const stone = 0xd2c4ae;
const plinth = 0x857a6d;
const plaster = 0xeadbc2;
const terracotta = 0xa9573f;
const ridgeTiles = 0x8a4130;
const wood = 0x5a3a26;
const iron = 0x25272c;
const litGlass = 0xffa04c;
const lampGlass = 0xffdcaa;

const _color = new Color();
const _a = new Vector3();
const _b = new Vector3();

/** Removes the uvs and paints `hex`, varied per vertex by up to `variation` (equal positions get equal colors). */
function paint(geometry: BufferGeometry, hex: number, variation = 0.08): BufferGeometry {
  if (geometry.hasAttribute('uv')) geometry.deleteAttribute('uv');
  const position = geometry.getAttribute('position');
  const colors = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i++) {
    const shade = 1 - variation / 2 + hash3(position.getX(i), position.getY(i), position.getZ(i)) * variation;
    _color.setHex(hex).multiplyScalar(shade).toArray(colors, i * 3);
  }
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  return geometry;
}

function box(width: number, height: number, depth: number, x: number, y: number, z: number, hex: number, variation?: number): BufferGeometry {
  return paint(new BoxGeometry(width, height, depth).translate(x, y, z), hex, variation);
}

/** A flat polygon from points listed counterclockwise as seen from its front: a triangle or a quad. */
function polygon(points: readonly number[], hex: number): BufferGeometry {
  const count = points.length / 3;
  _a.set(points[3] - points[0], points[4] - points[1], points[5] - points[2]);
  _b.set(points[6] - points[0], points[7] - points[1], points[8] - points[2]);
  _a.cross(_b).normalize();
  const normals: number[] = [];
  for (let i = 0; i < count; i++) normals.push(_a.x, _a.y, _a.z);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(points, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  geometry.setIndex(count === 3 ? [0, 1, 2] : [0, 1, 2, 0, 2, 3]);
  return paint(geometry, hex, 0.04);
}

/** One geometry with a group per non-empty list, in order: structure, then glass. */
function withGroups(structure: BufferGeometry[], glass: BufferGeometry[]): BufferGeometry {
  const parts = [mergeGeometries(structure)];
  if (glass.length > 0) parts.push(mergeGeometries(glass));
  const geometry = mergeGeometries(parts, true);
  for (const part of [...structure, ...glass, ...parts]) part.dispose();
  return geometry;
}

function merged(parts: BufferGeometry[]): BufferGeometry {
  const geometry = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  return geometry;
}

/** A house type: a plastered block with a gable roof, windows on every side and a door on the front (+z). */
interface HouseStyle {
  width: number;
  depth: number;
  floors: number;
  /** Window columns on the front and back, and on the sides. */
  columns: number;
  sideColumns: number;
  /** Roof slope in radians. */
  pitch: number;
  /** Position of the chimney along the ridge; `null`: none. */
  chimney: number | null;
  shutters: number;
}

/** Narrow two-floor house, tall three-floor house, wide two-floor house. */
const houseStyles: HouseStyle[] = [
  { width: 6.2, depth: 7, floors: 2, columns: 2, sideColumns: 1, pitch: 0.5, chimney: 1.5, shutters: 0x55705c },
  { width: 4.8, depth: 7.2, floors: 3, columns: 1, sideColumns: 2, pitch: 0.56, chimney: null, shutters: 0x4d6274 },
  { width: 8.6, depth: 7.6, floors: 2, columns: 3, sideColumns: 2, pitch: 0.44, chimney: -2.3, shutters: 0x74563c }
];

const floorHeight = 3.1;
const plinthTop = 0.4;
/** The plinth goes below the ground, so houses on the slope never float. */
const plinthBottom = -2.6;

/** A window or door slot on a side: 0 front (+z), 1 right (+x), 2 back, 3 left. */
interface Opening {
  side: number;
  u: number;
  v: number;
  lit: boolean;
}

/** Moves parts built on the plane z = 0, facing +z, onto side `side` of the house. */
function toSide(parts: BufferGeometry[], side: number, style: HouseStyle): void {
  const angle = (side * Math.PI) / 2;
  const distance = side % 2 === 0 ? style.depth / 2 : style.width / 2;
  for (const part of parts) part.rotateY(angle).translate(Math.sin(angle) * distance, 0, Math.cos(angle) * distance);
}

/** Windows of every floor and side, lit at random; the front ground floor keeps the middle for the door. */
function planOpenings(style: HouseStyle, seed: number): Opening[] {
  const random = createRandom(seed);
  const openings: Opening[] = [];
  for (let side = 0; side < 4; side++) {
    const length = side % 2 === 0 ? style.width : style.depth;
    const columns = side % 2 === 0 ? style.columns : style.sideColumns;
    for (let floor = 0; floor < style.floors; floor++) {
      for (let column = 0; column < columns; column++) {
        const u = (column + 0.5 - columns / 2) * (length / columns);
        if (side === 0 && floor === 0 && Math.abs(u) < 1.3) continue;
        openings.push({ side, u, v: plinthTop + floor * floorHeight + 1.7, lit: random() < 0.4 });
      }
    }
  }
  return openings;
}

function wallTop(style: HouseStyle): number {
  return plinthTop + style.floors * floorHeight;
}

function rise(style: HouseStyle): number {
  return (style.depth / 2) * Math.tan(style.pitch);
}

/** The block from the bottom of the plinth to the eaves, in one color. */
function body(style: HouseStyle): BufferGeometry {
  const top = wallTop(style);
  return box(style.width, top - plinthBottom, style.depth, 0, (top + plinthBottom) / 2, 0, plaster);
}

/**
 * A slab of curved tiles (coppi): `width` across the slope (x), `length` down it (z), `thickness` under the tiles. Each tile is a
 * bump of six segments with its own shade; edges and underside are darker. About 780 triangles for a 7 m roof side.
 */
function tiledSlab(width: number, length: number, thickness: number): BufferGeometry {
  const tile = 0.34;
  const bump = 0.09;
  const segments = 6;
  const columns = Math.round(width / tile) * segments;
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const index: number[] = [];
  const edge = new Color(terracotta).multiplyScalar(0.55);
  const z = length / 2;
  const bottom = -thickness / 2;
  const top = thickness / 2;

  function vertex(x: number, y: number, vz: number, nx: number, ny: number, nz: number, color: Color): number {
    positions.push(x, y, vz);
    normals.push(nx, ny, nz);
    colors.push(color.r, color.g, color.b);
    return positions.length / 3 - 1;
  }

  /** Height of the tiles at column `k` of the tile that starts at column `first`. */
  function height(k: number, first: number): number {
    return top + bump * Math.sin((Math.PI * (k - first)) / segments);
  }

  // Top: one smooth bump of quads per tile, each tile with its own shade.
  for (let first = 0; first < columns; first += segments) {
    _color.setHex(terracotta).multiplyScalar(0.8 + hash3(first, 7, 3) * 0.4);
    const start = positions.length / 3;
    for (let k = first; k <= first + segments; k++) {
      const x = -width / 2 + (k * width) / columns;
      const slope = ((bump * Math.PI) / ((segments * width) / columns)) * Math.cos((Math.PI * (k - first)) / segments);
      const norm = Math.hypot(slope, 1);
      vertex(x, height(k, first), z, -slope / norm, 1 / norm, 0, _color);
      vertex(x, height(k, first), -z, -slope / norm, 1 / norm, 0, _color);
    }
    for (let k = 0; k < segments; k++) {
      const a = start + k * 2;
      index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }

  // Eave and ridge edges follow the tiles; underside and ends are flat.
  for (const sign of [1, -1]) {
    for (let k = 0; k < columns; k++) {
      const first = k - (k % segments);
      const x0 = -width / 2 + (k * width) / columns;
      const x1 = -width / 2 + ((k + 1) * width) / columns;
      const a = vertex(x0, bottom, z * sign, 0, 0, sign, edge);
      const b = vertex(x1, bottom, z * sign, 0, 0, sign, edge);
      const c = vertex(x1, height(k + 1, first), z * sign, 0, 0, sign, edge);
      const d = vertex(x0, height(k, first), z * sign, 0, 0, sign, edge);
      if (sign > 0) index.push(a, b, c, a, c, d);
      else index.push(a, c, b, a, d, c);
    }
  }
  const x = width / 2;
  const quads = [
    [-x, bottom, -z, x, bottom, -z, x, bottom, z, -x, bottom, z, 0, -1, 0],
    [x, bottom, z, x, bottom, -z, x, top, -z, x, top, z, 1, 0, 0],
    [-x, bottom, -z, -x, bottom, z, -x, top, z, -x, top, -z, -1, 0, 0]
  ];
  for (const q of quads) {
    const start = positions.length / 3;
    for (let k = 0; k < 4; k++) vertex(q[k * 3], q[k * 3 + 1], q[k * 3 + 2], q[12], q[13], q[14], edge);
    index.push(start, start + 1, start + 2, start, start + 2, start + 3);
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  geometry.setIndex(index);
  return geometry;
}

/** Two roof slabs with overhangs, tiled or plain, and the plaster triangles that close the gables. */
function roof(style: HouseStyle, tiled: boolean): BufferGeometry[] {
  const top = wallTop(style);
  const overhang = 0.45;
  const thickness = 0.16;
  const run = style.depth / 2 + overhang;
  const length = run / Math.cos(style.pitch);
  const ridge = top + rise(style);
  const parts: BufferGeometry[] = [];
  for (const sign of [1, -1]) {
    const slab = tiled ? tiledSlab(style.width + 0.7, length, thickness) : paint(new BoxGeometry(style.width + 0.7, thickness, length), terracotta, 0.12);
    // The back slab is the front one turned half around the vertical axis.
    slab.rotateX(style.pitch);
    if (sign < 0) slab.rotateY(Math.PI);
    const y = ridge - (run * Math.tan(style.pitch)) / 2 + (Math.cos(style.pitch) * thickness) / 2;
    parts.push(slab.translate(0, y, (sign * run) / 2 + (sign * Math.sin(style.pitch) * thickness) / 2));
  }
  const x = style.width / 2;
  const z = style.depth / 2;
  parts.push(polygon([x, top, z, x, top, -z, x, ridge, 0], plaster), polygon([-x, top, -z, -x, top, z, -x, ridge, 0], plaster));
  return parts;
}

function chimney(style: HouseStyle): BufferGeometry[] {
  if (style.chimney === null) return [];
  const base = wallTop(style) + rise(style) / 2;
  return [box(0.85, 2.4, 0.85, style.chimney, base + 0.7, -style.depth / 4, 0xc9b9a2), box(1.05, 0.16, 1.05, style.chimney, base + 1.98, -style.depth / 4, plinth)];
}

/** A closed prism on top of the block, without overhangs: the cheapest roof that casts the right shadow. */
function roofProxy(style: HouseStyle): BufferGeometry[] {
  const top = wallTop(style);
  const ridge = top + rise(style);
  const x = style.width / 2;
  const z = style.depth / 2;
  return [
    polygon([-x, top, z, x, top, z, x, ridge, 0, -x, ridge, 0], terracotta),
    polygon([x, top, -z, -x, top, -z, -x, ridge, 0, x, ridge, 0], terracotta),
    polygon([x, top, z, x, top, -z, x, ridge, 0], plaster),
    polygon([-x, top, -z, -x, top, z, -x, ridge, 0], plaster)
  ];
}

const flowers = [0xd23a48, 0xe46a8c, 0xf2e2cf, 0xd8573a];

/** A terracotta box of geraniums under a window. */
function flowerBox(u: number, v: number, structure: BufferGeometry[]): void {
  structure.push(box(1.15, 0.24, 0.3, u, v - 1.0, 0.2, 0x8f4a32));
  for (let i = 0; i < 7; i++) {
    const x = u - 0.48 + i * 0.16;
    const leaf = i % 2 === 0;
    const hex = leaf ? 0x3d6633 : flowers[Math.floor(hash3(x, v, i) * flowers.length)];
    // Polyhedra have no index; the other parts do, and merged parts must match.
    const blossom = paint(new IcosahedronGeometry(leaf ? 0.13 : 0.1, 0).translate(x, v - 0.8 + (leaf ? 0 : 0.06), 0.2 + (i % 3) * 0.03), hex, 0.15);
    structure.push(mergeVertices(blossom));
  }
}

/** Glass and open shutters for a lit window, often with flowers; closed shutters for a dark one. Sill and lintel for both. */
function windowParts(opening: Opening, shutters: number, structure: BufferGeometry[], glass: BufferGeometry[]): void {
  const { u, v } = opening;
  if (opening.lit) {
    glass.push(paint(new PlaneGeometry(1, 1.45).translate(u, v, 0.04), litGlass, 0.3));
    structure.push(box(0.55, 1.55, 0.07, u - 0.82, v, 0.05, shutters), box(0.55, 1.55, 0.07, u + 0.82, v, 0.05, shutters));
    if (hash3(u, v, opening.side) < 0.7) flowerBox(u, v, structure);
  } else {
    structure.push(box(1.12, 1.55, 0.08, u, v, 0.05, shutters));
  }
  structure.push(box(1.36, 0.12, 0.3, u, v - 0.84, 0.12, stone), box(1.3, 0.16, 0.14, u, v + 0.85, 0.07, stone));
}

/** Door with a stone lintel and a lamp above it. */
function doorParts(structure: BufferGeometry[], glass: BufferGeometry[]): void {
  structure.push(
    box(1.25, 2.35, 0.14, 0, plinthTop + 1.175, 0.05, wood),
    box(1.6, 0.2, 0.2, 0, plinthTop + 2.45, 0.08, stone),
    box(0.08, 0.08, 0.32, 0, plinthTop + 2.78, 0.16, iron)
  );
  glass.push(box(0.24, 0.32, 0.24, 0, plinthTop + 2.98, 0.32, lampGlass, 0));
}

function houseDetail(style: HouseStyle, openings: Opening[]): BufferGeometry {
  const top = wallTop(style);
  const structure = [
    box(style.width + 0.24, plinthTop - plinthBottom, style.depth + 0.24, 0, (plinthTop + plinthBottom) / 2, 0, plinth),
    box(style.width, top - plinthTop, style.depth, 0, (top + plinthTop) / 2, 0, plaster, 0.06),
    // Stone band under the eaves.
    box(style.width + 0.1, 0.22, style.depth + 0.36, 0, top - 0.11, 0, stone),
    ...roof(style, true),
    box(style.width + 0.8, 0.2, 0.42, 0, top + rise(style) + 0.24, 0, ridgeTiles),
    ...chimney(style)
  ];
  const glass: BufferGeometry[] = [];
  for (let side = 0; side < 4; side++) {
    const sideStructure: BufferGeometry[] = [];
    const sideGlass: BufferGeometry[] = [];
    for (const opening of openings) if (opening.side === side) windowParts(opening, style.shutters, sideStructure, sideGlass);
    if (side === 0) doorParts(sideStructure, sideGlass);
    toSide(sideStructure, side, style);
    toSide(sideGlass, side, style);
    structure.push(...sideStructure);
    glass.push(...sideGlass);
  }
  return withGroups(structure, glass);
}

/** The block, the roof and flat windows: lit glass or closed shutters, as on the detailed house. */
function houseSimple(style: HouseStyle, openings: Opening[]): BufferGeometry {
  const structure = [body(style), ...roof(style, false)];
  const glass: BufferGeometry[] = [];
  for (let side = 0; side < 4; side++) {
    const sideStructure: BufferGeometry[] = [];
    const sideGlass: BufferGeometry[] = [];
    for (const opening of openings) {
      if (opening.side !== side) continue;
      if (opening.lit) sideGlass.push(paint(new PlaneGeometry(1, 1.45).translate(opening.u, opening.v, 0.04), litGlass, 0.3));
      else sideStructure.push(paint(new PlaneGeometry(1.12, 1.55).translate(opening.u, opening.v, 0.04), style.shutters));
    }
    if (side === 0) {
      sideStructure.push(paint(new PlaneGeometry(1.25, 2.35).translate(0, plinthTop + 1.175, 0.04), wood));
      sideGlass.push(paint(new PlaneGeometry(0.24, 0.32).translate(0, plinthTop + 2.98, 0.3), lampGlass, 0));
    }
    toSide(sideStructure, side, style);
    toSide(sideGlass, side, style);
    structure.push(...sideStructure);
    glass.push(...sideGlass);
  }
  return withGroups(structure, glass);
}

/** Levels of a house kind and its footprint: `width` along the street (x), `depth` across it (z). */
export interface HouseKind extends Levels {
  width: number;
  depth: number;
}

/**
 * Every house kind: each style with two patterns of lit windows. Near shadows keep the roof overhangs and the chimney (about
 * 50 triangles), far shadows are a block and a prism (16); the detailed houses have 2,500 to 4,000.
 */
export function createHouseKinds(): HouseKind[] {
  const kinds: HouseKind[] = [];
  for (let i = 0; i < houseStyles.length * 2; i++) {
    const style = houseStyles[i % houseStyles.length];
    const openings = planOpenings(style, 17 + i * 31);
    kinds.push({
      detail: houseDetail(style, openings),
      simple: houseSimple(style, openings),
      shadow: merged([body(style), ...roof(style, false), ...chimney(style)]),
      shadowFar: merged([body(style), ...roofProxy(style)]),
      width: style.width,
      depth: style.depth
    });
  }
  return kinds;
}

/** A slender crown pointed at both ends: radius along the height, as a lathe profile. */
function crownProfile(rings: number, base: number, height: number, radius: number): Vector2[] {
  const points: Vector2[] = [];
  for (let i = 0; i <= rings; i++) {
    const t = i / rings;
    points.push(new Vector2(radius * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.72)), 0.85), base + t * height));
  }
  return points;
}

/** Dark green from the bottom to a lighter top, with a small variation per vertex. */
function paintCrown(geometry: BufferGeometry, base: number, height: number): BufferGeometry {
  if (geometry.hasAttribute('uv')) geometry.deleteAttribute('uv');
  const position = geometry.getAttribute('position');
  const colors = new Float32Array(position.count * 3);
  const bottom = new Color(0x1c3322);
  const top = new Color(0x3d6136);
  for (let i = 0; i < position.count; i++) {
    const y = position.getY(i);
    const shade = 0.85 + hash3(position.getX(i), y, position.getZ(i)) * 0.3;
    _color.copy(bottom).lerp(top, Math.min(Math.max((y - base) / height, 0), 1)).multiplyScalar(shade).toArray(colors, i * 3);
  }
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  return geometry;
}

function crown(rings: number, segments: number, base: number, height: number, radius: number, jitter: number): BufferGeometry {
  const geometry = new LatheGeometry(crownProfile(rings, base, height, radius), segments);
  const position = geometry.getAttribute('position');
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const y = position.getY(i);
    const z = position.getZ(i);
    const scale = 1 + (hash3(x, y, z) * 2 - 1) * jitter;
    position.setXYZ(i, x * scale, y, z * scale);
  }
  geometry.computeVertexNormals();
  return paintCrown(geometry, base, height);
}

/**
 * Cypress: detailed crown and trunk (about 470 triangles), a coarse crown for far views and near shadows (the same geometry, so
 * the main and shadow lists share one level mesh), a spindle for far shadows.
 */
export function createCypressLevels(): Levels {
  const trunk = paint(new CylinderGeometry(0.14, 0.2, 1.1, 6).translate(0, 0.55, 0), wood, 0.1);
  const coarse = crown(4, 6, 0.5, 10.7, 1.15, 0);
  return {
    detail: merged([crown(14, 16, 0.7, 10.5, 1.15, 0.12), trunk]),
    simple: coarse,
    shadow: coarse,
    shadowFar: crown(2, 4, 0.5, 10.7, 1.1, 0)
  };
}

/** Wrought-iron street lamp with a glowing head; its shadow is a thin box. */
export function createLampLevels(): Levels {
  const head = (): BufferGeometry => box(0.3, 0.42, 0.3, 0, 3.95, 0, lampGlass, 0);
  return {
    detail: withGroups([
      paint(new CylinderGeometry(0.16, 0.21, 0.36, 8).translate(0, 0.18, 0), iron),
      paint(new CylinderGeometry(0.05, 0.075, 3.4, 8).translate(0, 2.06, 0), iron),
      box(0.36, 0.06, 0.36, 0, 3.72, 0, iron),
      paint(new ConeGeometry(0.3, 0.32, 4).rotateY(Math.PI / 4).translate(0, 4.32, 0), iron)
    ], [head()]),
    simple: withGroups([box(0.12, 3.74, 0.12, 0, 1.87, 0, iron)], [head()]),
    shadow: box(0.14, 4.4, 0.14, 0, 2.2, 0, iron),
    shadowFar: null
  };
}

/** Bell tower of the plaza, standing on y = 0: structure and glowing belfry in two groups. */
export function createTowerGeometry(): BufferGeometry {
  const structure = [
    box(6, 1.6, 6, 0, 0.3, 0, plinth),
    box(4.8, 19, 4.8, 0, 10.6, 0, 0xdcc9ab, 0.06),
    box(5.3, 0.4, 5.3, 0, 20.3, 0, stone),
    box(5, 4.2, 5, 0, 22.6, 0, 0xdcc9ab, 0.06),
    box(5.5, 0.45, 5.5, 0, 24.9, 0, stone),
    paint(new ConeGeometry(3.9, 5, 4).rotateY(Math.PI / 4).translate(0, 27.6, 0), terracotta, 0.1)
  ];
  const glass: BufferGeometry[] = [];
  for (let side = 0; side < 4; side++) {
    const angle = (side * Math.PI) / 2;
    for (const u of [-1.05, 1.05]) {
      const opening = paint(new PlaneGeometry(1.2, 2.6).translate(u, 22.5, 2.52), litGlass, 0.2).rotateY(angle);
      glass.push(opening);
    }
    structure.push(box(1.4, 1.7, 0.1, 0, 15.5, 2.42, wood).rotateY(angle));
  }
  return withGroups(structure, glass);
}

/**
 * Paper lantern centered on the origin: a rounded white body (the material gives it its glow) between two dark wooden rims.
 * Drawn with vertex colors.
 */
export function createLanternGeometry(): BufferGeometry {
  const profile = [[0, -0.31], [0.14, -0.3], [0.26, -0.2], [0.31, 0], [0.26, 0.2], [0.14, 0.3], [0, 0.31]];
  const points: Vector2[] = [];
  for (const [x, y] of profile) points.push(new Vector2(x, y));
  const paper = paint(new LatheGeometry(points, 16), 0xffffff, 0.1);
  const rim = 0x140e0a;
  return merged([
    paper,
    paint(new CylinderGeometry(0.17, 0.17, 0.07, 12).translate(0, 0.31, 0), rim, 0),
    paint(new CylinderGeometry(0.17, 0.17, 0.07, 12).translate(0, -0.31, 0), rim, 0)
  ]);
}
