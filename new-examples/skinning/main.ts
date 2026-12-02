import { AnimationMixer, MathUtils, Mesh, MeshBasicMaterial, Plane, Quaternion, Raycaster, SphereGeometry, Vector3 } from 'three';
import type { Bone } from 'three';
import { InstancedMesh2 } from '@three.ez/instanced-mesh';
import { runExample } from '../shared/app.js';
import { formatCount, formatInteger } from '../shared/format.js';
import { hint } from '../shared/hints.js';
import { loadImpRig } from '../shared/imp.js';
import { DAYLIGHT } from '../shared/look.js';
import { Pointer } from '../shared/pointer.js';
import { createStage } from '../shared/stage.js';

const clipNames = ['Idle_Loop', 'Idle_Talking_Loop'];
const impCounts = { 16: 16, 49: 49, 100: 100 };
const spacing = 1.5;
/** Largest turn of the head, split between neck and head. */
const maxTurn = 1.1;
const up = new Vector3(0, 1, 0);
const _parent = new Quaternion();
const _inverse = new Quaternion();
const _turn = new Quaternion();
const _position = new Vector3();

/** Turns `bone` by `angle` around the vertical axis of the rig, whatever its parents' pose. */
function turnBone(bone: Bone, angle: number): void {
  if (bone.parent === null) return;
  bone.parent.getWorldQuaternion(_parent);
  _turn.setFromAxisAngle(up, angle).premultiply(_inverse.copy(_parent).invert()).multiply(_parent);
  bone.quaternion.premultiply(_turn);
}

runExample(async (context) => {
  const { renderer, gui, addMetric } = context;
  const { scene, camera, controls } = createStage(context, {
    atmosphere: DAYLIGHT, fogNear: 40, fogFar: 120, camera: [0, 2.4, 10], target: [0, 1.1, 1.5], shadowDistance: 40, ground: 0xc9c4ba
  });
  const marker = new Mesh(new SphereGeometry(0.15, 16, 8), new MeshBasicMaterial({ color: 0xef6f5e }));
  scene.add(marker);

  const rig = await loadImpRig(renderer, clipNames);
  const findBone = (name: string): Bone => {
    const bone = rig.skeleton.getBoneByName(name);
    if (bone === undefined) throw new Error(`The rig has no bone "${name}".`);
    return bone;
  };
  const neck = findBone('neck_01');
  const head = findBone('Head');

  const settings = { look: true, animate: true, imps: 49 };
  // The yaw of each imp and the current turn of its head, indexed by ID.
  let yaws = new Float32Array(0);
  let turns = new Float32Array(0);
  // The pointer on the ground is the target.
  const target = new Vector3(0, 0, 4);

  /** After the mixer: eases the head of `id` toward the target, half on the neck, half on the head. */
  function lookAtTarget(imps: InstancedMesh2, id: number, delta: number): void {
    const position = imps.getPositionAt(id, _position);
    const dx = target.x - position.x;
    const dz = target.z - position.z;
    const cos = Math.cos(yaws[id]);
    const sin = Math.sin(yaws[id]);
    const wanted = settings.look ? MathUtils.clamp(Math.atan2(dx * cos - dz * sin, dx * sin + dz * cos), -maxTurn, maxTurn) : 0;
    turns[id] += (wanted - turns[id]) * (1 - Math.exp(-delta * 6));
    turnBone(neck, turns[id] / 2);
    turnBone(head, turns[id] / 2);
  }

  // #region InstancedMesh2
  const imps = new InstancedMesh2(rig.geometry, rig.material);
  // false: the bones keep their automatic matrices, read by lookAtTarget.
  imps.initSkeleton(rig.skeleton, false, rig.bindMatrix);
  // Bounds for culling: every frame of the clips, with room for the heads.
  imps.computeSkinBoundingBoxFromClips(rig.clips, 30, false, rig.root);
  const box = imps.skinBoundingBox;
  if (box !== null) imps.setSkinBoundingBox(box.clone().expandByScalar(0.2));
  imps.castShadow = true;
  imps.receiveShadow = true;
  scene.add(imps);

  // One mixer per imp, all on the shared skeleton.
  let mixers: AnimationMixer[] = [];

  function populate(count: number): void {
    for (const mixer of mixers) mixer.uncacheRoot(rig.root);
    mixers = [];
    yaws = new Float32Array(count);
    turns = new Float32Array(count);
    const side = Math.ceil(Math.sqrt(count));
    imps.clearInstances();
    imps.addInstances(count, (imp) => {
      const x = ((imp.id % side) - (side - 1) / 2) * spacing;
      const z = (Math.floor(imp.id / side) - (side - 1) / 2) * spacing;
      yaws[imp.id] = (Math.random() - 0.5) * 0.6;
      imp.position.set(x, 0, z);
      imp.rotateY(yaws[imp.id]);
      const mixer = new AnimationMixer(rig.root);
      const clip = rig.clips[Math.floor(Math.random() * rig.clips.length)];
      mixer.clipAction(clip).play().time = Math.random() * clip.duration;
      mixers.push(mixer);
    });
    imps.computeBoundingSphere();
  }

  // Each mixer poses the shared bones in turn; setBonesAt keeps that pose.
  function pose(delta: number): void {
    for (let id = 0; id < mixers.length; id++) {
      mixers[id].update(delta);
      lookAtTarget(imps, id, delta);
      imps.setBonesAt(id);
    }
  }
  // #endregion

  populate(settings.imps);

  const pointer = new Pointer(renderer.domElement);
  const raycaster = new Raycaster();
  const floor = new Plane(up, 0);

  hint(gui.add(settings, 'look').name('Look at pointer'), 'After its mixer, each imp turns neck and head toward the pointer: a pose no bake holds.');
  hint(gui.add(settings, 'animate').name('Animate'), 'Off: no mixer update and no setBonesAt, so nothing is uploaded.');
  hint(gui.add(settings, 'imps', impCounts).name('Imps'), 'Each imp costs a mixer update and a pose capture on the CPU every frame.').onChange(populate);

  const poseTimer = context.addTimer('Poses (CPU)');
  const showImps = addMetric('Imps');
  const showTriangles = addMetric('Triangles');

  return {
    scene,
    camera,
    controls,
    update: (delta) => {
      if (pointer.inside) {
        raycaster.setFromCamera(pointer.position, camera);
        raycaster.ray.intersectPlane(floor, target);
      }
      marker.position.copy(target);
      if (!settings.animate) return;
      poseTimer.begin();
      pose(delta);
      poseTimer.end();
    },
    render: () => context.renderCounted(scene, camera),
    refresh: () => {
      showImps(formatInteger(imps.instancesCount));
      showTriangles(`${formatCount(context.counts.triangles)} (view and shadows)`);
    }
  };
});
