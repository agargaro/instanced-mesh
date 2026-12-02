import {
  CanvasTexture, Color, ConeGeometry, CylinderGeometry, DirectionalLight, Fog, Group, HemisphereLight, LatheGeometry, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, PointLight, RepeatWrapping, Scene, SRGBColorSpace, TorusGeometry, Vector2
} from 'three';
import type { Vector3 } from 'three';
import { Random } from '../../examples/shared/random.js';

/** Radius of the central stage; the stands start at its edge. */
export const STAGE_RADIUS = 9;
/** Depth and rise of each step of the stands. */
const TIER_DEPTH = 2.2;
const TIER_RISE = 0.55;
/** Half size of the area around the focus whose instances cast shadows: farther shadows would be below one texel anyway. */
const SHADOW_EXTENT = 36;
const BRAZIERS = 8;
const FLICKERING_LIGHTS = 4;
const SKY_TOP = '#141a3a';
const SKY_HORIZON = '#c8644a';
const FOG = 0x4a3446;

/** Height of the step of the stands at `distance` from the center (0 on the stage). */
export function tierHeight(distance: number): number {
  if (distance < STAGE_RADIUS) return 0;
  return (Math.floor((distance - STAGE_RADIUS) / TIER_DEPTH) + 1) * TIER_RISE;
}

export interface Arena {
  scene: Scene;
  sun: DirectionalLight;
  /** Moves the shadow area to `focus` and animates the braziers. */
  update(elapsed: number, focus: Vector3): void;
}

/**
 * A dusk arena: stepped stands rising around a stage, braziers on the stage edge (four of them light the crowd), a low warm sun
 * whose shadow area follows the focus of the camera, a sky gradient and a fog of the same horizon color.
 */
export function createArena(radius: number): Arena {
  const scene = new Scene();
  const stone = createStoneTexture();
  scene.background = createSkyTexture();
  scene.fog = new Fog(FOG, radius * 0.45, radius * 1.6);
  scene.add(createStands(radius, stone), createStage(stone));

  const sun = new DirectionalLight(0xffc896, 2.4);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.02;
  const shadowCamera = sun.shadow.camera;
  shadowCamera.left = -SHADOW_EXTENT;
  shadowCamera.right = SHADOW_EXTENT;
  shadowCamera.top = SHADOW_EXTENT;
  shadowCamera.bottom = -SHADOW_EXTENT;
  shadowCamera.near = 1;
  shadowCamera.far = 220;
  shadowCamera.updateProjectionMatrix();
  scene.add(sun, sun.target, new HemisphereLight(0x8a90d8, 0x3a2418, 1.1));

  const flames = createBraziers(scene);
  return {
    scene,
    sun,
    update: (elapsed, focus) => {
      sun.position.set(focus.x + 60, focus.y + 70, focus.z + 30);
      sun.target.position.copy(focus);
      for (let i = 0, l = flames.length; i < l; i++) flames[i].flicker(elapsed);
    }
  };
}

/** Stepped stands from the stage edge to beyond the crowd, as one lathed surface, and a wall around them. */
function createStands(radius: number, stone: CanvasTexture): Mesh {
  const points: Vector2[] = [new Vector2(STAGE_RADIUS, 0)];
  const steps = Math.ceil((radius + 6 - STAGE_RADIUS) / TIER_DEPTH);
  for (let k = 0; k < steps; k++) {
    const inner = STAGE_RADIUS + k * TIER_DEPTH;
    const height = (k + 1) * TIER_RISE;
    points.push(new Vector2(inner, height), new Vector2(inner + TIER_DEPTH, height));
  }
  const last = points[points.length - 1];
  points.push(new Vector2(last.x, last.y + 4), new Vector2(last.x + 1.5, last.y + 4));
  const texture = stone.clone();
  texture.repeat.set(48, steps);
  texture.needsUpdate = true;
  const stands = new Mesh(new LatheGeometry(points, 160), new MeshStandardMaterial({ map: texture, color: 0x8a7a6a, roughness: 0.95 }));
  stands.receiveShadow = true;
  return stands;
}

