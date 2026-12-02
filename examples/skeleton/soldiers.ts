import { AnimationClip, AnimationMixer, BufferAttribute, Color, Fog, Mesh, MeshStandardMaterial, PlaneGeometry, Scene, SkinnedMesh, Vector3 } from 'three';
import type { BufferGeometry, Camera, Object3D, PerspectiveCamera } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { InstancedMesh2 } from '../../src/index.js';
import { OUTDOOR, addLights } from '../shared/look.js';
import { Random } from '../shared/random.js';

/** Uniform tints: olive, sand, slate, rust and bone. */
const tints = [0x9aa56b, 0xe0c99c, 0x93a3ba, 0xc98a6a, 0xeee6d6].map((hex) => new Color(hex));
const grass = [new Color(0x3f5526), new Color(0x6e7d44)];

/** A field with patches of darker and drier grass. */
function createGroundGeometry(): BufferGeometry {
  const geometry = new PlaneGeometry(200, 200, 80, 80);
  const position = geometry.getAttribute('position');
  const colors = new Float32Array(position.count * 3);
  const color = new Color();
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const y = position.getY(i);
    const t = 0.5 + 0.3 * Math.sin(x * 0.09 + 1.3) * Math.cos(y * 0.07 - 0.4) + 0.2 * Math.sin((x + y) * 0.21);
    color.lerpColors(grass[0], grass[1], t).toArray(colors, i * 3);
  }
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  return geometry;
}
import { createSimplifiedGeometry } from '../shared/simplify.js';

export const soldierUrl = 'https://threejs.org/examples/models/gltf/Soldier.glb';

/** Hands and feet: far levels animate without them and keep their rest matrices. */
export const excludedBones: ReadonlySet<string> = new Set([
  'mixamorigLeftHand', 'mixamorigLeftHandThumb1', 'mixamorigLeftHandThumb2', 'mixamorigLeftHandThumb3',
  'mixamorigLeftHandIndex1', 'mixamorigLeftHandIndex2', 'mixamorigLeftHandIndex3',
  'mixamorigLeftHandMiddle1', 'mixamorigLeftHandMiddle2', 'mixamorigLeftHandMiddle3',
  'mixamorigLeftHandRing1', 'mixamorigLeftHandRing2', 'mixamorigLeftHandRing3',
  'mixamorigLeftHandPinky1', 'mixamorigLeftHandPinky2', 'mixamorigLeftHandPinky3',
  'mixamorigRightHand', 'mixamorigRightHandThumb1', 'mixamorigRightHandThumb2', 'mixamorigRightHandThumb3',
  'mixamorigRightHandIndex1', 'mixamorigRightHandIndex2', 'mixamorigRightHandIndex3',
  'mixamorigRightHandMiddle1', 'mixamorigRightHandMiddle2', 'mixamorigRightHandMiddle3',
  'mixamorigRightHandRing1', 'mixamorigRightHandRing2', 'mixamorigRightHandRing3',
  'mixamorigRightHandPinky1', 'mixamorigRightHandPinky2', 'mixamorigRightHandPinky3',
  'mixamorigLeftFoot', 'mixamorigLeftToeBase', 'mixamorigRightFoot', 'mixamorigRightToeBase'
]);

export interface CrowdSettings {
  /** Pose updates follow the clip; when false the poses stay as they are. */
  animate: boolean;
  /** Update rate near the camera and far from it, in updates per second. */
  maxFps: number;
  minFps: number;
}

export interface CrowdStats {
  /** Full and reduced (LOD) pose captures of the last frame. */
  updates: number;
  lodUpdates: number;
}

export interface SoldierCrowd {
  scene: Scene;
  soldiers: InstancedMesh2;
  /** Root of the loaded model, whose bones the mixers animate, and the played clip. */
  root: Object3D;
  clip: AnimationClip;
  /** Clip time of an instance at the current crowd time. */
  poseTime(id: number): number;
  settings: CrowdSettings;
  stats: CrowdStats;
  /** Advances the crowd clock; the camera position sets each instance's update rate. Call before rendering. */
  update(delta: number, elapsed: number, camera: Camera): void;
  /** Moves the camera on the circle of the legacy example. */
  orbit(camera: PerspectiveCamera, elapsed: number): void;
}

/**
 * The legacy skeleton example: thousands of soldiers sharing one skeleton, one mixer for the full clip and one for a clip
 * without hands and feet. Each visible instance captures its pose in `onFrustumEnter` at a rate that falls with the camera
 * distance; level 0 uses the full clip, farther levels the reduced one with the hands and feet excluded.
 */
