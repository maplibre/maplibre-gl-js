import {HillshadeStyleLayer} from './style_layer/hillshade_style_layer.ts';
import {ColorReliefStyleLayer} from './style_layer/color_relief_style_layer.ts';
import {BackgroundStyleLayer} from './style_layer/background_style_layer.ts';
import {RasterStyleLayer} from './style_layer/raster_style_layer.ts';
import {CustomStyleLayer, type CustomLayerInterface} from './style_layer/custom_style_layer.ts';
import {CircleStyleLayer} from './style_layer/circle_style_layer.ts';
import {circleQuery} from './style_layer/circle_query.ts';
import {FillStyleLayer} from './style_layer/fill_style_layer.ts';
import {fillQuery} from './style_layer/fill_query.ts';
import {FillExtrusionStyleLayer} from './style_layer/fill_extrusion_style_layer.ts';
import {fillExtrusionQuery} from './style_layer/fill_extrusion_query.ts';
import {createLineLayer} from './style_layer/line_query.ts';
import {createHeatmapLayer} from './style_layer/heatmap_query.ts';
import {SymbolStyleLayer} from './style_layer/symbol_style_layer.ts';
import {withLayerQuery} from './query_utils.ts';

import type {WorkerStyleLayer} from './create_worker_style_layer.ts';
import type {LayerSpecification} from '@maplibre/maplibre-gl-style-spec';

export type AnyStyleLayer =
    | WorkerStyleLayer
    | HillshadeStyleLayer
    | ColorReliefStyleLayer
    | BackgroundStyleLayer
    | RasterStyleLayer
    | CustomStyleLayer;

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
        case 'circle':
            return withLayerQuery(new CircleStyleLayer(layer, globalState), circleQuery);
        case 'fill':
            return withLayerQuery(new FillStyleLayer(layer, globalState), fillQuery);
        case 'fill-extrusion':
            return withLayerQuery(new FillExtrusionStyleLayer(layer, globalState), fillExtrusionQuery);
        case 'line':
            return createLineLayer(layer, globalState);
        case 'heatmap':
            return createHeatmapLayer(layer, globalState);
        case 'symbol':
            return new SymbolStyleLayer(layer, globalState);
        default:
            return null;
    }
}

