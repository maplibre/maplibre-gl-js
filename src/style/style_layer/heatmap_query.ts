import {HeatmapStyleLayer} from './heatmap_style_layer.ts';
import {renderColorRamp} from '../../util/color_ramp.ts';
import {withLayerQuery, type LayerQuery, circleIntersection, getMaximumPaintValue} from '../query_utils.ts';

import type {LayerSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {Bucket} from '../../data/bucket.ts';
import type {HeatmapBucket} from '../../data/bucket/heatmap_bucket.ts';
import type {QueryIntersectsFeatureParams} from '../style_layer.ts';

export function createHeatmapLayer(spec: LayerSpecification, globalState: Record<string, unknown>): HeatmapStyleLayer {
    const layer = new HeatmapStyleLayer(spec, globalState);
    layer._handleSpecialPaintPropertyUpdate = updateHeatmapPaint;
    updateColorRamp(layer);
    return withLayerQuery(layer, heatmapQuery);
}

const heatmapQuery: LayerQuery<HeatmapStyleLayer> = {
    queryRadius(bucket: Bucket): number {
        return getMaximumPaintValue('heatmap-radius', this, bucket as HeatmapBucket);
    },

    queryIntersectsFeature({
        queryGeometry,
        feature,
        featureState,
        geometry,
        projectedCamera,
        pixelsToTileUnits,
        unwrappedTileID,
        getElevation}: QueryIntersectsFeatureParams
    ): boolean {
        return circleIntersection({
            queryGeometry,
            size: this.paint.get('heatmap-radius').evaluate(feature, featureState) * pixelsToTileUnits,
            projectedCamera,
            unwrappedTileID,
            getElevation
        }, geometry);
    }
};

function updateColorRamp(layer: HeatmapStyleLayer): void {
    const expression = layer._transitionablePaint._values['heatmap-color'].value.expression;
    layer.colorRamp = renderColorRamp({
        expression,
        evaluationKey: 'heatmapDensity',
        image: layer.colorRamp
    });
    layer.colorRampTexture?.destroy();
    layer.colorRampTexture = null;
}

function updateHeatmapPaint(this: HeatmapStyleLayer, name: string): void {
    if (name === 'heatmap-color') {
        updateColorRamp(this);
    }
}
