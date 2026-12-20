import {filterObject} from '../util/util.ts';
import {createVisibilityExpression, featureFilter, getCameraIndependentFilter, supportsPropertyExpression} from '@maplibre/maplibre-gl-style-spec';
import {Evented, ErrorEvent, type ErrorEventType} from '../util/evented.ts';
import {Layout, Transitionable, type Transitioning, type Properties, PossiblyEvaluated, PossiblyEvaluatedPropertyValue, TRANSITION_SUFFIX} from './properties.ts';

import type {Bucket} from '../data/bucket.ts';
import type Point from '@mapbox/point-geometry';
import type {
    FeatureFilter,
    FeatureState,
    LayerSpecification,
    FilterSpecification,
    VisibilitySpecification,
    VisibilityExpression,
    AllPaintProperties,
    AllLayoutProperties,
} from '@maplibre/maplibre-gl-style-spec';
import type {TransitionParameters, PropertyValue} from './properties.ts';
import type {EvaluationParameters} from './evaluation_parameters.ts';
import type {CrossfadeParameters} from './evaluation_parameters.ts';
import type {CustomLayerInterface} from './style_layer/custom_style_layer.ts';
import type {Map} from '../ui/map.ts';
import type {UnwrappedTileID} from '../tile/tile_id.ts';
import type {VectorTileFeatureLike} from '@maplibre/vt-pbf';
import type {ProjectedCamera} from '../camera/projected_camera.ts';
import type {GetElevation} from '../geo/world_types.ts';

export type PaintPropertyEntry = { [K in keyof AllPaintProperties]: {name: K; value: AllPaintProperties[K]} }[keyof AllPaintProperties];

export type QueryIntersectsFeatureParams = {
    /**
     * The geometry to check intersection with.
     * This geometry is in tile coordinates.
     */
    queryGeometry: Point[];
    /**
     * The feature to allow expression evaluation.
     */
    feature: VectorTileFeatureLike;
    /**
     * The feature state to allow expression evaluation.
     */
    featureState: FeatureState;
    /**
     * The geometry of the feature.
     * This geometry is in tile coordinates.
     */
    geometry: Point[][];
    /**
     * The current zoom level.
     */
    zoom: number;
    /**
     * The transform to convert from tile coordinates to pixels.
     */
    projectedCamera: ProjectedCamera;
    /**
     * The number of pixels per tile unit.
     */
    pixelsToTileUnits: number;
    /**
     * The unwrapped tile ID for the tile being queried.
     */
    unwrappedTileID: UnwrappedTileID;
    /**
     * A function to get the elevation of a point in tile coordinates.
     */
    getElevation: GetElevation | undefined;
};

/** Hit testing and paint updates for a layer on the main thread. */
export type MainThreadLayerMethods<T extends StyleLayer> = {
    initializePaint?(layer: T, spec: LayerSpecification): void;
    updatePaint?(layer: T, name: string): void;
    queryRadius(layer: T, bucket: Bucket): number;
    queryIntersectsFeature(layer: T, params: QueryIntersectsFeatureParams): boolean | number;
};

const ERROR_PAINT_NOT_LAYOUT = ' is a PAINT property not a LAYOUT property. Use get/setPaintProperty instead?';
const ERROR_LAYOUT_NOT_PAINT = ' is a LAYOUT property not a PAINT property. Use get/setLayoutProperty instead?';

/**
 * A base class for style layers
 */
export abstract class StyleLayer extends Evented<ErrorEventType> {
    id: string;
    metadata: unknown;
    type: LayerSpecification['type'] | CustomLayerInterface['type'];
    source: string;
    sourceLayer: string;
    minzoom: number;
    maxzoom: number;
    filter: FilterSpecification | void;
    visibility: VisibilitySpecification;
    private _evaluatedVisibility: 'visible' | 'none' | void;

    _crossfadeParameters: CrossfadeParameters;

    _unevaluatedLayout: Layout<any>;
    readonly layout: unknown;

    _transitionablePaint: Transitionable<any>;
    _transitioningPaint: Transitioning<any>;
    readonly paint: unknown;

    _featureFilter: FeatureFilter;

    _visibilityExpression: VisibilityExpression;

