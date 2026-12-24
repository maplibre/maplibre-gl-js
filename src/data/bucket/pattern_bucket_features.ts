import type {StylePropertyExpression} from '@maplibre/maplibre-gl-style-spec';
import type {PossiblyEvaluated} from '../../style/properties.ts';
import type {FillStyleLayer} from '../../style/style_layer/fill_style_layer.ts';
import type {FillExtrusionStyleLayer} from '../../style/style_layer/fill_extrusion_style_layer.ts';
import type {LineStyleLayer} from '../../style/style_layer/line_style_layer.ts';
import type {
    BucketFeature,
    PopulateParameters
} from '../bucket.ts';

type PatternStyleLayers = LineStyleLayer[] | FillStyleLayer[] | FillExtrusionStyleLayer[];

/**
 * Adds the patterns that a zoom expression switches to between a tile's zoom and the next integer zoom.
 *
 * The tile is drawn at every camera zoom in that range, and the pattern to draw is evaluated at the exact camera
 * zoom, so a pattern whose stops both lie inside the range is not found by evaluating at integer zooms.
 */
function addZoomStopDependencies(expression: StylePropertyExpression, tileZoom: number, patterns: Record<string, boolean>): void {
    if (expression.kind !== 'camera') return;

    for (const zoom of expression.zoomStops) {
        if (zoom <= tileZoom || zoom >= tileZoom + 1) continue;

        const pattern = expression.evaluate({zoom});
        if (pattern) patterns[pattern] = true;
    }
}

export function hasPattern(type: string, layers: PatternStyleLayers, options: PopulateParameters): boolean {
    const patterns = options.patternDependencies;
    let hasPattern = false;

    for (const layer of layers) {
        const patternProperty = (layer.paint as PossiblyEvaluated<any, any>).get(`${type}-pattern`);
        if (!patternProperty.isConstant()) {
            hasPattern = true;
        }

        const constantPattern = patternProperty.constantOr(null);
        if (constantPattern) {
            hasPattern = true;
            patterns[constantPattern.to] =  true;
            patterns[constantPattern.from] =  true;
            const {expression} = layer._transitionablePaint._values[`${type}-pattern`].value;
            addZoomStopDependencies(expression, patternProperty.parameters.zoom, patterns);
        }
    }

    return hasPattern;
}

export function addPatternDependencies(type: string, layers: PatternStyleLayers, patternFeature: BucketFeature, parameters: { zoom: number }, options: PopulateParameters): BucketFeature {
    const {zoom} = parameters;
    const patterns = options.patternDependencies;
    for (const layer of layers) {
        const patternProperty = (layer.paint  as PossiblyEvaluated<any, any>).get(`${type}-pattern`);

        const patternPropertyValue = patternProperty.value;
        if (patternPropertyValue.kind !== 'constant') {
            let min = patternPropertyValue.evaluate({zoom: zoom - 1}, patternFeature, {}, options.availableImages);
            let mid = patternPropertyValue.evaluate({zoom}, patternFeature, {}, options.availableImages);
            let max = patternPropertyValue.evaluate({zoom: zoom + 1}, patternFeature, {}, options.availableImages);
            min = min?.name ? min.name : min;
            mid = mid?.name ? mid.name : mid;
            max = max?.name ? max.name : max;
            // add to patternDependencies
            patterns[min] = true;
            patterns[mid] = true;
            patterns[max] = true;

            // save for layout
            patternFeature.patterns[layer.id] = {min, mid, max};
        }
    }
    return patternFeature;
}
