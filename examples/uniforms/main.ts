import { Color, EquirectangularReflectionMapping, MeshStandardMaterial, PerspectiveCamera, Scene, TorusKnotGeometry } from 'three';
import { UltraHDRLoader } from 'three/addons/loaders/UltraHDRLoader.js';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';
import { PALETTE, applyToneMapping } from '../shared/look.js';
import { Random } from '../shared/random.js';

/** The legacy example's environment (royal_esplanade_1k.hdr is no longer published; this is the same scene). */
const environmentUrl = 'https://threejs.org/examples/textures/equirectangular/royal_esplanade_2k.hdr.jpg';
const glows = [PALETTE.teal, PALETTE.sky, PALETTE.lilac, PALETTE.coral, PALETTE.amber];

runExample(async ({ renderer, gui }) => {
  const random = new Random(1);
  applyToneMapping(renderer);
  const scene = new Scene();
  const camera = new PerspectiveCamera(50, 1, 0.1, 1000);
  camera.position.z = 30;

  const environment = await new UltraHDRLoader().loadAsync(environmentUrl);
  environment.mapping = EquirectangularReflectionMapping;
  scene.environment = environment;
  scene.background = environment;
  scene.backgroundBlurriness = 0.5;
  scene.backgroundIntensity = 0.35;

  // Emissive only on one knot in four and dimmed, so it does not hide the metalness and roughness of each knot.
  const black = new Color(0x000000);
  const emissive = new Color();
  const knots = new InstancedMesh2(new TorusKnotGeometry(1, 0.4, 128, 32), new MeshStandardMaterial({ color: 0xe8e4dc }), { capacity: 50, createEntityArray: true });
  const { metalness, roughness, emissive: emissiveLocation } = knots.initUniformsPerInstance({ fragment: { metalness: 'float', roughness: 'float', emissive: 'vec3' } });
  knots.addInstances(50, (instance) => {
    instance.position.set(random.range(-10, 10), random.range(-10, 10), random.range(-10, 10));
    instance.quaternion.random();
    instance.setUniform(metalness, random.next());
    instance.setUniform(roughness, random.next());
    const glow = glows[Math.floor(random.next() * glows.length)];
    instance.setUniform(emissiveLocation, random.next() < 0.25 ? emissive.copy(glow).multiplyScalar(0.8) : black);
  });
  scene.add(knots);

  const config = { rotate: true, pulse: false };
  gui.add(config, 'rotate');
  gui.add(config, 'pulse').name('pulse roughness (location)');

  let step = 0;
  return {
    scene,
    camera,
    update: (delta, elapsed) => {
      step = delta;
      if (config.rotate) knots.updateInstances((instance) => instance.rotateX(step));
      if (!config.pulse) return;
      for (let id = 0; id < 50; id++) knots.setUniformAt(id, roughness, 0.5 + 0.5 * Math.sin(elapsed * 2 + id));
    }
  };
});