    readonly onAdd: ((map: Map) => void);
    readonly onRemove: ((map: Map) => void);

    /**
     * @internal
     * Releases the layer's textures and framebuffers when the layer or its style is removed.
     */
    releaseGPUResources?(): void;

    /** @internal Shared by main-thread layers of the same type. */
    _mainThreadMethods?: MainThreadLayerMethods<this>;

    private _globalState: Record<string, any>; // reference to global state

    constructor(layer: LayerSpecification | CustomLayerInterface, properties: Readonly<{
        layout?: Properties<any>;
        paint?: Properties<any>;
    }>, globalState: Record<string, any>) {
        super();

        this.id = layer.id;
        this.type = layer.type;
        this._globalState = globalState;
        this._featureFilter = {filter: () => true, needGeometry: false, needCamera: false, getGlobalStateRefs: () => new Set<string>()};
        this._visibilityExpression = createVisibilityExpression(this.visibility, `layers[${this.id}].layout.visibility`, globalState);

        if (layer.type === 'custom') return;

        this.metadata = layer.metadata;
        this.minzoom = layer.minzoom;
        this.maxzoom = layer.maxzoom;

        if (layer.type !== 'background') {
            this.source = layer.source;
            this.sourceLayer = layer['source-layer'];
            this.filter = layer.filter;
            this._featureFilter = featureFilter(layer.filter, `layers[${this.id}].filter`, globalState);
        }

        if (properties.layout) {
            this._unevaluatedLayout = new Layout(properties.layout, `layers[${this.id}].layout`, globalState);
        }

        if (properties.paint) {
            this._transitionablePaint = new Transitionable(properties.paint, `layers[${this.id}].paint`, globalState);

            for (const property in layer.paint) {
                this.setPaintProperty(property as keyof AllPaintProperties, layer.paint[property as keyof typeof layer.paint]);
            }
            for (const property in layer.layout) {
                this.setLayoutProperty(property as keyof AllLayoutProperties, layer.layout[property as keyof typeof layer.layout]);
            }

            this._transitioningPaint = this._transitionablePaint.untransitioned();
            this.paint = new PossiblyEvaluated(properties.paint);
        }
    }

    /** Sets the layer's filter, or throws and keeps the current one if the new filter does not compile. */
    setFilter(filter: FilterSpecification | void): void {
        this._featureFilter = featureFilter(filter, `layers[${this.id}].filter`, this._globalState);
        this.filter = filter;
    }

    /**
     * Returns the part of the filter that is applied when a tile is built: the whole filter, unless it reads the
     * camera, in which case symbol placement applies the rest.
     */
    getTileFilter(): FeatureFilter {
        if (!this._featureFilter.needCamera) return this._featureFilter;
        const rootKey = `layers[${this.id}].filter`;
        return featureFilter(getCameraIndependentFilter(this.filter, rootKey), rootKey, this._globalState);
    }

    getCrossfadeParameters(): CrossfadeParameters {
        return this._crossfadeParameters;
    }

    getLayoutProperty<K extends keyof AllLayoutProperties>(name: K): AllLayoutProperties[K] {
        if (name === 'visibility') {
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- otherwise typescript fails with error TS2590: Expression produces a union type that is too complex to represent
            return this.visibility as AllLayoutProperties[K];
        }
        if (this._transitionablePaint?.hasProperty(name)) {
            throw new Error(name + ERROR_PAINT_NOT_LAYOUT);
        }
        if (!this._unevaluatedLayout) {
            throw new Error(`Cannot get layout property "${name}" on layer type "${this.type}" which has no layout properties.`);
        }
        return this._unevaluatedLayout.getValue(name);
    }

    /**
     * Get list of global state references that are used within layout or filter properties.
     * This is used to determine if layer source need to be reloaded when global state property changes.
     *
     */
    getLayoutAffectingGlobalStateRefs(): Set<string> {
        const globalStateRefs = new Set<string>();

        for (const globalStateRef of this._visibilityExpression.getGlobalStateRefs()) {
            globalStateRefs.add(globalStateRef);
        }

        if (this._unevaluatedLayout) {
            for (const propertyName in this._unevaluatedLayout._values) {
                const value = this._unevaluatedLayout._values[propertyName];

                for (const globalStateRef of value.getGlobalStateRefs()) {
                    globalStateRefs.add(globalStateRef);
                }
            }
        }

        for (const globalStateRef of this._featureFilter.getGlobalStateRefs()) {
            globalStateRefs.add(globalStateRef);
        }

        return globalStateRefs;
    }

