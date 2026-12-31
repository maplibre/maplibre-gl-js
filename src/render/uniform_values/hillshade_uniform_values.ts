import {mat4} from 'gl-matrix';
import {EXTENT} from '../../data/extent.ts';

import type {Tile} from '../../tile/tile.ts';
import type {HillshadeStyleLayer} from '../../style/style_layer/hillshade_style_layer.ts';
import type {DEMData} from '../../data/dem_data.ts';
import type {OverscaledTileID} from '../../tile/tile_id.ts';
import type {ProjectedCamera} from '../../camera/projected_camera.ts';
import type {WorldCoordinateHelper} from '../../geo/world_types.ts';
import type {vec2, vec4} from 'gl-matrix';
import type {Color} from '@maplibre/maplibre-gl-style-spec';

export type HillshadeUniformValues = {
    'u_image': number;
    'u_latrange': vec2;
    'u_exaggeration': number;
    'u_altitudes': number[];
    'u_azimuths': number[];
    'u_accent': Color;
    'u_method': number;
    'u_shadows': Color[];
    'u_highlights': Color[];
};

export type HillshadePrepareUniformValues = {
    'u_matrix': mat4;
    'u_image': number;
    'u_dimension': vec2;
    'u_zoom': number;
    'u_unpack': vec4;
    'u_log2_world_width': number;
};

const hillshadeUniformValues = (
    projectedCamera: ProjectedCamera,
    worldCoordinateHelper: WorldCoordinateHelper,
    tile: Tile,
    layer: HillshadeStyleLayer,
): HillshadeUniformValues => {
    const accent = layer.paint.get('hillshade-accent-color');
    let method;
    switch (layer.paint.get('hillshade-method')) {
        case 'basic':
            method = 4;
            break;
        case 'combined':
            method = 1;
            break;
        case 'igor':
            method = 2;
            break;
        case 'multidirectional':
            method = 3;
            break;
        case 'standard':
        default:
            method = 0;
            break;
    }

    const illumination = layer.getIlluminationProperties();

    for (let i = 0; i < illumination.directionRadians.length; i++) {
        // modify azimuthal angle by map rotation if light is anchored at the viewport
        if (layer.paint.get('hillshade-illumination-anchor') === 'viewport') {
            illumination.directionRadians[i] += projectedCamera.bearingInRadians;
        }
    }
    return {
        'u_image': 0,
        'u_latrange': getTileLatRange(worldCoordinateHelper, tile.tileID),
        'u_exaggeration': layer.paint.get('hillshade-exaggeration'),
        'u_altitudes': illumination.altitudeRadians,
        'u_azimuths': illumination.directionRadians,
        'u_accent': accent,
        'u_method': method,
        'u_highlights': illumination.highlightColor,
        'u_shadows': illumination.shadowColor
    };
};

const hillshadeUniformPrepareValues = (worldCoordinateHelper: WorldCoordinateHelper, tileID: OverscaledTileID, dem: DEMData): HillshadePrepareUniformValues => {

    const stride = dem.stride;
    const matrix = mat4.create();
    // Flip rendering at y axis.
    mat4.ortho(matrix, 0, EXTENT, -EXTENT, 0, 0, 1);
    mat4.translate(matrix, matrix, [0, -EXTENT, 0]);

    return {
        'u_matrix': matrix,
        'u_image': 1,
        'u_dimension': [stride, stride],
        'u_zoom': tileID.overscaledZ,
        'u_unpack': dem.getUnpackVector(),
        'u_log2_world_width': getLog2WorldWidth(worldCoordinateHelper)
    };
};

/**
 * The log2 of the zoom 0 world's width in meters, from which the prepare shader gets the meters per DEM pixel that
 * it divides elevation differences by. A registered CRS's world is its zoom 0 extent wide, in CRS units taken as
 * meters. Mercator keeps 25.2562, which with the shader's 3 for the 8 in its slope kernel is the 28.2562 the shader
 * used before, so its hillshade does not change.
 */
function getLog2WorldWidth(worldCoordinateHelper: WorldCoordinateHelper): number {
    return worldCoordinateHelper.wraps ? 25.2562 : Math.log2(worldCoordinateHelper.metersPerWorldUnit(0.5, 0.5));
}

/**
 * The latitudes of the tile's top and bottom edges, which the hillshade shader uses to correct the mercator
 * scale distortion of slopes (it scales by `cos(lat)`). Only the wrapping, cylindrical mercator plane stretches
 * with latitude; any other plane is rendered in its own units and gets `[0, 0]`: `cos(0)` is 1 and the shader
 * applies no correction.
 */
function getTileLatRange(worldCoordinateHelper: WorldCoordinateHelper, tileID: OverscaledTileID): [number, number] {
    if (!worldCoordinateHelper.wraps) return [0, 0];
    // for scaling the magnitude of a points slope by its latitude
    const tilesAtZoom = Math.pow(2, tileID.canonical.z);
    const y = tileID.canonical.y;
    return [
        worldCoordinateHelper.lngLatFromWorld(0, y / tilesAtZoom).lat,
        worldCoordinateHelper.lngLatFromWorld(0, (y + 1) / tilesAtZoom).lat];
}

export {
    hillshadeUniformValues,
    hillshadeUniformPrepareValues
};
