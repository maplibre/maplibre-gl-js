import {CircleStyleLayerBase} from './style_layer/circle_style_layer_base.ts';
import {FillStyleLayerBase} from './style_layer/fill_style_layer_base.ts';
import {FillExtrusionStyleLayerBase} from './style_layer/fill_extrusion_style_layer_base.ts';
import {HeatmapStyleLayerBase} from './style_layer/heatmap_style_layer_base.ts';
import {LineStyleLayerBase} from './style_layer/line_style_layer_base.ts';
import {SymbolStyleLayer} from './style_layer/symbol_style_layer.ts';

import type {LayerSpecification} from '@maplibre/maplibre-gl-style-spec';

export type WorkerStyleLayerByType = {
    circle: CircleStyleLayerBase;
    fill: FillStyleLayerBase;
    'fill-extrusion': FillExtrusionStyleLayerBase;
    heatmap: HeatmapStyleLayerBase;
    line: LineStyleLayerBase;
    symbol: SymbolStyleLayer;
};

export type WorkerStyleLayer = WorkerStyleLayerByType[keyof WorkerStyleLayerByType];

/**
 * Creates a layer for bucket construction, or returns `null` for layers without vector tile buckets.
 * Rendering and feature queries belong in the main-thread subclasses.
 */
export function createWorkerStyleLayer(layer: LayerSpecification, globalState: Record<string, any>): WorkerStyleLayer | null {
    switch (layer.type) {
        case 'circle':
            return new CircleStyleLayerBase(layer, globalState);
        case 'fill':
            return new FillStyleLayerBase(layer, globalState);
        case 'fill-extrusion':
            return new FillExtrusionStyleLayerBase(layer, globalState);
        case 'heatmap':
            return new HeatmapStyleLayerBase(layer, globalState);
        case 'line':
            return new LineStyleLayerBase(layer, globalState);
        case 'symbol':
            return new SymbolStyleLayer(layer, globalState);
        default:
            return null;
    }
}
