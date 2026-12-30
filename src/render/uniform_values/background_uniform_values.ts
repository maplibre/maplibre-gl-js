import {bgPatternUniformValues} from './pattern_uniform_values.ts';

import type {PatternAtlas} from '../pattern_atlas.ts';
import type {Color, ResolvedImage} from '@maplibre/maplibre-gl-style-spec';
import type {CrossFaded} from '../../style/properties.ts';
import type {CrossfadeParameters} from '../../style/evaluation_parameters.ts';
import type {OverscaledTileID} from '../../tile/tile_id.ts';
import type {ProjectedCamera} from '../../camera/projected_camera.ts';
import type {vec2} from 'gl-matrix';

export type BackgroundUniformValues = {
    'u_opacity': number;
    'u_color': Color;
};

export type BackgroundPatternUniformValues = {
    'u_opacity': number;
    // pattern uniforms:
    'u_image': number;
    'u_pattern_tl_a': vec2;
    'u_pattern_br_a': vec2;
    'u_pattern_tl_b': vec2;
    'u_pattern_br_b': vec2;
    'u_texsize': vec2;
    'u_mix': number;
    'u_pattern_size_a': vec2;
    'u_pattern_size_b': vec2;
    'u_scale_a': number;
    'u_scale_b': number;
    'u_pixel_coord_upper': vec2;
    'u_pixel_coord_lower': vec2;
    'u_tile_units_to_pixels': number;
};

const backgroundUniformValues = (opacity: number, color: Color): BackgroundUniformValues => ({
    'u_opacity': opacity,
    'u_color': color
});

const backgroundPatternUniformValues = (
    opacity: number,
    patternAtlas: PatternAtlas,
    projectedCamera: ProjectedCamera,
    image: CrossFaded<ResolvedImage>,
    tile: {
        tileID: OverscaledTileID;
        tileSize: number;
    },
    crossfade: CrossfadeParameters
): BackgroundPatternUniformValues => ({
    ...bgPatternUniformValues(image, crossfade, patternAtlas, projectedCamera, tile),
    'u_opacity': opacity
});

export {
    backgroundUniformValues,
    backgroundPatternUniformValues
};
