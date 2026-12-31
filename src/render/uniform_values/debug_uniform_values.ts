import type {Color} from '@maplibre/maplibre-gl-style-spec';

export type DebugUniformValues = {
    'u_color': Color;
    'u_overlay': number;
    'u_overlay_scale': number;
};

const debugUniformValues = (color: Color, scaleRatio: number = 1): DebugUniformValues => ({
    'u_color': color,
    'u_overlay': 0,
    'u_overlay_scale': scaleRatio
});

export {debugUniformValues};
