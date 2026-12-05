/** GLSL declaring `name`, the first texel of item `id` (an `int` expression) in a data texture of `texels` texels per item. */
export function itemTexelGLSL(name: string, sampler: string, id: string, texels: number): string {
  const width = `textureSize( ${sampler}, 0 ).x`;
  const itemsPerRow = texels === 1 ? width : `${width} / ${String(texels)}`;
  const column = `( ${id} & ( ( 1 << ${name}Shift ) - 1 ) )`;
  const firstColumn = texels === 1 ? column : `${column} * ${String(texels)}`;

  return `
  int ${name}Shift = ( floatBitsToInt( float( ${itemsPerRow} ) ) >> 23 ) - 127;
  ivec2 ${name} = ivec2( ${firstColumn}, ${id} >> ${name}Shift );`;
}
