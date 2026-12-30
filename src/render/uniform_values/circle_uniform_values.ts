import {pixelsToTileUnits} from '../../source/pixels_to_tile_units.ts';
import {EXTENT} from '../../data/extent.ts';

import type {Tile} from '../../tile/tile.ts';
import type {CircleStyleLayer} from '../../style/style_layer/circle_style_layer.ts';
import type {ProjectedCamera} from '../../camera/projected_camera.ts';
import type {vec2} from 'gl-matrix';

export type CircleUniformValues = {
    'u_scale_with_map': number;
    'u_pitch_with_map': number;
    'u_extrude_scale': vec2;
    'u_globe_extrude_scale': number;
    'u_translate': vec2;
};

const circleUniformValues = (
    projectedCamera: ProjectedCamera,
    tile: Tile,
    layer: CircleStyleLayer,
    translate: [number, number],
    radiusCorrectionFactor: number
): CircleUniformValues => {
    let pitchWithMap: boolean, extrudeScale: [number, number];
    let globeExtrudeScale: number = 0;
    if (layer.paint.get('circle-pitch-alignment') === 'map') {
        const pixelRatio = pixelsToTileUnits(tile, 1, projectedCamera.zoom);
        pitchWithMap = true;
        extrudeScale = [pixelRatio, pixelRatio];

        // For globe rendering we need to know how much to extrude the circle as an *angle*.
        // The calculation: (one pixel in tile units) / (earth circumference in tile units) * (2PI radians) * radiusCorrectionFactor
        globeExtrudeScale = pixelRatio / (EXTENT * Math.pow(2, tile.tileID.overscaledZ)) * 2.0 * Math.PI * radiusCorrectionFactor;
    } else {
        pitchWithMap = false;
        extrudeScale = projectedCamera.pixelsToGLUnits;
    }

    return {
        'u_scale_with_map': +(layer.paint.get('circle-pitch-scale') === 'map'),
        'u_pitch_with_map': +(pitchWithMap),
        'u_extrude_scale': extrudeScale,
        'u_globe_extrude_scale': globeExtrudeScale,
        'u_translate': translate,
    };
};

export {circleUniformValues};
