import {HillshadeStyleLayer} from './style_layer/hillshade_style_layer.ts';
import {ColorReliefStyleLayer} from './style_layer/color_relief_style_layer.ts';
import {BackgroundStyleLayer} from './style_layer/background_style_layer.ts';
import {RasterStyleLayer} from './style_layer/raster_style_layer.ts';
import {CustomStyleLayer, type CustomLayerInterface} from './style_layer/custom_style_layer.ts';
import {createWorkerStyleLayer, type WorkerStyleLayer, type WorkerStyleLayerByType} from './create_worker_style_layer.ts';
import {circleMethods} from './style_layer/circle_style_layer.ts';
import {fillMethods} from './style_layer/fill_style_layer.ts';
import {fillExtrusionMethods} from './style_layer/fill_extrusion_style_layer.ts';
import {heatmapMethods} from './style_layer/heatmap_style_layer.ts';
import {lineMethods} from './style_layer/line_style_layer.ts';

import type {MainThreadLayerMethods} from './style_layer.ts';
import type {LayerSpecification} from '@maplibre/maplibre-gl-style-spec';

export type AnyStyleLayer =
    | WorkerStyleLayer
    | HillshadeStyleLayer
    | ColorReliefStyleLayer
    | BackgroundStyleLayer
    | RasterStyleLayer
    | CustomStyleLayer;

const mainThreadMethods = {
    circle: circleMethods,
    fill: fillMethods,
    'fill-extrusion': fillExtrusionMethods,
    heatmap: heatmapMethods,
    line: lineMethods
} satisfies {
    [K in Exclude<keyof WorkerStyleLayerByType, 'symbol'>]: MainThreadLayerMethods<WorkerStyleLayerByType[K]>;
};

export function createStyleLayer(layer: LayerSpecification | CustomLayerInterface, globalState: Record<string, any>): AnyStyleLayer {
    if (layer.type === 'custom') {
        return new CustomStyleLayer(layer, globalState);
    }
    switch (layer.type) {
        case 'background':
            return new BackgroundStyleLayer(layer, globalState);
        case 'color-relief':
            return new ColorReliefStyleLayer(layer, globalState);
        case 'hillshade':
            return new HillshadeStyleLayer(layer, globalState);
        case 'raster':
            return new RasterStyleLayer(layer, globalState);
        case 'symbol':
            return createWorkerStyleLayer(layer, globalState);
        default: {
            const result = createWorkerStyleLayer(layer, globalState);
            if (!result) return null;

            const methods: MainThreadLayerMethods<WorkerStyleLayer> = mainThreadMethods[layer.type];
            result._mainThreadMethods = methods;
            result.queryRadius = methods.queryRadius;
            result.queryIntersectsFeature = methods.queryIntersectsFeature;
            methods.initializePaint?.(result, layer);
            return result;
        }
    }
}

