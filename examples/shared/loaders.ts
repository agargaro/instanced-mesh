import type { WebGLRenderer } from 'three';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import type { WebGPURenderer } from 'three/webgpu';

/** Loaders for the assets packed with gltfpack: meshopt-compressed buffers and KTX2 (Basis Universal) textures. */
export interface AssetLoaders {
  gltf: GLTFLoader;
  ktx2: KTX2Loader;
}

/**
 * Runs `load` with loaders that transcode KTX2 textures to a format `renderer` supports (it must be initialized), then stops the
 * transcoder workers.
 */
export async function withAssetLoaders<T>(renderer: WebGLRenderer | WebGPURenderer, load: (loaders: AssetLoaders) => Promise<T>): Promise<T> {
  const ktx2 = new KTX2Loader().detectSupport(renderer);
  const gltf = new GLTFLoader().setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);
  try {
    return await load({ gltf, ktx2 });
  } finally {
    ktx2.dispose();
  }
}
