import {HeatmapStyleLayerBase} from './heatmap_style_layer_base.ts';
import {renderColorRamp} from '../../util/color_ramp.ts';
import {circleIntersection, getMaximumPaintValue} from '../query_utils.ts';

import type {StyleLayer, QueryIntersectsFeatureParams} from '../style_layer.ts';
import type {RGBAImage} from '../../util/image.ts';
import type {Texture} from '../../webgl/texture.ts';
import type {Framebuffer} from '../../webgl/framebuffer.ts';
import type {LayerSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {Bucket} from '../../data/bucket.ts';
import type {HeatmapBucket} from '../../data/bucket/heatmap_bucket.ts';

export const HEATMAP_FULL_RENDER_FBO_KEY = 'big-fb';

export const isHeatmapStyleLayer = (layer: StyleLayer): layer is HeatmapStyleLayer => layer instanceof HeatmapStyleLayer;

/**
 * A style layer that defines a heatmap
 */
export class HeatmapStyleLayer extends HeatmapStyleLayerBase {

    heatmapFbos: Map<string, Framebuffer>;
    colorRamp: RGBAImage;
    colorRampTexture: Texture;

    constructor(layer: LayerSpecification, globalState: Record<string, any>) {
        super(layer, globalState);

        this.heatmapFbos = new Map();
        // make sure color ramp texture is generated for default heatmap color too
        this._updateColorRamp();
    }

    _handleSpecialPaintPropertyUpdate(name: string): void {
        if (name === 'heatmap-color') {
            this._updateColorRamp();
        }
    }

    _updateColorRamp(): void {
        const expression = this._transitionablePaint._values['heatmap-color'].value.expression;
        this.colorRamp = renderColorRamp({
            expression,
            evaluationKey: 'heatmapDensity',
            image: this.colorRamp
        });
        this.colorRampTexture?.destroy();
        this.colorRampTexture = null;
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

    queryRadius(bucket: Bucket): number {
        return getMaximumPaintValue('heatmap-radius', this, bucket as HeatmapBucket);
    }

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

    hasOffscreenPass(): boolean {
        return this.paint.get('heatmap-opacity') !== 0 && !this.isHidden();
    }
}
