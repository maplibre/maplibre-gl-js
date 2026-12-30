import {patternUniformValues} from './pattern_uniform_values.ts';
import {mat3, vec3} from 'gl-matrix';
import {sphericalToCartesian} from '../../util/util.ts';
import {getCameraMath} from '../../camera/camera_math_factory.ts';

import type {OverscaledTileID} from '../../tile/tile_id.ts';
import type {CrossfadeParameters} from '../../style/evaluation_parameters.ts';
import type {Tile} from '../../tile/tile.ts';
import type {EvaluatedLight} from '../../style/light.ts';
import type {ProjectedCamera} from '../../camera/projected_camera.ts';
import type {vec2} from 'gl-matrix';

export type FillExtrusionUniformValues = {
    'u_lightpos': vec3;
    'u_lightpos_globe': vec3;
    'u_lightintensity': number;
    'u_lightcolor': vec3;
    'u_lightambient': vec3;
    'u_lightmincolor': vec3;
    'u_vertical_gradient': number;
    'u_fill_translate': vec2;
    'u_ao_wall_intensity': number;
    'u_ao_wall_radius': number;
};

export type FillExtrusionPatternUniformValues = {
    'u_lightpos': vec3;
    'u_lightpos_globe': vec3;
    'u_lightintensity': number;
    'u_lightcolor': vec3;
    'u_lightambient': vec3;
    'u_lightmincolor': vec3;
    'u_height_factor': number;
    'u_vertical_gradient': number;
    'u_fill_translate': vec2;
    'u_ao_wall_intensity': number;
    'u_ao_wall_radius': number;
    // pattern uniforms:
    'u_texsize': vec2;
    'u_image': number;
    'u_pixel_coord_upper': vec2;
    'u_pixel_coord_lower': vec2;
    'u_scale': vec3;
    'u_fade': number;
};

const fillExtrusionUniformValues = (
    projectedCamera: ProjectedCamera,
    light: Readonly<EvaluatedLight>,
    shouldUseVerticalGradient: boolean,
    translate: [number, number],
    aoWallIntensity: number,
    aoWallRadius: number,
): FillExtrusionUniformValues => {
    const lightPos = sphericalToCartesian(light.position);
    const lightMat = mat3.create();
    if (light.anchor === 'viewport') {
        mat3.fromRotation(lightMat, projectedCamera.bearingInRadians);
    }
    vec3.transformMat3(lightPos, lightPos, lightMat);
    const transformedLightPos = getCameraMath(projectedCamera).transformLightDirection(projectedCamera, lightPos);

    const lightColor = light.color;
    const ambientColor = light['ambient-color'];
    const ambientIntensity = light['ambient-intensity'];
    const lightMinColor: [number, number, number] = light.hasExplicitAmbient
        ? [0, 0, 0]
        : [0.3 * (1 - lightColor.r), 0.3 * (1 - lightColor.g), 0.3 * (1 - lightColor.b)];

    return {
        'u_lightpos': lightPos,
        'u_lightpos_globe': transformedLightPos,
        'u_lightintensity': light.intensity,
        'u_lightcolor': [lightColor.r, lightColor.g, lightColor.b],
        'u_lightambient': [
            ambientColor.r * ambientIntensity,
            ambientColor.g * ambientIntensity,
            ambientColor.b * ambientIntensity,
        ],
        'u_lightmincolor': lightMinColor,
        'u_vertical_gradient': +shouldUseVerticalGradient,
        'u_fill_translate': translate,
        'u_ao_wall_intensity': aoWallIntensity,
        'u_ao_wall_radius': aoWallRadius,
    };
};

const fillExtrusionPatternUniformValues = (
    projectedCamera: ProjectedCamera,
    light: Readonly<EvaluatedLight>,
    shouldUseVerticalGradient: boolean,
    translate: [number, number],
    aoWallIntensity: number,
    aoWallRadius: number,
    coord: OverscaledTileID,
    crossfade: CrossfadeParameters,
    tile: Tile
): FillExtrusionPatternUniformValues => {
    return {
        ...fillExtrusionUniformValues(projectedCamera, light, shouldUseVerticalGradient, translate, aoWallIntensity, aoWallRadius),
        ...patternUniformValues(crossfade, projectedCamera, tile),
        'u_height_factor': -Math.pow(2, coord.overscaledZ) / tile.tileSize / 8
    };
};

export {
    fillExtrusionUniformValues,
    fillExtrusionPatternUniformValues
};
