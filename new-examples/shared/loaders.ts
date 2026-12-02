/// <reference types="vite/client" />
import type { WebGLRenderer } from 'three';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import type { WebGPURenderer } from 'three/webgpu';

/** Folder of the example assets (`public/assets`), on the dev server and on the published site. */
export const assetBase = `${import.meta.env.BASE_URL}public/assets/`;

/**
 * Loads a glTF packed with gltfpack (meshopt buffers, KTX2 textures). KTX2 textures are transcoded to a format `renderer`
 * supports, so it must be initialized; the transcoder workers stop afterwards.
 */
export async function loadPackedGLTF(renderer: WebGLRenderer | WebGPURenderer, file: string): Promise<GLTF> {
  const ktx2 = new KTX2Loader().detectSupport(renderer);
  const gltf = new GLTFLoader().setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);
  try {
    return await gltf.loadAsync(assetBase + file);
  } finally {
    ktx2.dispose();
  }
}
