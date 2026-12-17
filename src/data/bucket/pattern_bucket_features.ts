import type {PossiblyEvaluated} from '../../style/properties.ts';
import type {FillStyleLayer} from '../../style/style_layer/fill_style_layer.ts';
import type {FillExtrusionStyleLayer} from '../../style/style_layer/fill_extrusion_style_layer.ts';
import type {LineStyleLayer} from '../../style/style_layer/line_style_layer.ts';
import type {
    BucketFeature,
    PopulateParameters
} from '../bucket.ts';

type PatternStyleLayers = LineStyleLayer[] | FillStyleLayer[] | FillExtrusionStyleLayer[];

export function hasPattern(type: string, layers: PatternStyleLayers, options: PopulateParameters): boolean {
    const patterns = options.patternDependencies;
    const propertyName = `${type}-pattern`;
    let hasPattern = false;

    for (const layer of layers) {
        const patternProperty = (layer.paint as PossiblyEvaluated<any, any>).get(propertyName);
        if (!patternProperty.isConstant()) {
            hasPattern = true;
            continue;
        }

        const constantPattern = patternProperty.constantOr(null);
        if (!constantPattern) continue;

        hasPattern = true;
        patterns[constantPattern.to] = true;
        patterns[constantPattern.from] = true;

        const expression = layer._transitionablePaint._values[propertyName].value.expression;
        if (expression.kind !== 'camera') continue;

        const {zoom} = patternProperty.parameters;
        for (const stop of expression.zoomStops) {
            if (stop >= zoom + 1) break;
            if (stop > zoom) patterns[expression.evaluate({zoom: stop})] = true;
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
