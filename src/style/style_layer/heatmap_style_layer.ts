import {type QueryIntersectsFeatureParams, StyleLayer} from '../style_layer.ts';
import {HeatmapBucket} from '../../data/bucket/heatmap_bucket.ts';
import properties, {type HeatmapLayoutPropsPossiblyEvaluated, type HeatmapPaintPropsPossiblyEvaluated} from './heatmap_style_layer_properties.g.ts';
import {renderColorRamp} from '../../util/color_ramp.ts';
import {circleIntersection, getMaximumPaintValue} from '../query_utils.ts';
import {polygonIntersectsBufferedMultiLine, polygonIntersectsMultiPolygon} from '../../util/intersection_tests.ts';

import type {Transitionable, Transitioning, Layout, PossiblyEvaluated} from '../properties.ts';
import type {RGBAImage} from '../../util/image.ts';
import type {Texture} from '../../webgl/texture.ts';
import type {Framebuffer} from '../../webgl/framebuffer.ts';
import type {HeatmapLayoutProps, HeatmapPaintProps} from './heatmap_style_layer_properties.g.ts';
import type {LayerSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {Bucket} from '../../data/bucket.ts';
import type {HeatmapBucket} from '../../data/bucket/heatmap_bucket.ts';

export const HEATMAP_FULL_RENDER_FBO_KEY = 'big-fb';

export const isHeatmapStyleLayer = (layer: StyleLayer): layer is HeatmapStyleLayer => layer.type === 'heatmap';

/**
 * A style layer that defines a heatmap
 */
export class HeatmapStyleLayer extends StyleLayer {

    heatmapFbos: Map<string, Framebuffer>;
    colorRamp: RGBAImage;
    colorRampTexture: Texture;

    _unevaluatedLayout: Layout<HeatmapLayoutProps>;
    layout: PossiblyEvaluated<HeatmapLayoutProps, HeatmapLayoutPropsPossiblyEvaluated>;

    _transitionablePaint: Transitionable<HeatmapPaintProps>;
    _transitioningPaint: Transitioning<HeatmapPaintProps>;
    paint: PossiblyEvaluated<HeatmapPaintProps, HeatmapPaintPropsPossiblyEvaluated>;

    constructor(layer: LayerSpecification, globalState: Record<string, any>) {
        super(layer, properties, globalState);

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

    /** Frees the layer's density textures, which are sized to the screen and remade at the new size. */
    resize(): void {
        for (const fbo of this.heatmapFbos.values()) fbo.destroy();
        this.heatmapFbos.clear();
    }

    /**
     * Whether lines are spread along their length rather than drawn at their vertices, with
     * `heatmap-geometry-mode: line` or `polygon`. Polygons are then spread too: along their
     * outlines with `line`, and over their area with `polygon`.
     */
    isSpreadingLines(): boolean {
        const mode = this.layout.get('heatmap-geometry-mode');
        return mode === 'line' || mode === 'polygon';
    }

    /** Whether polygons are filled over their area rather than drawn as outlines, with `heatmap-geometry-mode: polygon`. */
    isFillingPolygons(): boolean {
        return this.layout.get('heatmap-geometry-mode') === 'polygon';
    }

    queryRadius(bucket: Bucket): number {
        const heatmapBucket = bucket as HeatmapBucket;
        const pointRadius = getMaximumPaintValue('heatmap-radius', this, heatmapBucket);
        if (!this.isSpreadingLines() || this.paint.get('heatmap-radius').value.kind === 'constant') return pointRadius;

        return Math.max(pointRadius,
            heatmapBucket.lines.programConfigurations.get(this.id).getMaxValue('heatmap-radius'),
            heatmapBucket.fills.programConfigurations.get(this.id).getMaxValue('heatmap-radius'));
    }

    /**
     * With `heatmap-geometry-mode: line`, lines and polygon outlines are hit anywhere within their
     * radius, and with `polygon` so is anywhere inside a polygon, since its heat spreads that far past
     * its edge. Points, and every feature with `point`, are hit within the radius of a vertex.
     */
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
        const radius = this.paint.get('heatmap-radius').evaluate(feature, featureState) * pixelsToTileUnits;
        if (this.isFillingPolygons() && feature.type === 3 && polygonIntersectsMultiPolygon(queryGeometry, geometry)) return true;
        if (this.isSpreadingLines() && feature.type !== 1) return polygonIntersectsBufferedMultiLine(queryGeometry, geometry, radius);

        return circleIntersection({
            queryGeometry,
            size: radius,
            projectedCamera,
            unwrappedTileID,
            getElevation
        }, geometry);
    }

    hasOffscreenPass(): boolean {
        return this.paint.get('heatmap-opacity') !== 0 && !this.isHidden();
    }
}
