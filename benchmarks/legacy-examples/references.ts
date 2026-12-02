import {
  AmbientLight, AnimationMixer, BoxGeometry, Color, DirectionalLight, InstancedMesh, Matrix4, MeshLambertMaterial, MeshNormalMaterial, OctahedronGeometry, PerspectiveCamera,
  Quaternion, Scene, SphereGeometry, SpotLight, Vector3
} from 'three';
import type { Mesh } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { autoRotateAngle, Random, tempVector } from './common.js';
import type { ExampleDefinition } from './common.js';
import { horseUrl, morphStage, multimaterialMaterials, orbitCamera } from './scenes.js';

const matrix = new Matrix4();
const position = new Vector3();
const quaternion = new Quaternion();
const scale = new Vector3(1, 1, 1);
const identity = new Quaternion();

const referenceMultimaterial: ExampleDefinition = {
  name: 'ref: multimaterial', reference: true, port: 'full', antialias: true,
  note: 'three.js InstancedMesh with the multimaterial instances and camera; draws all 100k (no per-instance culling)',
  create: async (context) => {
    const count = 100000;
    const random = new Random(count);
    const scene = new Scene();
    const camera = new PerspectiveCamera(50, context.width / context.height, 0.1, 2000);
    const mesh = new InstancedMesh(new BoxGeometry(), multimaterialMaterials(), count);
    for (let i = 0; i < count; i++) {
      random.direction(position).multiplyScalar(random.next() * 1000 + 20);
      mesh.setMatrixAt(i, matrix.compose(position, identity, scale));
    }
    scene.add(mesh);
    return Promise.resolve({
      scene,
      camera,
      update: (_frame, time) => {
        orbitCamera(camera, time);
      },
      counts: () => [mesh.count]
    });
  }
};

const referenceFastRaycasting: ExampleDefinition = {
  name: 'ref: fastRaycasting', reference: true, port: 'full', antialias: true,
  note: 'three.js InstancedMesh with the fastRaycasting instances, colors and camera; draws all 150k, no raycast',
  create: async (context) => {
    const count = 150000;
    const random = new Random(count);
    const scene = new Scene();
    scene.background = new Color('white');
    const camera = new PerspectiveCamera(70, context.width / context.height, 0.1, 30);
    const mesh = new InstancedMesh(new BoxGeometry(0.1, 0.1, 0.1), new MeshLambertMaterial(), count);
    const white = new Color('white');
    for (let i = 0; i < count; i++) {
      position.setFromSphericalCoords(random.range(0.5, 30), random.range(0, Math.PI * 2), random.range(0, Math.PI * 2));
      random.quaternion(quaternion);
      mesh.setMatrixAt(i, matrix.compose(position, quaternion, scale));
      mesh.setColorAt(i, white);
    }
    camera.add(new DirectionalLight());
    scene.add(mesh, new AmbientLight(), camera);
    return Promise.resolve({
      scene,
      camera,
      update: (_frame, time) => {
        const angle = autoRotateAngle(time);
        camera.position.set(Math.sin(angle) * 3, 0, Math.cos(angle) * 3);
        camera.lookAt(0, 0, 0);
      },
      counts: () => [mesh.count]
    });
  }
};

