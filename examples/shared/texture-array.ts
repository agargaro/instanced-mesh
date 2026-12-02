import { CompressedArrayTexture } from 'three';
import type { CompressedTexture, CompressedTextureMipmap } from 'three';

/**
 * Packs compressed textures into the layers of one array texture, keeping their mip levels. The textures must share size, format and
 * mip count, as variants encoded alike do.
 */
export function createCompressedArrayTexture(textures: readonly CompressedTexture[]): CompressedArrayTexture {
  const first = textures[0];
  const mipmaps: CompressedTextureMipmap[] = [];
  for (let level = 0, l = first.mipmaps.length; level < l; level++) {
    const source = first.mipmaps[level];
    const layerBytes = source.data.byteLength;
    const data = new Uint8Array(layerBytes * textures.length);
    for (let layer = 0; layer < textures.length; layer++) {
      const texture = textures[layer];
      const mipmap = texture.mipmaps[level] as CompressedTextureMipmap | undefined;
      if (texture.format !== first.format || mipmap === undefined || mipmap.data.byteLength !== layerBytes || texture.mipmaps.length !== l) {
        throw new Error('Array texture layers must share size, format and mip count.');
      }
      data.set(new Uint8Array(mipmap.data.buffer, mipmap.data.byteOffset, layerBytes), layer * layerBytes);
    }
    mipmaps.push({ data, width: source.width, height: source.height });
  }
  const array = new CompressedArrayTexture(mipmaps, first.image.width, first.image.height, textures.length, first.format, first.type);
  array.minFilter = first.minFilter;
  array.magFilter = first.magFilter;
  array.colorSpace = first.colorSpace;
  array.premultiplyAlpha = first.premultiplyAlpha;
  array.generateMipmaps = false;
  array.needsUpdate = true;
  return array;
}
