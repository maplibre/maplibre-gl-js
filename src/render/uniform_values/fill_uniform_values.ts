import {patternUniformValues} from './pattern_uniform_values.ts';

import type {CrossfadeParameters} from '../../style/evaluation_parameters.ts';
import type {Tile} from '../../tile/tile.ts';
import type {ProjectedCamera} from '../../camera/projected_camera.ts';
import type {vec2, vec3} from 'gl-matrix';

export type FillUniformValues = {
    'u_fill_translate': vec2;
};

export type FillOutlineUniformValues = {
    'u_fill_translate': vec2;
};

export type FillPatternUniformValues = {
    // pattern uniforms:
    'u_texsize': vec2;
    'u_image': number;
    'u_pixel_coord_upper': vec2;
    'u_pixel_coord_lower': vec2;
    'u_scale': vec3;
    'u_fade': number;
    'u_sdf_pattern': number;
    'u_fill_translate': vec2;
};

export type FillOutlinePatternUniformValues = {
    // pattern uniforms:
    'u_texsize': vec2;
    'u_image': number;
    'u_pixel_coord_upper': vec2;
    'u_pixel_coord_lower': vec2;
    'u_scale': vec3;
    'u_fade': number;
    'u_sdf_pattern': number;
    'u_fill_translate': vec2;
};

const fillPatternUniformValues = (
    projectedCamera: ProjectedCamera,
    crossfade: CrossfadeParameters,
    tile: Tile,
    translate: [number, number],
    isSdfPattern: boolean
): FillPatternUniformValues => ({
    ...patternUniformValues(crossfade, projectedCamera, tile),
    'u_fill_translate': translate,
    'u_sdf_pattern': isSdfPattern ? 1 : 0,
});

const fillUniformValues = (translate: [number, number]): FillUniformValues => ({
    'u_fill_translate': translate,
});

const fillOutlineUniformValues = (translate: [number, number]): FillOutlineUniformValues => ({
    'u_fill_translate': translate,
});

const fillOutlinePatternUniformValues = (
    projectedCamera: ProjectedCamera,
    crossfade: CrossfadeParameters,
    tile: Tile,
    translate: [number, number],
    isSdfPattern: boolean
): FillOutlinePatternUniformValues => fillPatternUniformValues(projectedCamera, crossfade, tile, translate, isSdfPattern);

export {
    fillUniformValues,
    fillPatternUniformValues,
    fillOutlineUniformValues,
    fillOutlinePatternUniformValues
};
