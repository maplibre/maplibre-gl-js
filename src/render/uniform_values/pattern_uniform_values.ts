import {pixelsToTileUnits} from '../../source/pixels_to_tile_units.ts';

import type {PatternAtlas} from '../pattern_atlas.ts';
import type {OverscaledTileID} from '../../tile/tile_id.ts';
import type {CrossFaded} from '../../style/properties.ts';
import type {CrossfadeParameters} from '../../style/evaluation_parameters.ts';
import type {Tile} from '../../tile/tile.ts';
import type {ResolvedImage} from '@maplibre/maplibre-gl-style-spec';
import type {ProjectedCamera} from '../../camera/projected_camera.ts';
import type {vec2, vec3} from 'gl-matrix';

type BackgroundPatternUniformValues = {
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

export type PatternUniformValues = {
    // pattern uniforms:
    'u_image': number;
    'u_texsize': vec2;
    'u_scale': vec3;
    'u_fade': number;
    'u_pixel_coord_upper': vec2;
    'u_pixel_coord_lower': vec2;
};

function patternUniformValues(crossfade: CrossfadeParameters, projectedCamera: ProjectedCamera, tile: Tile): PatternUniformValues {

    const tileRatio = 1 / pixelsToTileUnits(tile, 1, projectedCamera.tileZoom);

    const numTiles = Math.pow(2, tile.tileID.overscaledZ);
    const tileSizeAtNearestZoom = tile.tileSize * Math.pow(2, projectedCamera.tileZoom) / numTiles;

    const pixelX = tileSizeAtNearestZoom * (tile.tileID.canonical.x + tile.tileID.wrap * numTiles);
    const pixelY = tileSizeAtNearestZoom * tile.tileID.canonical.y;

    return {
        'u_image': 0,
        'u_texsize': tile.imageAtlasTexture.size,
        'u_scale': [tileRatio, crossfade.fromScale, crossfade.toScale],
        'u_fade': crossfade.t,
        // split the pixel coord into two pairs of 16 bit numbers. The glsl spec only guarantees 16 bits of precision.
        'u_pixel_coord_upper': [pixelX >> 16, pixelY >> 16],
        'u_pixel_coord_lower': [pixelX & 0xFFFF, pixelY & 0xFFFF]
    };
}

function bgPatternUniformValues(
    image: CrossFaded<ResolvedImage>,
    crossfade: CrossfadeParameters,
    patternAtlas: PatternAtlas,
    projectedCamera: ProjectedCamera,
    tile: {
        tileID: OverscaledTileID;
        tileSize: number;
    }
): BackgroundPatternUniformValues {
    const imagePosA = patternAtlas.getPattern(image.from.toString());
    const imagePosB = patternAtlas.getPattern(image.to.toString());
    const {width, height} = patternAtlas.getPixelSize();

    const numTiles = Math.pow(2, tile.tileID.overscaledZ);
    const tileSizeAtNearestZoom = tile.tileSize * Math.pow(2, projectedCamera.tileZoom) / numTiles;

    const pixelX = tileSizeAtNearestZoom * (tile.tileID.canonical.x + tile.tileID.wrap * numTiles);
    const pixelY = tileSizeAtNearestZoom * tile.tileID.canonical.y;

    return {
        'u_image': 0,
        'u_pattern_tl_a': (imagePosA as any).tl,
        'u_pattern_br_a': (imagePosA as any).br,
        'u_pattern_tl_b': (imagePosB as any).tl,
        'u_pattern_br_b': (imagePosB as any).br,
        'u_texsize': [width, height],
        'u_mix': crossfade.t,
        'u_pattern_size_a': (imagePosA as any).displaySize,
        'u_pattern_size_b': (imagePosB as any).displaySize,
        'u_scale_a': crossfade.fromScale,
        'u_scale_b': crossfade.toScale,
        'u_tile_units_to_pixels': 1 / pixelsToTileUnits(tile, 1, projectedCamera.tileZoom),
        // split the pixel coord into two pairs of 16 bit numbers. The glsl spec only guarantees 16 bits of precision.
        'u_pixel_coord_upper': [pixelX >> 16, pixelY >> 16],
        'u_pixel_coord_lower': [pixelX & 0xFFFF, pixelY & 0xFFFF]
    };
}

export {bgPatternUniformValues, patternUniformValues};
