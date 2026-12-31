import {pixelsToTileUnits} from '../../source/pixels_to_tile_units.ts';
import {translatePosition} from '../../util/util.ts';

import type {Tile} from '../../tile/tile.ts';
import type {LineStyleLayer} from '../../style/style_layer/line_style_layer.ts';
import type {LineAtlas} from '../line_atlas.ts';
import type {CrossfadeParameters} from '../../style/evaluation_parameters.ts';
import type {ProjectedCamera} from '../../camera/projected_camera.ts';
import type {vec2, vec3} from 'gl-matrix';

export type LineUniformValues = {
    'u_translation': vec2;
    'u_ratio': number;
    'u_height_from_ground': number;
};

export type LineGradientUniformValues = {
    'u_translation': vec2;
    'u_ratio': number;
    'u_image': number;
    'u_image_height': number;
};

export type LinePatternUniformValues = {
    'u_translation': vec2;
    'u_texsize': vec2;
    'u_ratio': number;
    'u_image': number;
    'u_scale': vec3;
    'u_fade': number;
};

export type LineSDFUniformValues = {
    'u_translation': vec2;
    'u_ratio': number;
    'u_tileratio': number;
    'u_crossfade_from': number;
    'u_crossfade_to': number;
    'u_image': number;
    'u_mix': number;
    'u_lineatlas_width': number;
    'u_lineatlas_height': number;
};

export type LineGradientSDFUniformValues = {
    'u_translation': vec2;
    'u_ratio': number;
    'u_image': number;
    'u_image_height': number;
    'u_tileratio': number;
    'u_crossfade_from': number;
    'u_crossfade_to': number;
    'u_image_dash': number;
    'u_mix': number;
    'u_lineatlas_width': number;
    'u_lineatlas_height': number;
};

const lineUniformValues = (
    projectedCamera: ProjectedCamera,
    tile: Tile,
    layer: LineStyleLayer,
    ratioScale: number,
): LineUniformValues => {
    return {
        'u_translation': calculateTranslation(projectedCamera, tile, layer),
        'u_ratio': ratioScale / pixelsToTileUnits(tile, 1, projectedCamera.zoom),
        'u_height_from_ground': Number(layer.heightMode === 'ground'),
    };
};

const lineGradientUniformValues = (
    projectedCamera: ProjectedCamera,
    tile: Tile,
    layer: LineStyleLayer,
    ratioScale: number,
    imageHeight: number,
): LineGradientUniformValues => {
    return {...lineUniformValues(projectedCamera, tile, layer, ratioScale), 'u_image': 0,
        'u_image_height': imageHeight};
};

const linePatternUniformValues = (
    projectedCamera: ProjectedCamera,
    tile: Tile,
    layer: LineStyleLayer,
    ratioScale: number,
    crossfade: CrossfadeParameters,
): LinePatternUniformValues => {
    const tileZoomRatio = calculateTileRatio(tile, projectedCamera);
    return {
        'u_translation': calculateTranslation(projectedCamera, tile, layer),
        'u_texsize': tile.imageAtlasTexture.size,
        // camera zoom ratio
        'u_ratio': ratioScale / pixelsToTileUnits(tile, 1, projectedCamera.zoom),
        'u_image': 0,
        'u_scale': [tileZoomRatio, crossfade.fromScale, crossfade.toScale],
        'u_fade': crossfade.t,
    };
};

const lineSDFUniformValues = (
    projectedCamera: ProjectedCamera,
    lineAtlas: LineAtlas,
    tile: Tile,
    layer: LineStyleLayer,
    ratioScale: number,
    crossfade: CrossfadeParameters,
): LineSDFUniformValues => {
    const tileRatio = calculateTileRatio(tile, projectedCamera);

    return {...lineUniformValues(projectedCamera, tile, layer, ratioScale), 'u_tileratio': tileRatio,
        'u_crossfade_from': crossfade.fromScale,
        'u_crossfade_to': crossfade.toScale,
        'u_image': 0,
        'u_mix': crossfade.t,
        'u_lineatlas_width': lineAtlas.width,
        'u_lineatlas_height': lineAtlas.height};
};

const lineGradientSDFUniformValues = (
    projectedCamera: ProjectedCamera,
    lineAtlas: LineAtlas,
    tile: Tile,
    layer: LineStyleLayer,
    ratioScale: number,
    crossfade: CrossfadeParameters,
    imageHeight: number,
): LineGradientSDFUniformValues => {
    const tileRatio = calculateTileRatio(tile, projectedCamera);

    return {...lineUniformValues(projectedCamera, tile, layer, ratioScale), 'u_image': 0,
        'u_image_height': imageHeight,
        'u_tileratio': tileRatio,
        'u_crossfade_from': crossfade.fromScale,
        'u_crossfade_to': crossfade.toScale,
        'u_image_dash': 1,
        'u_mix': crossfade.t,
        'u_lineatlas_width': lineAtlas.width,
        'u_lineatlas_height': lineAtlas.height};
};

function calculateTileRatio(tile: Tile, projectedCamera: ProjectedCamera) {
    return 1 / pixelsToTileUnits(tile, 1, projectedCamera.tileZoom);
}

function calculateTranslation(projectedCamera: ProjectedCamera, tile: Tile, layer: LineStyleLayer): [number, number] {
    // Translate line points prior to any transformation
    return translatePosition(
        projectedCamera,
        tile,
        layer.paint.get('line-translate'),
        layer.paint.get('line-translate-anchor')
    );
}

export {
    lineUniformValues,
    lineGradientUniformValues,
    linePatternUniformValues,
    lineSDFUniformValues,
    lineGradientSDFUniformValues
};
