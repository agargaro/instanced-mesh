import { Matrix4, Vector3 } from 'three';
import type { Quaternion } from 'three';

const rotation = new Matrix4();
const x = new Vector3();
const y = new Vector3();
const z = new Vector3();

/** Decomposes supported TRS matrices, including zero scales. */
export function decomposeTRS(matrix: Matrix4, position: Vector3, quaternion: Quaternion, scale: Vector3): void {
  const e = matrix.elements;
  x.set(e[0], e[1], e[2]);
  y.set(e[4], e[5], e[6]);
  z.set(e[8], e[9], e[10]);
  let sx = x.length();
  const sy = y.length(), sz = z.length();
  if (sx !== 0 && sy !== 0 && sz !== 0) {
    const determinant = x.x * (y.y * z.z - z.y * y.z) - y.x * (x.y * z.z - z.y * x.z) + z.x * (x.y * y.z - y.y * x.z);
    if (determinant < 0) {
      sx = -sx;
    }
  }
  position.set(e[12], e[13], e[14]);
  scale.set(sx, sy, sz);
  if (sx === 0 && sy === 0 && sz === 0) {
    quaternion.identity();
    return;
  }
  if (sx !== 0) {
    x.multiplyScalar(1 / sx);
  }

  if (sy !== 0) {
    y.multiplyScalar(1 / sy);
  }

  if (sz !== 0) {
    z.multiplyScalar(1 / sz);
  }

  if (sx === 0) {
    if (sy === 0) {
      perpendicular(z, y);
      x.crossVectors(y, z);
    } else if (sz === 0) {
      perpendicular(y, z);
      x.crossVectors(y, z);
    } else {
      x.crossVectors(y, z).normalize();
    }
  } else if (sy === 0) {
    if (sz === 0) {
      perpendicular(x, z);
    }

    y.crossVectors(z, x).normalize();
  } else if (sz === 0) {
    z.crossVectors(x, y).normalize();
  }

  rotation.makeBasis(x, y, z);
  quaternion.setFromRotationMatrix(rotation);
}

/** Decomposes the stored affine rows of a TRS matrix at a valid instance ID without copying them. */
export function decomposeTRSFromArray(e: ArrayLike<number>, instanceId: number, position: Vector3, quaternion: Quaternion, scale: Vector3): void {
  const offset = instanceId * 12;
  x.set(e[offset], e[offset + 4], e[offset + 8]);
  y.set(e[offset + 1], e[offset + 5], e[offset + 9]);
  z.set(e[offset + 2], e[offset + 6], e[offset + 10]);
  let sx = x.length();
  const sy = y.length(), sz = z.length();
  if (sx !== 0 && sy !== 0 && sz !== 0) {
    const determinant = x.x * (y.y * z.z - z.y * y.z) - y.x * (x.y * z.z - z.y * x.z) + z.x * (x.y * y.z - y.y * x.z);
    if (determinant < 0) {
      sx = -sx;
    }
  }
  position.set(e[offset + 3], e[offset + 7], e[offset + 11]);
  scale.set(sx, sy, sz);
  if (sx === 0 && sy === 0 && sz === 0) {
    quaternion.identity();
    return;
  }
  if (sx !== 0) {
    x.multiplyScalar(1 / sx);
  }

  if (sy !== 0) {
    y.multiplyScalar(1 / sy);
  }

  if (sz !== 0) {
    z.multiplyScalar(1 / sz);
  }

  if (sx === 0) {
    if (sy === 0) {
      perpendicular(z, y);
      x.crossVectors(y, z);
    } else if (sz === 0) {
      perpendicular(y, z);
      x.crossVectors(y, z);
    } else {
      x.crossVectors(y, z).normalize();
    }
  } else if (sy === 0) {
    if (sz === 0) {
      perpendicular(x, z);
    }

    y.crossVectors(z, x).normalize();
  } else if (sz === 0) {
    z.crossVectors(x, y).normalize();
  }

  rotation.makeBasis(x, y, z);
  quaternion.setFromRotationMatrix(rotation);
}

function perpendicular(axis: Vector3, target: Vector3): void {
  if (Math.abs(axis.x) < Math.abs(axis.y)) {
    target.set(0, -axis.z, axis.y).normalize();
  } else {
    target.set(-axis.z, 0, axis.x).normalize();
  }
}