const referenceDynamicBVH: ExampleDefinition = {
  name: 'ref: dynamicBVH', reference: true, port: 'full', antialias: true,
  note: 'three.js InstancedMesh with the dynamicBVH instances, lights and camera; translations written into instanceMatrix per frame (full upload), draws all 50k, no raycast',
  create: async (context) => {
    const count = 50000;
    const random = new Random(count);
    const scene = new Scene();
    const camera = new PerspectiveCamera(70, context.width / context.height, 0.1, 1500);
    camera.position.z = 10;
    const mesh = new InstancedMesh(new OctahedronGeometry(1, 2), new MeshLambertMaterial({ flatShading: true }), count);
    const directions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      random.direction(tempVector).toArray(directions, i * 3);
      random.direction(position).multiplyScalar(random.range(0.05, 1) * 3000);
      scale.setScalar(random.range(1, 5));
      mesh.setMatrixAt(i, matrix.compose(position, identity, scale));
    }
    scale.set(1, 1, 1);
    const dirLight = new DirectionalLight('white', 0.1);
    const spotLight = new SpotLight('white', 3000, 0, Math.PI / 6, 0.5, 1.4);
    camera.add(dirLight, spotLight);
    scene.add(mesh, camera, dirLight.target, spotLight.target);
    const array = mesh.instanceMatrix.array as Float32Array;
    return Promise.resolve({
      scene,
      camera,
      update: (_frame, time, delta) => {
        camera.rotation.set(0, time * 0.1, 0);
        camera.updateMatrixWorld();
        camera.getWorldDirection(spotLight.target.position).multiplyScalar(100).add(camera.position);
        camera.getWorldDirection(dirLight.target.position).multiplyScalar(100).add(camera.position);
        const speed = delta * 10;
        for (let i = 0; i < count; i++) {
          array[i * 16 + 12] += directions[i * 3] * speed;
          array[i * 16 + 13] += directions[i * 3 + 1] * speed;
          array[i * 16 + 14] += directions[i * 3 + 2] * speed;
        }
        mesh.instanceMatrix.needsUpdate = true;
      },
      counts: () => [mesh.count]
    });
  }
};

const referenceMorph: ExampleDefinition = {
  name: 'ref: morph', reference: true, port: 'full', antialias: true,
  note: 'three.js InstancedMesh.setMorphAt for the 1,024 horses per frame (morphTexture full upload), same camera',
  create: async (context) => {
    const count = 1024;
    const random = new Random(count);
    const offsets = new Float32Array(count);
    for (let i = 0; i < count; i++) offsets[i] = random.range(0, 3);
    const { scene, camera, moveCamera } = morphStage(context);
    const gltf = await new GLTFLoader().loadAsync(horseUrl);
    const dummy = gltf.scene.children[0] as Mesh;
    const horses = new InstancedMesh(dummy.geometry, dummy.material, count);
    const color = new Color();
    for (let i = 0; i < count; i++) {
      position.set(random.range(-5000, 5000), 0, random.range(-5000, 5000));
      horses.setMatrixAt(i, matrix.compose(position, identity, scale));
      horses.setColorAt(i, color.set(`hsl(${random.range(0, 360)}, 50%, 66%)`));
    }
    const mixer = new AnimationMixer(gltf.scene);
    mixer.clipAction(gltf.animations[0]).play();
    scene.add(horses);
    return {
      scene,
      camera,
      update: (_frame, time) => {
        const t = time * 2;
        moveCamera(t);
        for (let i = 0; i < count; i++) {
          mixer.setTime(t + offsets[i]);
          horses.setMorphAt(i, dummy);
        }
        if (horses.morphTexture !== null) horses.morphTexture.needsUpdate = true;
      },
      counts: () => [horses.count]
    };
  }
};

const referenceSorting: ExampleDefinition = {
  name: 'ref: sorting', reference: true, port: 'full', antialias: true,
  note: 'three.js InstancedMesh with the 20k transparent spheres, unsorted (three.js does not sort instances), same camera',
  create: async (context) => {
    const count = 20000;
    const random = new Random(count);
    const scene = new Scene();
    scene.background = new Color('white');
    const camera = new PerspectiveCamera(50, context.width / context.height, 0.1, 2000);
    const mesh = new InstancedMesh(new SphereGeometry(1, 16, 8), new MeshNormalMaterial({ transparent: true, opacity: 0.5, depthWrite: false }), count);
    for (let i = 0; i < count; i++) {
      position.set(random.next(), random.next(), random.next()).multiplyScalar(100).subScalar(50);
      mesh.setMatrixAt(i, matrix.compose(position, identity, scale));
    }
    scene.add(mesh);
    return Promise.resolve({
      scene,
      camera,
      update: (_frame, time) => {
        const angle = autoRotateAngle(time);
        camera.position.set(Math.sin(angle) * 10, 0, Math.cos(angle) * 10);
        camera.lookAt(0, 0, 0);
      },
      counts: () => [mesh.count]
    });
  }
};

export const referenceExamples: readonly ExampleDefinition[] = [referenceMultimaterial, referenceFastRaycasting, referenceDynamicBVH, referenceMorph, referenceSorting];
