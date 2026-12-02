import { Color, DirectionalLight, Fog, HemisphereLight, Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, Scene } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { InstancedMesh2, MorphAnimationBake } from '../../src/index.js';
import { runExample } from '../shared/example.js';
import { Random } from '../shared/random.js';

const count = 1024;
const spawnSize = 10000;
/** Gallop rate of every horse: two clip seconds per second. */
const speed = 2;

runExample(async ({ gui }) => {
  const random = new Random(1);

  const camera = new PerspectiveCamera(50, 1, 10, 20000);
  const scene = new Scene();
  scene.background = new Color(0x99ddff);
  scene.fog = new Fog(0x99ddff, 5000, 10000);

  const hemi = new HemisphereLight(0x99ddff, 0x669933, 1 / 3);
  const light = new DirectionalLight(0xffffff, 1);
  light.position.set(200, 1000, 50);

  const ground = new Mesh(new PlaneGeometry(1000000, 1000000), new MeshStandardMaterial({ color: 0x669933 }));
  ground.rotation.x = -Math.PI / 2;

  const glb = await new GLTFLoader().loadAsync('https://threejs.org/examples/models/gltf/Horse.glb');
  const dummy = glb.scene.children[0] as Mesh;

  // The gallop is sampled once; each frame of it becomes a vertex animation texture the GPU reads per vertex.
  const bake = new MorphAnimationBake(dummy);
  const gallop = bake.addClip(glb.animations[0], 30, glb.scene);
  const duration = bake.getClipDuration(gallop);

  const horses = new InstancedMesh2(dummy.geometry, dummy.material, { capacity: count });
  horses.setAnimationBake(bake);
  horses.addInstances(count, (instance, id) => {
    instance.position.set(random.range(-spawnSize / 2, spawnSize / 2), 0, random.range(-spawnSize / 2, spawnSize / 2));
    horses.setColorAt(id, `hsl(${String(random.range(0, 360))}, 50%, 66%)`);
    instance.playAnimation(gallop, random.range(0, duration), speed);
  });

  const config = { animate: true };
  gui.add(config, 'animate');

  scene.add(light, hemi, horses, ground);

  return {
    scene,
    camera,
    update: (delta, elapsed) => {
      const time = elapsed * 2;
      const r = 3000;
      camera.position.set(Math.sin(time / 10) * r, 1500 + 1000 * Math.cos(time / 5), Math.cos(time / 10) * r);
      camera.lookAt(0, 0, 0);
      if (config.animate) horses.animationTime += delta;
    }
  };
});