/** The stage: a stone disc with a glowing rune ring. */
function createStage(stone: CanvasTexture): Group {
  const group = new Group();
  const texture = stone.clone();
  texture.repeat.set(4, 4);
  texture.needsUpdate = true;
  const floor = new Mesh(new CylinderGeometry(STAGE_RADIUS, STAGE_RADIUS + 0.2, 0.3, 64), new MeshStandardMaterial({ map: texture, color: 0xb09a84, roughness: 0.9 }));
  floor.position.y = 0.15;
  floor.receiveShadow = true;
  const ring = new Mesh(new TorusGeometry(STAGE_RADIUS - 1.2, 0.08, 8, 96), new MeshBasicMaterial({ color: new Color(1.6, 0.7, 0.25) }));
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.32;
  group.add(floor, ring);
  return group;
}

interface Flame {
  flicker(elapsed: number): void;
}

/** Braziers on the stage edge; the first four carry point lights that flicker with their flames. */
function createBraziers(scene: Scene): Flame[] {
  const bowl = new CylinderGeometry(0.55, 0.3, 0.5, 16);
  const stand = new CylinderGeometry(0.12, 0.18, 1.4, 8);
  const fire = new ConeGeometry(0.42, 1.1, 12);
  const iron = new MeshStandardMaterial({ color: 0x2a2420, roughness: 0.6, metalness: 0.8 });
  const glow = new MeshBasicMaterial({ color: new Color(2.4, 1.0, 0.3) });
  const flames: Flame[] = [];
  for (let i = 0; i < BRAZIERS; i++) {
    const angle = (i / BRAZIERS) * Math.PI * 2;
    const group = new Group();
    group.position.set(Math.cos(angle) * (STAGE_RADIUS - 0.6), 0.3, Math.sin(angle) * (STAGE_RADIUS - 0.6));
    const pole = new Mesh(stand, iron);
    pole.position.y = 0.7;
    const basin = new Mesh(bowl, iron);
    basin.position.y = 1.5;
    const flame = new Mesh(fire, glow);
    flame.position.y = 2.2;
    group.add(pole, basin, flame);
    scene.add(group);
    const light = i % (BRAZIERS / FLICKERING_LIGHTS) === 0 ? new PointLight(0xff8a3a, 30, 30, 2) : null;
    if (light !== null) {
      light.position.y = 2.6;
      group.add(light);
    }
    flames.push(createFlame(flame, light, i));
  }
  return flames;
}

function createFlame(flame: Mesh, light: PointLight | null, seed: number): Flame {
  return {
    flicker: (elapsed) => {
      const wave = Math.sin(elapsed * 9 + seed * 1.7) * 0.5 + Math.sin(elapsed * 23 + seed * 3.1) * 0.25;
      flame.scale.set(1 + wave * 0.12, 1 + wave * 0.25, 1 + wave * 0.12);
      if (light !== null) light.intensity = 30 + wave * 10;
    }
  };
}

/** Vertical dusk gradient, drawn as the screen background. */
function createSkyTexture(): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 4;
  canvas.height = 256;
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('Canvas 2D is unavailable.');
  const gradient = context.createLinearGradient(0, 0, 0, 256);
  gradient.addColorStop(0, SKY_TOP);
  gradient.addColorStop(0.62, '#5a3a5e');
  gradient.addColorStop(1, SKY_HORIZON);
  context.fillStyle = gradient;
  context.fillRect(0, 0, 4, 256);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

/** Tiling stone: seeded blotches over a mid gray, so every renderer draws the same pattern. */
function createStoneTexture(): CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('Canvas 2D is unavailable.');
  const random = new Random(3);
  context.fillStyle = '#8c8c8c';
  context.fillRect(0, 0, size, size);
  for (let i = 0; i < 260; i++) {
    const shade = Math.floor(random.range(105, 175));
    context.fillStyle = `rgba(${String(shade)}, ${String(shade)}, ${String(shade)}, 0.35)`;
    context.beginPath();
    context.arc(random.range(0, size), random.range(0, size), random.range(2, 9), 0, Math.PI * 2);
    context.fill();
  }
  context.strokeStyle = 'rgba(40, 40, 40, 0.5)';
  context.strokeRect(0.5, 0.5, size - 1, size - 1);
  const texture = new CanvasTexture(canvas);
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.colorSpace = SRGBColorSpace;
  return texture;
}
