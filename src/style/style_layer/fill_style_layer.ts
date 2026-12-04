import {type QueryIntersectsFeatureParams, StyleLayer} from '../style_layer.ts';
import {FillBucket} from '../../data/bucket/fill_bucket.ts';
import {polygonIntersectsMultiPolygon} from '../../util/intersection_tests.ts';
import {translateDistance, translate} from '../query_utils.ts';
import properties, {type FillLayoutPropsPossiblyEvaluated, type FillPaintPropsPossiblyEvaluated} from './fill_style_layer_properties.g.ts';
import {PossiblyEvaluatedPropertyValue} from '../properties.ts';
import {register} from '../../util/web_worker_transfer.ts';

import type {Transitionable, Transitioning, Layout, PossiblyEvaluated} from '../properties.ts';
import type {Color, CompositeExpression, Feature, FeatureState, FormattedSection, GlobalProperties, ICanonicalTileID, LayerSpecification, SourceExpression} from '@maplibre/maplibre-gl-style-spec';
import type {BucketParameters} from '../../data/bucket.ts';
import type {FillLayoutProps, FillPaintProps} from './fill_style_layer_properties.g.ts';
import type {EvaluationParameters} from '../evaluation_parameters.ts';

/**
 * A data-driven `fill-outline-color` that falls back to the feature's `fill-color` when it evaluates to null,
 * as the style spec defines for an unspecified outline. The property has no default, so the paint binders
 * would otherwise receive null.
 */
class FillOutlineColorExpression {
    private outline: SourceExpression | CompositeExpression;
    private fill: PossiblyEvaluatedPropertyValue<Color>['value'];
    private fillZoom: number;

    constructor(outline: SourceExpression | CompositeExpression, fillColor: PossiblyEvaluatedPropertyValue<Color>) {
        this.outline = outline;
        this.fill = fillColor.value;
        this.fillZoom = fillColor.parameters.zoom;
    }

    get kind(): SourceExpression['kind'] | CompositeExpression['kind'] { return this.outline.kind; }
    get globalStateRefs(): Set<string> { return this.outline.globalStateRefs; }
    get _globalState(): SourceExpression['_globalState'] { return this.outline._globalState; }
    get zoomStops(): number[] { return this.outline.kind === 'composite' ? this.outline.zoomStops : undefined; }
    get interpolationType(): CompositeExpression['interpolationType'] {
        return this.outline.kind === 'composite' ? this.outline.interpolationType : undefined;
    }

    get isStateDependent(): boolean {
        return this.outline.isStateDependent || (this.fill.kind !== 'constant' && this.fill.isStateDependent);
    }

    interpolationFactor(input: number, lower: number, upper: number): number {
        return this.outline.kind === 'composite' ? this.outline.interpolationFactor(input, lower, upper) : 0;
    }

    evaluate(
        globals: GlobalProperties,
        feature?: Feature,
        featureState?: FeatureState,
        canonical?: ICanonicalTileID,
        availableImages?: string[],
        formattedSection?: FormattedSection
    ): Color {
        const color: Color | null | undefined = this.outline.evaluate(globals, feature, featureState, canonical, availableImages, formattedSection);
        if (color != null) return color;
        if (this.fill.kind === 'constant') return this.fill.value;

        return this.fill.evaluate({zoom: this.fillZoom}, feature, featureState, canonical, availableImages);
    }
}

register('FillOutlineColorExpression', FillOutlineColorExpression);

export const isFillStyleLayer = (layer: StyleLayer): layer is FillStyleLayer => layer.type === 'fill';

export class FillStyleLayer extends StyleLayer {
    _unevaluatedLayout: Layout<FillLayoutProps>;
    layout: PossiblyEvaluated<FillLayoutProps, FillLayoutPropsPossiblyEvaluated>;

    _transitionablePaint: Transitionable<FillPaintProps>;
    _transitioningPaint: Transitioning<FillPaintProps>;
    paint: PossiblyEvaluated<FillPaintProps, FillPaintPropsPossiblyEvaluated>;

    constructor(layer: LayerSpecification, globalState: Record<string, any>) {
        super(layer, properties, globalState);
    }

    recalculate(parameters: EvaluationParameters, availableImages: string[]): void {
        super.recalculate(parameters, availableImages);

        const outlineColor = this.paint.get('fill-outline-color');
        const fillColor = this.paint.get('fill-color');
        if (outlineColor.value.kind === 'constant') {
            if (outlineColor.value.value === undefined) this.paint._values['fill-outline-color'] = fillColor;
            return;
        }

        this.paint._values['fill-outline-color'] = new PossiblyEvaluatedPropertyValue(
            outlineColor.property, new FillOutlineColorExpression(outlineColor.value, fillColor), outlineColor.parameters);
    }

    /** Rebuilds the tiles when `fill-rounded-corner-distance` changes, since the bucket rounds the geometry by it. */
    override _paintPropertyRequiresRelayout(name: string): boolean {
        return name === 'fill-rounded-corner-distance';
    }

    createBucket(parameters: BucketParameters<any>): FillBucket {
        return new FillBucket(parameters);
    }

    queryRadius(): number {
        return translateDistance(this.paint.get('fill-translate'));
    }

    queryIntersectsFeature({
        queryGeometry,
        geometry,
        projectedCamera,
        pixelsToTileUnits}: QueryIntersectsFeatureParams
    ): boolean {
        const translatedPolygon = translate(queryGeometry,
            this.paint.get('fill-translate'),
            this.paint.get('fill-translate-anchor'),
            -projectedCamera.bearingInRadians, pixelsToTileUnits);
        return polygonIntersectsMultiPolygon(translatedPolygon, geometry);
    }

    isTileClipped(): boolean {
        return true;
    }
}
