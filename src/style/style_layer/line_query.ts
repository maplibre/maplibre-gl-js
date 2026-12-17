import {LineStyleLayer} from './line_style_layer.ts';
import {isZoomExpression, Step} from '@maplibre/maplibre-gl-style-spec';
import {polygonIntersectsBufferedMultiLine} from '../../util/intersection_tests.ts';
import {withLayerQuery, type LayerQuery, getMaximumPaintValue, translateDistance, translate, offsetLine} from '../query_utils.ts';

import type {LayerSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {Bucket} from '../../data/bucket.ts';
import type {LineBucket} from '../../data/bucket/line_bucket.ts';
import type {QueryIntersectsFeatureParams} from '../style_layer.ts';

export function createLineLayer(spec: LayerSpecification, globalState: Record<string, unknown>): LineStyleLayer {
    const layer = new LineStyleLayer(spec, globalState);
    layer._handleSpecialPaintPropertyUpdate = updateLinePaint;
    if (spec.paint?.['line-gradient']) layer.stepInterpolant = isStepGradient(layer);
    return withLayerQuery(layer, lineQuery);
}

const lineQuery: LayerQuery<LineStyleLayer> = {
    queryRadius(bucket: Bucket): number {
        const lineBucket = bucket as LineBucket;
        const width = getLineWidth(
            getMaximumPaintValue('line-width', this, lineBucket),
            getMaximumPaintValue('line-gap-width', this, lineBucket));
        const offset = getMaximumPaintValue('line-offset', this, lineBucket);
        return width / 2 + Math.abs(offset) + translateDistance(this.paint.get('line-translate'));
    },

    queryIntersectsFeature({
        queryGeometry,
        feature,
        featureState,
        geometry,
        projectedCamera,
        pixelsToTileUnits}: QueryIntersectsFeatureParams
    ): boolean {
        const translatedPolygon = translate(queryGeometry,
            this.paint.get('line-translate'),
            this.paint.get('line-translate-anchor'),
            -projectedCamera.bearingInRadians, pixelsToTileUnits);
        const halfWidth = pixelsToTileUnits / 2 * getLineWidth(
            this.paint.get('line-width').evaluate(feature, featureState),
            this.paint.get('line-gap-width').evaluate(feature, featureState));
        const lineOffset = this.paint.get('line-offset').evaluate(feature, featureState);
        if (lineOffset) {
            geometry = offsetLine(geometry, lineOffset * pixelsToTileUnits);
        }

        return polygonIntersectsBufferedMultiLine(translatedPolygon, geometry, halfWidth);
    }
};

function getLineWidth(lineWidth: number, lineGapWidth: number): number {
    if (lineGapWidth > 0) {
        return lineGapWidth + 2 * lineWidth;
    } else {
        return lineWidth;
    }
}

function isStepGradient(layer: LineStyleLayer): boolean {
    const expression = layer.gradientExpression();
    return isZoomExpression(expression) && expression._styleExpression.expression instanceof Step;
}

function updateLinePaint(this: LineStyleLayer, name: string): void {
    if (name === 'line-gradient') {
        this.stepInterpolant = isStepGradient(this);
        this.gradientVersion = (this.gradientVersion + 1) % Number.MAX_SAFE_INTEGER;
    }
}
