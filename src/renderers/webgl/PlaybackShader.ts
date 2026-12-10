import { loopPingPongCode, loopRepeatCode } from '../../utils/animationRecords.js';

/** A row held at its last frame shows only the second frame: it becomes the first, with weight 0. */
const heldFrame = `
  if ( weight >= 1.0 ) {
    first = second;
    weight = 0.0;
  }`;

/**
 * @internal GLSL function `name` returning the first texels of the two nearest frames of a playback row at `clock` and the weight of the
 * second, 0 when only the first frame shows.
 */
export function playbackDeclaration(name: string, parameters: string, texels: string, texelsInt: string, interpolate: boolean): string {
  const frame = interpolate ? 'min( floor( position ), last - 1.0 )' : 'min( floor( position + 0.5 ), last )';
  const second = interpolate ? `first + ${texelsInt}` : 'first';
  const weight = interpolate ? 'position - frame' : '0.0';

  return `void ${name}( vec4 row, float clock${parameters}, out bool baked, out int first, out int second, out float weight ) {
  float code = row.x;
  float last = row.y;
  float loop = mod( code, 4.0 );
  float raw = clock * row.z + row.w;
  float position = clamp( raw, 0.0, last );
  if ( loop == ${String(loopRepeatCode)}.0 ) position = raw - last * floor( raw / last );
  if ( loop == ${String(loopPingPongCode)}.0 ) position = last - abs( raw - 2.0 * last * floor( raw / ( 2.0 * last ) ) - last );
  float frame = ${frame};
  baked = code >= 0.0;
  first = int( ( ( code - loop ) * 0.25 + frame ) * ${texels} );
  second = ${second};
  weight = ${weight};${interpolate ? heldFrame : ''}
}
`;
}
