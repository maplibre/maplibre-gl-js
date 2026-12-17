import {type MainThreadLayerMethods, type QueryIntersectsFeatureParams, StyleLayer} from '../style_layer.ts';
import properties, {type HeatmapPaintPropsPossiblyEvaluated} from './heatmap_style_layer_properties.g.ts';
import {renderColorRamp} from '../../util/color_ramp.ts';
import {circleIntersection, getMaximumPaintValue} from '../query_utils.ts';

import type {Transitionable, Transitioning, PossiblyEvaluated} from '../properties.ts';
import type {RGBAImage} from '../../util/image.ts';
import type {Texture} from '../../webgl/texture.ts';
import type {Framebuffer} from '../../webgl/framebuffer.ts';
import type {HeatmapPaintProps} from './heatmap_style_layer_properties.g.ts';
import type {LayerSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {Bucket} from '../../data/bucket.ts';
import type {HeatmapBucket} from '../../data/bucket/heatmap_bucket.ts';

export const HEATMAP_FULL_RENDER_FBO_KEY = 'big-fb';

export const isHeatmapStyleLayer = (layer: StyleLayer): layer is HeatmapStyleLayer => layer.type === 'heatmap';

/**
 * A style layer that defines a heatmap
 */
export class HeatmapStyleLayer extends StyleLayer {

    private _heatmapFbos: Map<string, Framebuffer>;
    colorRamp: RGBAImage;
    colorRampTexture: Texture;

    _transitionablePaint: Transitionable<HeatmapPaintProps>;
    _transitioningPaint: Transitioning<HeatmapPaintProps>;
    paint: PossiblyEvaluated<HeatmapPaintProps, HeatmapPaintPropsPossiblyEvaluated>;

    constructor(layer: LayerSpecification, globalState: Record<string, any>) {
        super(layer, properties, globalState);
    }

    get heatmapFbos(): Map<string, Framebuffer> {
        return this._heatmapFbos ??= new Map();
    }

    releaseGPUResources(): void {
        for (const fbo of this.heatmapFbos.values()) {
            fbo.destroy();
        }
        this.heatmapFbos.clear();
        this.colorRampTexture?.destroy();
        this.colorRampTexture = null;
    }

    resize(): void {
        this.heatmapFbos.get(HEATMAP_FULL_RENDER_FBO_KEY)?.destroy();
        this.heatmapFbos.delete(HEATMAP_FULL_RENDER_FBO_KEY);
    }

    hasOffscreenPass(): boolean {
        return this.paint.get('heatmap-opacity') !== 0 && !this.isHidden();
    }
}

export const heatmapMethods: MainThreadLayerMethods<HeatmapStyleLayer> = {
    initializePaint(layer) {
        layer._handleSpecialPaintPropertyUpdate = updateHeatmapPaint;
        updateColorRamp(layer);
    },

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
