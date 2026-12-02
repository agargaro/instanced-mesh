import { LoopRepeat } from 'three';
import { InstancedMesh2, SkeletalAnimationBake } from '@three.ez/instanced-mesh';
import { runExample } from '../shared/app.js';
import { formatCount, formatInteger } from '../shared/format.js';
import { hint } from '../shared/hints.js';
import { loadImpRig } from '../shared/imp.js';
import { DAYLIGHT } from '../shared/look.js';
import { createStage } from '../shared/stage.js';

const clipNames = ['Idle_Loop', 'Dance_Loop', 'Jog_Fwd_Loop', 'Idle_Talking_Loop'];
/** Clip index for everyone, or -1 for a random clip each. */
const clipChoices = { Random: -1, Idle: 0, Dance: 1, Jog: 2, Talk: 3 };
const impCounts = { 16: 16, 64: 64, 256: 256, '1,024': 1024 };
const spacing = 1.5;

runExample(async (context) => {
  const { renderer, gui, addMetric } = context;
  const { scene, camera, controls } = createStage(context, {
    atmosphere: DAYLIGHT, fogNear: 40, fogFar: 120, camera: [8, 5, 11], target: [0, 0.8, 0], shadowDistance: 40, ground: 0xc9c4ba
  });

  const rig = await loadImpRig(renderer, clipNames);
  const settings = { everyone: -1, fade: 0.5, speed: 1, imps: 64 };

  // #region InstancedMesh2
  // Every clip sampled once, 30 frames per second, in one texture for all imps.
  const bake = new SkeletalAnimationBake(rig.skeleton);
  for (const clip of rig.clips) bake.addClip(clip, 30, rig.root);

  const imps = new InstancedMesh2(rig.geometry, rig.material);
  imps.initSkeleton(rig.skeleton, true, rig.bindMatrix);
  // crossFade: 12 floats per imp instead of 4, to fade from the current pose.
  imps.setAnimationBake(bake, true);
  imps.castShadow = true;
  imps.receiveShadow = true;
  scene.add(imps);

  /** Each imp plays its own clip, from its own time, at its own speed. */
  function play(id: number, fade: number): void {
    const random = settings.everyone === -1;
    const randomClip = Math.floor(Math.random() * bake.clipCount);
    const clip = random ? randomClip : settings.everyone;
    const time = random ? Math.random() * bake.getClipDuration(clip) : 0;
    const speed = random ? 0.9 + Math.random() * 0.2 : 1;
    imps.playAnimationAt(id, clip, time, speed, LoopRepeat, fade);
  }

  function populate(count: number): void {
    const side = Math.ceil(Math.sqrt(count));
    imps.clearInstances();
    imps.addInstances(count, (imp) => {
      const x = ((imp.id % side) - (side - 1) / 2) * spacing;
      const z = (Math.floor(imp.id / side) - (side - 1) / 2) * spacing;
      imp.position.set(x, 0, z);
      imp.rotateY((Math.random() - 0.5) * 0.6);
    });
    for (let id = 0; id < count; id++) play(id, 0);
    imps.computeBoundingSphere();
  }

  // The only work per frame on the CPU: the GPU poses every imp.
  function tick(delta: number): void {
    imps.animationTime += delta * settings.speed;
  }
  // #endregion

  populate(settings.imps);

  hint(gui.add(settings, 'everyone', clipChoices).name('Everyone'), 'Every imp switches to this clip, fading from its current pose. Random: a random clip and time each.').onChange(() => {
    for (let id = 0; id < imps.instancesCount; id++) play(id, settings.fade);
  });
  hint(gui.add(settings, 'fade', 0, 1.5, 0.05).name('Crossfade (s)'), 'Length of the fade to a new clip. 0: the new clip starts at once.');
  hint(gui.add(settings, 'speed', 0, 2, 0.05).name('Speed'), 'Speed of the animation clock, mesh.animationTime: the only per-frame work on the CPU.');
  hint(gui.add(settings, 'imps', impCounts).name('Imps'), 'Imps on the grid. Each has about 8,800 triangles: the GPU sets the limit, not the CPU.').onChange(populate);

  addMetric('Bake')(`${bake.clipCount} clips · ${bake.frameCount} frames · ${Math.round(bake.byteLength / 1024)} KB`);
  const showImps = addMetric('Imps');
  const showTriangles = addMetric('Triangles');

  return {
    scene,
    camera,
    controls,
    update: tick,
    render: () => context.renderCounted(scene, camera),
    refresh: () => {
      showImps(formatInteger(imps.instancesCount));
      showTriangles(`${formatCount(context.counts.triangles)} (view and shadows)`);
    }
  };
});
