import { vec3, vec4 } from 'three/tsl';
import type { Node } from 'three/webgpu';
import type { InstanceItemReader } from '../core/InstanceBuffer.js';

export type AffineRows = [Node<'vec4'>, Node<'vec4'>, Node<'vec4'>];

/** The first three rows of an item, each read once into a variable. */
export function readAffineRows(reader: InstanceItemReader): AffineRows {
  return [reader.row(0).toVar(), reader.row(1).toVar(), reader.row(2).toVar()];
}

/** Rows initialized to zero, to sum weighted rows into. */
export function zeroAffineRows(): AffineRows {
  return [vec4(0).toVar(), vec4(0).toVar(), vec4(0).toVar()];
}

/** Transforms a point with one dot product per row. */
export function transformPoint(rows: AffineRows, point: Node<'vec3'>): Node<'vec3'> {
  const p = vec4(point, 1);

  return vec3(rows[0].dot(p), rows[1].dot(p), rows[2].dot(p));
}

/** Transforms a direction by the upper 3x3. */
export function transformDirection(rows: AffineRows, direction: Node<'vec3'>): Node<'vec3'> {
  return vec3(rows[0].xyz.dot(direction), rows[1].xyz.dot(direction), rows[2].xyz.dot(direction));
}

/** As three.js `transformNormal`: divided by the squared column lengths, then by the upper 3x3. */
export function transformNormal(rows: AffineRows, normal: Node<'vec3'>): Node<'vec3'> {
  const x = rows[0].xyz;
  const y = rows[1].xyz;
  const z = rows[2].xyz;

  return transformDirection(rows, normal.div(x.mul(x).add(y.mul(y)).add(z.mul(z))));
}
