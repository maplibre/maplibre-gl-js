import type {ColorReliefStyleLayer} from '../../style/style_layer/color_relief_style_layer.ts';
import type {DEMData} from '../../data/dem_data.ts';
import type {vec2, vec4} from 'gl-matrix';

export type ColorReliefUniformValues = {
    'u_image': number;
    'u_unpack': vec4;
    'u_dimension': vec2;
    'u_elevation_stops': number;
    'u_color_stops': number;
    'u_color_ramp_size': number;
    'u_opacity': number;
    'u_resampling_nearest': number;
};

const colorReliefUniformValues = (
    layer: ColorReliefStyleLayer,
    dem: DEMData,
    colorRampSize: number = 0
): ColorReliefUniformValues => {

    return {
        'u_image': 0,
        'u_unpack': dem.getUnpackVector(),
        'u_dimension': [dem.stride, dem.stride],
        'u_elevation_stops': 1,
        'u_color_stops': 4,
        'u_color_ramp_size': colorRampSize,
        'u_opacity': layer.paint.get('color-relief-opacity'),
        'u_resampling_nearest': layer.paint.get('resampling') === 'nearest' ? 1 : 0
    };
};

export {colorReliefUniformValues};