    /**
     * Get list of global state references that are used within paint properties.
     * This is used to determine if layer needs to be repainted when global state property changes.
     *
     */
    getPaintAffectingGlobalStateRefs(): globalThis.Map<string, PaintPropertyEntry[]> {
        const globalStateRefs = new globalThis.Map<string, PaintPropertyEntry[]>();

        if (this._transitionablePaint) {
            for (const propertyName in this._transitionablePaint._values) {
                const value = this._transitionablePaint._values[propertyName].value;

                for (const globalStateRef of value.getGlobalStateRefs()) {
                    const properties = globalStateRefs.get(globalStateRef) ?? [];
                    properties.push({name: propertyName as keyof AllPaintProperties, value: value.value} as PaintPropertyEntry);
                    globalStateRefs.set(globalStateRef, properties);
                }
            }
        }

        return globalStateRefs;
    }

    /**
     * Get list of global state references that are used within visibility expression.
     * This is used to determine if layer visibility needs to be updated when global state property changes.
     */
    getVisibilityAffectingGlobalStateRefs(): Set<string> {
        return this._visibilityExpression.getGlobalStateRefs();
    }

    setLayoutProperty<K extends keyof AllLayoutProperties>(name: K, value: AllLayoutProperties[K]): void {
        if (name === 'visibility') {
            this.visibility = value as VisibilitySpecification;
            this._visibilityExpression.setValue(value as VisibilitySpecification);
            this.recalculateVisibility();
            return;
        }

        if (this._transitionablePaint?.hasProperty(name)) {
            this.fire(new ErrorEvent(new Error(name + ERROR_PAINT_NOT_LAYOUT)));
            return;
        }

        this._unevaluatedLayout.setValue(name, value);
    }

    getPaintProperty<K extends keyof AllPaintProperties>(name: K): AllPaintProperties[K] {
        if (name.endsWith(TRANSITION_SUFFIX)) {
            const baseName = name.slice(0, -TRANSITION_SUFFIX.length);
            if (baseName === 'visibility' || this._unevaluatedLayout?.hasProperty(baseName)) {
                throw new Error(name + ERROR_LAYOUT_NOT_PAINT);
            }
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- otherwise typescript fails with error TS2590: Expression produces a union type that is too complex to represent
            return this._transitionablePaint.getTransition(baseName) as AllPaintProperties[K];
        } else {
            if (name as any === 'visibility' || this._unevaluatedLayout?.hasProperty(name)) {
                throw new Error(name + ERROR_LAYOUT_NOT_PAINT);
            }
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- otherwise typescript fails with error TS2590: Expression produces a union type that is too complex to represent
            return this._transitionablePaint.getValue(name) as AllPaintProperties[K];
        }
    }

    setPaintProperty<K extends keyof AllPaintProperties>(name: K, value: AllPaintProperties[K]): boolean {
        if (name as any === 'visibility' || this._unevaluatedLayout?.hasProperty(name)) {
            this.fire(new ErrorEvent(new Error(name + ERROR_LAYOUT_NOT_PAINT)));
            return false;
        }

        if (name.endsWith(TRANSITION_SUFFIX)) {
            this._transitionablePaint.setTransition(name.slice(0, -TRANSITION_SUFFIX.length), (value as any) || undefined);
            return false;
        } else {
            const transitionable = this._transitionablePaint._values[name];
            const isCrossFadedProperty = transitionable.property.specification['property-type'] === 'cross-faded-data-driven';
            const wasDataDriven = transitionable.value.isDataDriven();
            const oldValue = transitionable.value;

            // Transitionable.setValue uses a free-floating T that can't unify with the AllPaintProperties union -> better types downstream of this code needed
            this._transitionablePaint.setValue(name, value as any);
            this._mainThreadMethods?.updatePaint?.(this, name);

            const newValue = this._transitionablePaint._values[name].value;
            const isDataDriven = newValue.isDataDriven();

            // if a cross-faded value is changed, we need to make sure the new icons get added to each tile's iconAtlas
            // so a call to _updateLayer is necessary, and we return true from this function so it gets called in
            // Style.setPaintProperty
            return isDataDriven || wasDataDriven || isCrossFadedProperty || this._paintPropertyRequiresRelayout(name, oldValue, newValue);
        }
    }

