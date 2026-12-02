import { AnimationClip, Bone, BoxGeometry, Float32BufferAttribute, Object3D, Quaternion, QuaternionKeyframeTrack, Skeleton, Uint16BufferAttribute, Vector3 } from 'three';

/** Mixamo-like 65-bone hierarchy (the skeleton of the three.js Soldier model) under an armature. */
export interface SoldierRig {
  armature: Object3D;
  skeleton: Skeleton;
  /** Names of hands, fingers, feet and toes, as excluded by the skeleton example for far levels. */
  excluded: ReadonlySet<string>;
}

const fingers = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'];

export function createSoldierRig(): SoldierRig {
  const armature = new Object3D();
  armature.rotation.x = -Math.PI / 2;
  armature.scale.setScalar(0.01);
  const bones: Bone[] = [];
  const excluded = new Set<string>();
  const bone = (name: string, parent: Object3D, x: number, y: number, z: number, exclude = false): Bone => {
    const result = new Bone();
    result.name = `mixamorig${name}`;
    result.position.set(x, y, z);
    result.rotation.set(0.05 * (bones.length % 5), -0.03 * (bones.length % 7), 0.02 * (bones.length % 3));
    parent.add(result);
    bones.push(result);
    if (exclude) excluded.add(result.name);
    return result;
  };
  const hips = bone('Hips', armature, 0, 100, 0);
  let spine = bone('Spine', hips, 0, 10, 0);
  spine = bone('Spine1', spine, 0, 12, 0);
  spine = bone('Spine2', spine, 0, 14, 0);
  const neck = bone('Neck', spine, 0, 15, 0);
  const head = bone('Head', neck, 0, 10, 0);
  bone('HeadTop_End', head, 0, 18, 0);
  for (const side of ['Left', 'Right']) {
    const sign = side === 'Left' ? 1 : -1;
    const shoulder = bone(`${side}Shoulder`, spine, sign * 6, 10, 0);
    const arm = bone(`${side}Arm`, shoulder, sign * 12, 0, 0);
    const foreArm = bone(`${side}ForeArm`, arm, sign * 26, 0, 0);
    const hand = bone(`${side}Hand`, foreArm, sign * 24, 0, 0, true);
    for (const finger of fingers) {
      let joint = bone(`${side}Hand${finger}1`, hand, sign * 8, 0, fingers.indexOf(finger) - 2, true);
      joint = bone(`${side}Hand${finger}2`, joint, sign * 3, 0, 0, true);
      joint = bone(`${side}Hand${finger}3`, joint, sign * 3, 0, 0, true);
      bone(`${side}Hand${finger}4`, joint, sign * 2, 0, 0);
    }
    const upLeg = bone(`${side}UpLeg`, hips, sign * 9, -5, 0);
    const leg = bone(`${side}Leg`, upLeg, 0, -42, 0);
    const foot = bone(`${side}Foot`, leg, 0, -40, 0, true);
    const toe = bone(`${side}ToeBase`, foot, 0, -8, 12, true);
    bone(`${side}Toe_End`, toe, 0, 0, 8);
  }
  armature.updateMatrixWorld(true);
  return { armature, skeleton: new Skeleton(bones), excluded };
}

/** Box strip of `segments` rows, each row weighted to two consecutive bones. */
export function createSkinnedGeometry(boneCount: number, segments = 64): BoxGeometry {
  const geometry = new BoxGeometry(0.4, 1.8, 0.3, 4, segments, 2);
  const position = geometry.getAttribute('position');
  const indices = new Uint16Array(position.count * 4);
  const weights = new Float32Array(position.count * 4);
  for (let i = 0; i < position.count; i++) {
    const s = (position.getY(i) / 1.8 + 0.5) * (boneCount - 2);
    const lower = Math.min(Math.floor(s), boneCount - 2);
    const f = s - lower;
    indices[i * 4] = lower;
    indices[i * 4 + 1] = lower + 1;
    weights[i * 4] = 1 - f;
    weights[i * 4 + 1] = f;
  }
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(indices, 4));
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
  return geometry;
}

/** One-second clip rotating every bone, 31 keyframes per track. */
export function createRigClip(rig: SoldierRig): AnimationClip {
  const axis = new Vector3();
  const quaternion = new Quaternion();
  const bones = rig.skeleton.bones;
  const times: number[] = [];
  for (let k = 0; k <= 30; k++) times.push(k / 30);
  const tracks: QuaternionKeyframeTrack[] = [];
  for (let i = 0; i < bones.length; i++) {
    const values: number[] = [];
    axis.set(i % 3 === 0 ? 1 : 0, i % 3 === 1 ? 1 : 0, i % 3 === 2 ? 1 : 0);
    for (const time of times) values.push(...quaternion.setFromAxisAngle(axis, 0.6 * Math.sin(time * Math.PI * 2 + i)).multiply(bones[i].quaternion).toArray());
    tracks.push(new QuaternionKeyframeTrack(`${bones[i].name}.quaternion`, times, values));
  }
  return new AnimationClip('rig', 1, tracks);
}
