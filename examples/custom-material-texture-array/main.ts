import type { Material, Texture } from 'three';
import { DataArrayTexture, LinearFilter, LinearMipMapLinearFilter, PerspectiveCamera, Scene, ShaderMaterial, SphereGeometry, SRGBColorSpace, TextureLoader } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { texture, uv } from 'three/tsl';
import { InstancedMesh2, instancedUniform } from '../../src/index.js';
import { runExample } from '../shared/example.js';
import { legacyAssets } from '../shared/legacy.js';
import { Random } from '../shared/random.js';

/**
 * Classic WebGL: a hand-written shader material. The stock `project_vertex` chunk applies the instance matrix, and the
 * per-instance `textureIndex` shadows the material uniform with the same name.
 */
function textureArrayShaderMaterial(textureArray: DataArrayTexture): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { textureArray: { value: textureArray }, textureIndex: { value: 0 } },
    vertexShader: /* glsl */`
      varying vec2 vUv;
      void main() {
        vUv = uv;
        #include <begin_vertex>
        #include <project_vertex>
      }`,
    fragmentShader: /* glsl */`
      uniform float textureIndex;
      uniform sampler2DArray textureArray;
      varying vec2 vUv;
      void main() {
        gl_FragColor = texture( textureArray, vec3( vUv, textureIndex ) );
        #include <colorspace_fragment>
      }`
  });
}

/** Node renderers: the same layer lookup in TSL, reading the per-instance `textureIndex` with `instancedUniform`. */
function textureArrayNodeMaterial(textureArray: DataArrayTexture): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial();
  material.colorNode = texture(textureArray, uv()).depth(instancedUniform('textureIndex', 'float'));
  return material;
}

/** Packs the images into one sRGB array texture, resized to the largest image, as the legacy example. */
function createDataArrayTexture(textures: Texture[]): DataArrayTexture {
  const images = textures.map((item) => item.image as HTMLImageElement);
  const width = Math.max(...images.map((image) => image.width));
  const height = Math.max(...images.map((image) => image.height));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (context === null) throw new Error('Canvas 2D is unavailable.');
  const pixels = new Uint8Array(width * height * 4 * images.length);
  for (let i = 0; i < images.length; i++) {
    context.clearRect(0, 0, width, height);
    context.drawImage(images[i], 0, 0, width, height);
    pixels.set(context.getImageData(0, 0, width, height).data, i * width * height * 4);
  }
  const textureArray = new DataArrayTexture(pixels, width, height, images.length);
  textureArray.minFilter = LinearMipMapLinearFilter;
  textureArray.magFilter = LinearFilter;
  textureArray.generateMipmaps = true;
  textureArray.colorSpace = SRGBColorSpace;
  textureArray.needsUpdate = true;
  return textureArray;
}

runExample(async ({ backend, canvas }) => {
  const random = new Random(1);
  const loader = new TextureLoader();
  const textures = await Promise.all(['planks.jpg', 'wall.jpg', 'pattern.jpg'].map(async (name) => loader.loadAsync(`${legacyAssets}${name}`)));
  const textureArray = createDataArrayTexture(textures);
  const material: Material = backend === 'webgl' ? textureArrayShaderMaterial(textureArray) : textureArrayNodeMaterial(textureArray);

  const spheres = new InstancedMesh2(new SphereGeometry(0.25, 16, 16), material, { capacity: 1000 });
  const { textureIndex } = spheres.initUniformsPerInstance({ fragment: { textureIndex: 'float' } });
  spheres.addInstances(1000, (instance) => {
    instance.position.set(random.range(-10, 10), random.range(-10, 10), random.range(-10, 10));
    instance.setUniform(textureIndex, Math.round(random.next() * (textures.length - 1)));
  });

  const scene = new Scene().add(spheres);
  const camera = new PerspectiveCamera(70, 1, 0.1, 1000);
  camera.position.z = 10;
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;

  return { scene, camera, update: () => controls.update() };
});