export async function createSoldierCrowd(count: number, seed = 1): Promise<SoldierCrowd> {
  const gltf = await new GLTFLoader().loadAsync(soldierUrl);
  const root = gltf.scene;
  const group = root.children[0];
  const soldierScale = group.scale.x;
  const source = group.children[0] as SkinnedMesh<BufferGeometry, MeshStandardMaterial>;
  group.children[1].visible = false;
  source.removeFromParent();

  const clip = gltf.animations[1];
  const reducedClip = new AnimationClip(`${clip.name}-reduced`, clip.duration, clip.tracks.filter((track) => !excludedBones.has(track.name.split('.')[0])));
  const mixer = new AnimationMixer(root);
  const action = mixer.clipAction(clip).play();
  const reducedMixer = new AnimationMixer(root);
  const reducedAction = reducedMixer.clipAction(reducedClip).play();
  const duration = clip.duration;

  const geometry = source.geometry;
  const material = source.material;
  const soldiers = new InstancedMesh2(await createSimplifiedGeometry(geometry, { ratio: 0.1, error: 1, lockBorder: true }), material, { capacity: count });
  soldiers.position.copy(source.position);
  soldiers.quaternion.copy(source.quaternion);
  soldiers.scale.copy(source.scale);
  group.add(soldiers);
  soldiers.addLOD(await createSimplifiedGeometry(geometry, { ratio: 0.07, error: 1 }), material, 10);
  soldiers.addLOD(await createSimplifiedGeometry(geometry, { ratio: 0.05, error: 1 }), material, 30);
  soldiers.addLOD(await createSimplifiedGeometry(geometry, { ratio: 0.03, error: 1 }), material, 50);
  soldiers.addLOD(await createSimplifiedGeometry(geometry, { ratio: 0.02, error: 1, prune: true }), material, 70);
  soldiers.initSkeleton(source.skeleton, true, source.bindMatrix);
  soldiers.bindMode = source.bindMode;

  const random = new Random(seed);
  const times = new Float32Array(count);
  const offsets = new Float32Array(count);
  const speeds = new Float32Array(count);
  const tint = new Color();
  soldiers.addInstances(count, (instance, id) => {
    instance.position.set(random.range(-50, 50), random.range(-100, 100), 0).divideScalar(soldierScale);
    soldiers.setColorAt(id, tint.copy(tints[Math.floor(random.next() * tints.length)]).multiplyScalar(random.range(0.85, 1.1)));
    offsets[id] = random.range(0, 5);
    speeds[id] = random.range(1, 1.5);
  });

  const scene = new Scene();
  const ground = new Mesh(createGroundGeometry(), new MeshStandardMaterial({ vertexColors: true, roughness: 1 }));
  ground.rotation.x = -Math.PI / 2;
  scene.add(root, ground);
  addLights(scene, OUTDOOR);
  scene.fog = new Fog(OUTDOOR.horizon, 40, 88);
  scene.updateMatrixWorld(true);
  soldiers.computeSkinBoundingBoxFromClips([clip], 30);

  const settings: CrowdSettings = { animate: true, maxFps: 60, minFps: 5 };
  const stats: CrowdStats = { updates: 0, lodUpdates: 0 };
  const cameraLocal = new Vector3();
  const position = new Vector3();
  let delta = 0;
  let elapsed = 0;

  const capture = (id: number, level: number): void => {
    const time = (elapsed * speeds[id] + offsets[id]) % duration;
    if (level === 0) {
      action.time = time;
      mixer.update(0);
      soldiers.setBonesAt(id);
      stats.updates++;
    } else {
      reducedAction.time = time;
      reducedMixer.update(0);
      soldiers.setBonesAt(id, true, excludedBones);
      stats.lodUpdates++;
    }
  };

  for (let id = 0; id < count; id++) capture(id, 0);

  soldiers.onFrustumEnter = (id, _camera, _cameraLOD, level = 0) => {
    if (!settings.animate) return true;
    const distance = soldiers.getPositionAt(id, position).distanceTo(cameraLocal) * soldierScale;
    const interval = 1 / Math.min(settings.maxFps, Math.max(settings.minFps, 70 - distance));
    let time = times[id] + delta;
    if (time >= interval) {
      time %= interval;
      capture(id, level);
    }
    times[id] = time;
    return true;
  };

  return {
    scene,
    soldiers,
    root,
    clip,
    poseTime: (id) => (elapsed * speeds[id] + offsets[id]) % duration,
    settings,
    stats,
    update(frameDelta, frameElapsed, camera) {
      delta = frameDelta;
      elapsed = frameElapsed;
      stats.updates = 0;
      stats.lodUpdates = 0;
      camera.updateMatrixWorld();
      soldiers.updateWorldMatrix(true, false);
      cameraLocal.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(soldiers.matrixWorld.clone().invert());
    },
    orbit(camera, frameElapsed) {
      const time = frameElapsed * 2 + 30;
      camera.position.set(Math.sin(time / 10) * 15, 3 + Math.cos(time / 5), Math.cos(time / 10) * 15);
      camera.lookAt(0, 0, 0);
    }
  };
}