    /**
     * @internal
     * Whether changing a paint property means the layer's tiles have to be laid out again. `setPaintProperty`
     * already rebuilds them for data-driven and cross-faded values; a layer overrides this for paint
     * properties that shape its buckets in other ways. By default no other property does.
     * @param name - The paint property being changed
     * @param oldValue - Its value before the change
     * @param newValue - Its value after the change
     * @returns `true` to rebuild the layer's tiles
     */
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _paintPropertyRequiresRelayout<T, R>(name: string, oldValue: PropertyValue<T, R>, newValue: PropertyValue<T, R>): boolean {
        return false;
    }

    isHidden(zoom: number = this.minzoom, roundMinZoom: boolean = false): boolean {
        if (this.minzoom && zoom < (roundMinZoom ? Math.floor(this.minzoom) : this.minzoom)) return true;
        if (this.maxzoom && zoom >= this.maxzoom) return true;
        return this._evaluatedVisibility === 'none';
    }

    updateTransitions(parameters: TransitionParameters): void {
        this._transitioningPaint = this._transitionablePaint.transitioned(parameters, this._transitioningPaint);
    }

    /** The re-read itself goes through `setPaintProperty`, which also rebuilds colour ramps and relayouts. */
    retainPriorGlobalState(refs: string[], priorGlobalState: Record<string, any>): void {
        this._transitionablePaint?.retainPriorGlobalState(refs, priorGlobalState, this._transitioningPaint);
    }

    hasTransition(): boolean {
        return this._transitioningPaint.hasTransition();
    }

    recalculateVisibility(): void {
        this._evaluatedVisibility = this._visibilityExpression.evaluate();
    }

    recalculate(parameters: EvaluationParameters, availableImages: string[]): void {
        if (parameters.getCrossfadeParameters) {
            this._crossfadeParameters = parameters.getCrossfadeParameters();
        }

        if (this._unevaluatedLayout) {
            (this as any).layout = this._unevaluatedLayout.possiblyEvaluate(parameters, undefined, availableImages);
        }

        (this as any).paint = this._transitioningPaint.possiblyEvaluate(parameters, undefined, availableImages);
    }

    serialize(): LayerSpecification {
        const output: LayerSpecification = {
            'id': this.id,
            'type': this.type as LayerSpecification['type'],
            'source': this.source,
            'source-layer': this.sourceLayer,
            'metadata': this.metadata,
            'minzoom': this.minzoom,
            'maxzoom': this.maxzoom,
            'filter': this.filter as FilterSpecification,
            'layout': this._unevaluatedLayout?.serialize(),
            'paint': this._transitionablePaint?.serialize()
        };

        if (this.visibility) {
            output.layout ||= {};
            output.layout.visibility = this.visibility;
        }

        return filterObject(output, (value, key) => {
            return value !== undefined &&
                !(key === 'layout' && !Object.keys(value).length) &&
                !(key === 'paint' && !Object.keys(value).length);
        });
    }

    queryRadius(bucket: Bucket): number {
        return this._mainThreadMethods?.queryRadius(this, bucket) ?? 0;
    }

    queryIntersectsFeature(params: QueryIntersectsFeatureParams): boolean | number {
        return this._mainThreadMethods?.queryIntersectsFeature(this, params) ?? false;
    }

    is3D(): boolean {
        return false;
    }

    isTileClipped(): boolean {
        return false;
    }

    hasOffscreenPass(): boolean {
        return false;
    }

    resize(): void {
        // noop
    }

    isStateDependent(): boolean {
        for (const property in (this as any).paint._values) {
            const value = (this as any).paint.get(property);
            if (!(value instanceof PossiblyEvaluatedPropertyValue) || !supportsPropertyExpression(value.property.specification)) {
                continue;
            }

            if ((value.value.kind === 'source' || value.value.kind === 'composite') &&
                value.value.isStateDependent) {
                return true;
            }
        }
        return false;
    }
}
