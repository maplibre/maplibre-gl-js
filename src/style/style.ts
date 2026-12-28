import {mat4} from 'gl-matrix';
import {throwIfAborted} from '../util/abort_error.ts';
import {ErrorEvent, Evented} from '../util/evented.ts';
import {MapSourceDataEvent, MapStyleDataEvent, MapStyleLoadEvent, type MapEventType} from '../ui/events.ts';
import {isRasterStyleLayer} from './style_layer/raster_style_layer.ts';
import {createStyleLayer} from './create_style_layer.ts';
import {loadSprite} from './load_sprite.ts';
import {ImageManager, type MissingImageRequestHandler} from '../render/image_manager.ts';
import {PatternAtlas} from '../render/pattern_atlas.ts';
import {GlyphManager} from '../render/glyph_manager.ts';
import {Light} from './light.ts';
import {Sky} from './sky.ts';
import {LineAtlas} from '../render/line_atlas.ts';
import {clone, ensureError, deepEqual, filterObject} from '../util/util.ts';
import {coerceSpriteToArray} from '../util/style.ts';
import {getJSON, getReferrer} from '../util/ajax.ts';
import {browser} from '../util/browser.ts';
import {now} from '../util/time_control.ts';
import {Dispatcher} from '../util/dispatcher.ts';
import {validateStyle, validateStyleAndEmit, validateAndEmit, emitValidationErrors, SPEC_SOURCE_TYPES} from './validate_style.ts';
import {type QueryRenderedFeaturesOptions, type QueryRenderedFeaturesOptionsStrict, type QueryRenderedFeaturesResults, type QueryRenderedFeaturesResultsItem, type QuerySourceFeatureOptions, queryRenderedFeatures, queryRenderedSymbols, querySourceFeatures} from '../source/query_features.ts';
import {TileManager} from '../tile/tile_manager.ts';
import {LayerTileStrategy} from '../tile/tile_strategy.ts';
import {derefLayers, emptyStyle, diff as diffStyles, type DiffCommand} from '@maplibre/maplibre-gl-style-spec';
import {getGlobalWorkerPool} from '../util/global_worker_pool.ts';
import {rtlMainThreadPluginFactory} from '../source/rtl_text_plugin_main_thread.ts';
import {RTLPluginLoadedEventName} from '../source/rtl_text_plugin_status.ts';
import {PauseablePlacement} from './pauseable_placement.ts';
import {ZoomHistory} from './zoom_history.ts';
import {CrossTileSymbolIndex} from '../symbol/cross_tile_symbol_index.ts';
import {createStyleState} from '../store/style_state.ts';
import {setTerrainOptions, type MapStore} from '../store/map_state.ts';
import {validateCustomStyleLayer} from './style_layer/custom_style_layer.ts';
import {
    type GetDashesParameters,
    type GetDashesResponse,
    MessageType,
    type GetGlyphsParameters,
    type GetImagesParameters,
    type GetImagesResponse
} from '../util/actor_messages.ts';
import {createProjectionFromName} from '../geo/projection/projection_factory.ts';

import type {Source} from '../source/source.ts';
import type {GeoJSONSource} from '../source/geojson_source.ts';
import type {StyleLayer} from './style_layer.ts';
import type {SymbolStyleLayer} from './style_layer/symbol_style_layer.ts';
import type {MapGeoJSONFeature, GeoJSONFeature} from '../util/vectortile_to_geojson.ts';
import type Point from '@mapbox/point-geometry';
import type {Map} from '../ui/map.ts';
import type {StyleImage} from './style_image.ts';
import type {GlyphMap} from './style_glyph.ts';
import type {EvaluationParameters} from './evaluation_parameters.ts';
import type {Placement} from '../symbol/placement.ts';
import type {
    LayerSpecification,
    LineLayerSpecification,
    FilterSpecification,
    StyleSpecification,
    FontFacesSpecification,
    LightSpecification,
    SourceSpecification,
    SpriteSpecification,
    TerrainSpecification,
    ProjectionSpecification,
    SkySpecification,
    StateSpecification,
    AllPaintProperties,
    AllLayoutProperties,
    FeatureState,
    TransitionSpecification,
} from '@maplibre/maplibre-gl-style-spec';
import type {CanvasSourceSpecification} from '../source/canvas_source.ts';
import type {CustomLayerInterface} from './style_layer/custom_style_layer.ts';
import type {Validator} from './validate_style.ts';
import type {Projection} from '../geo/projection/projection.ts';
import type {ProjectedCamera} from '../camera/projected_camera.ts';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';

const empty = emptyStyle();
/**
 * A feature identifier that is bound to a source
 */
export type FeatureIdentifier = {
    /**
     * Unique id of the feature.
     */
    id?: string | number | undefined;
    /**
     * The id of the vector or GeoJSON source for the feature.
     */
    source: string;
    /**
     * *For vector tile sources, `sourceLayer` is required.*
     */
    sourceLayer?: string | undefined;
};

/**
 * The options object related to the {@link Map}'s style related methods
 */
export type StyleOptions = {
    /**
     * If false, style validation will be skipped. Useful in production environment.
     */
    validate?: boolean;
    /**
     * Defines a CSS font-family fallback used only for locally generated CJK (Chinese, Japanese and Korean) characters.
     * The layer's `text-font` families are tried first, then this family, then `sans-serif`.
     * Set to `false` or an empty string to disable this fallback. Clusters and styles without a `glyphs` URL
     * can still render locally.
     * Changing this option forces a full style update.
     */
    localIdeographFontFamily?: string | false;
    /**
     * Defines an initial global state for the map style. It overrides the defaults defined in the map style, as if {@link Map.setGlobalStateProperty} was called after loading the style.
     */
    globalState?: Record<string, any>;
};

/**
 * Supporting type to add validation to another style related type
 */
export type StyleSetterOptions = {
    /**
     * Whether to check if the filter conforms to the MapLibre Style Specification. Disabling validation is a performance optimization that should only be used if you have previously validated the values you will be passing to this function.
     */
    validate?: boolean;
    /**
     * Defines an initial global state for the map style. It overrides the defaults defined in the map style, as if {@link Map.setGlobalStateProperty} was called after loading the style.
     */
    globalState?: Record<string, any>;
};

/**
 * Part of {@link MapOptions.transformStyle} and {@link Map.setStyle} options, transformStyle is a convenience function that allows to modify a style after it is fetched but before it is committed to the map state.
 *
 * This function exposes previous and next styles, it can be commonly used to support a range of functionalities like:
 *
 * - when previous style carries certain 'state' that needs to be carried over to a new style gracefully;
 * - when a desired style is a certain combination of previous and incoming style;
 * - when an incoming style requires modification based on external state.
 * - when an incoming style uses relative paths, which need to be converted to absolute.
 *
 * @param previous - The current style.
 * @param next - The next style.
 * @returns resulting style that will to be applied to the map
 *
 * @example
 * ```ts
 * map.setStyle('https://demotiles.maplibre.org/style.json', {
 *   transformStyle: (previousStyle, nextStyle) => ({
 *       ...nextStyle,
 *       // make relative sprite path like "../sprite" absolute
 *       sprite: new URL(nextStyle.sprite, "https://demotiles.maplibre.org/styles/osm-bright-gl-style/sprites/").href,
 *       // make relative glyphs path like "../fonts/{fontstack}/{range}.pbf" absolute
 *       glyphs: new URL(nextStyle.glyphs, "https://demotiles.maplibre.org/font/").href,
 *       sources: {
 *           // make relative vector url like "../../" absolute
 *           ...nextStyle.sources.map(source => {
 *              if (source.url) {
 *                  source.url = new URL(source.url, "https://tiles.openfreemap.org/planet");
 *              }
 *              return source;
 *           }),
 *           // copy a source from previous style
 *           'osm': previousStyle.sources.osm
 *       },
 *       layers: [
 *           // background layer
 *           nextStyle.layers[0],
 *           // copy a layer from previous style
 *           previousStyle.layers[0],
 *           // other layers from the next style
 *           ...nextStyle.layers.slice(1).map(layer => {
 *               // hide the layers we don't need from demotiles style
 *               if (layer.id.startsWith('geolines')) {
 *                   layer.layout = {...layer.layout || {}, visibility: 'none'};
 *               // filter out US polygons
 *               } else if (layer.id.startsWith('coastline') || layer.id.startsWith('countries')) {
 *                   layer.filter = ['!=', ['get', 'ADM0_A3'], 'USA'];
 *               }
 *               return layer;
 *           })
 *       ]
 *   })
 * });
 * ```
 */
export type TransformStyleFunction = (previous: StyleSpecification | undefined, next: StyleSpecification) => StyleSpecification;

/**
 * The options object related to the {@link Map}'s style related methods
 */
export type StyleSwapOptions = {
    /**
     * If false, force a 'full' update, removing the current style
     * and building the given one instead of attempting a diff-based update.
     */
    diff?: boolean;
    /**
     * TransformStyleFunction is a convenience function
     * that allows to modify a style after it is fetched but before it is committed to the map state. Refer to {@link TransformStyleFunction}.
     */
    transformStyle?: TransformStyleFunction;
};

/**
 * Specifies a layer to be added to a {@link Style}. In addition to a standard {@link LayerSpecification}
 * or a {@link CustomLayerInterface}, a {@link LayerSpecification} with an embedded {@link SourceSpecification} can also be provided.
 */
export type AddLayerObject = LayerSpecification | (Omit<LayerSpecification, 'source'> & {source: SourceSpecification}) | CustomLayerInterface;

/**
 * The Style base class
 */
export class Style extends Evented<MapEventType> {
    map: Map;
    stylesheet: StyleSpecification;
    dispatcher: Dispatcher;
    imageManager: ImageManager;
    patternAtlas: PatternAtlas;
    glyphManager: GlyphManager;
    lineAtlas: LineAtlas;
    light: Light;
    projection: Projection | undefined;
    sky: Sky;

    _frameRequest: AbortController;
    _loadStyleRequest: AbortController;
    _spriteRequest: AbortController;
    _layers: {[_: string]: StyleLayer};
    _serializedLayers: {[_: string]: LayerSpecification};
    _order: string[];
    /**
     * @internal
     * The tile manager of each source, keyed by source id. A null-prototype object, since a layer names its source with
     * an id from the style, and a `__proto__` id would otherwise resolve to `Object.prototype`.
     */
    tileManagers: Record<string, TileManager>;
    /** Picks the tiles of a source's layers. The tile manager of each source has it while {@link isSourceUsed}. */
    private readonly _layerTileStrategy: LayerTileStrategy;
    zoomHistory: ZoomHistory;
    _loaded: boolean;
    _changed: boolean;
    _updatedSources: {[_: string]: 'clear' | 'reload'};
    _updatedLayers: {[_: string]: true};
    _removedLayers: {[_: string]: StyleLayer};
    _changedImages: {[_: string]: true};
    _imagesListDirty: boolean;
    _glyphsDidChange: boolean;
    _updatedPaintProps: {[layer: string]: true};
    _layerOrderChanged: boolean;
    /**
     * The symbol layers of each source, built on demand by {@link Style.getSymbolLayersOfSource} and dropped when a layer is added or removed.
     * @internal
     */
    _symbolLayersBySource: Record<string, SymbolStyleLayer[]> | null;
    _symbolPlacementTriggered: boolean;
    _placedProjectionTransition: number;
    _initialGlobalState: Record<string, any>;
    _globalState: Record<string, any>;
    crossTileSymbolIndex: CrossTileSymbolIndex;
    pauseablePlacement: PauseablePlacement;
    placement: Placement;
    z: number;
    /** The map's store, in whose `style` field the style keeps its state, see {@link MapState}. */
    private readonly _store: MapStore;

    constructor(map: Map, store: MapStore, options: StyleOptions = {}) {
        super();

        this.map = map;
        this._store = store;
        this._layerTileStrategy = new LayerTileStrategy(map._zoomLevelsToOverscale);
        this._store.setState({style: createStyleState(options)});
        this.dispatcher = new Dispatcher(getGlobalWorkerPool(), map._getMapId()).setEventedParent(this);
        this.dispatcher.registerMessageHandler(MessageType.getGlyphs, (mapId, params) => {
            return this.getGlyphs(mapId, params);
        });
        this.dispatcher.registerMessageHandler(MessageType.getImages, (mapId, params) => {
            return this.getImages(mapId, params);
        });
        this.dispatcher.registerMessageHandler(MessageType.getDashes, (mapId, params) => {
            return this.getDashes(mapId, params);
        });
        this.imageManager = new ImageManager();
        this.imageManager.setEventedParent(this);
        this.imageManager.setMissingImageResolver(map._missingStyleImageResolver);
        this.patternAtlas = new PatternAtlas(this.imageManager);
        const glyphLang = map._container?.lang || (typeof document !== 'undefined' && document.documentElement?.lang) || undefined;
        this.glyphManager = new GlyphManager(map._requestManager, options.localIdeographFontFamily, glyphLang);
        this.lineAtlas = new LineAtlas(256, 512);
        this.crossTileSymbolIndex = new CrossTileSymbolIndex();

        this._setInitialValues();
        this._initialGlobalState = options.globalState ?? {};

        this._resetUpdates();

        this.dispatcher.broadcast(MessageType.setReferrer, getReferrer());
        rtlMainThreadPluginFactory().on(RTLPluginLoadedEventName, this._rtlPluginLoaded);

        this.on('data', (event) => {
            if (event.dataType !== 'source' || event.sourceDataType !== 'metadata') {
                return;
            }

            const tileManager = this.tileManagers[event.sourceId];
            if (!tileManager) {
                return;
            }

            const source = tileManager.getSource();
            if (!source?.vectorLayerIds) {
                return;
            }

            for (const layerId in this._layers) {
                const layer = this._layers[layerId];
                if (layer.source === source.id) {
                    this._validateLayer(layer);
                }
            }
        });
    }

    private _setInitialValues() {
        this._layers = {};
        this._symbolLayersBySource = null;
        this._order = [];
        this.tileManagers = Object.create(null);
        this.zoomHistory = new ZoomHistory();
        this._imagesListDirty = false;
        this._initialGlobalState = {};
        this._globalState = {};
        this._serializedLayers = {};
        this.stylesheet = null;
        this.light = null;
        this.sky = null;
        this._loaded = false;
        this._changed = false;
        this._updatedLayers = {};
        this._updatedSources = {};
        this._changedImages = {};
        this._glyphsDidChange = false;
        this._updatedPaintProps = {};
        this._layerOrderChanged = false;
        this._symbolPlacementTriggered = false;
        this._placedProjectionTransition = undefined;
        this.crossTileSymbolIndex = new (this.crossTileSymbolIndex?.constructor || Object)();
        this.pauseablePlacement = undefined;
        this.placement = undefined;
        this.z = 0;
    }

    _rtlPluginLoaded: () => void = () => {
        for (const id in this.tileManagers) {
            const sourceType = this.tileManagers[id].getSource().type;
            if (sourceType === 'vector' || sourceType === 'geojson') {
                // Non-vector sources don't have any symbols buckets to reload when the RTL text plugin loads
                // They also load more quickly, so they're more likely to have already displaying tiles
                // that would be unnecessarily booted by the plugin load event
                this.tileManagers[id].reload(); // Should be a no-op if the plugin loads before any tiles load
            }
        }
    };

    setGlobalStateProperty(name: string, value: any): this {
        this._checkLoaded();

        const newValue = value === null ?
            this.stylesheet.state?.[name]?.default ?? null :
            value;

        this._setGlobalStateValues({[name]: newValue});
        return this;
    }

    getGlobalState(): Record<string, any> {
        return this._globalState;
    }

    setGlobalState(newStylesheetState: StateSpecification): void {
        this._checkLoaded();

        const values: Record<string, any> = {};
        const propertyNames = new Set([...Object.keys(newStylesheetState ?? {}), ...Object.keys(this._initialGlobalState)]);
        for (const propertyName of propertyNames) {
            // Initial global state has priority over global state defaults defined in the map style
            values[propertyName] = this._initialGlobalState[propertyName] ?? newStylesheetState[propertyName]?.default ?? null;
        }

        this._setGlobalStateValues(values);
    }

    /** Sets the keys in `values` that differ, keeping a copy of the state from before so readers transition from it. */
    _setGlobalStateValues(values: Record<string, any>): void {
        const changedGlobalStateRefs: string[] = [];
        for (const ref in values) {
            if (!deepEqual(values[ref], this._globalState[ref])) {
                changedGlobalStateRefs.push(ref);
            }
        }
        if (changedGlobalStateRefs.length === 0) {
            return;
        }

        const priorGlobalState = {...this._globalState};
        for (const ref of changedGlobalStateRefs) {
            this._globalState[ref] = values[ref];
        }

        this._applyGlobalStateChanges(changedGlobalStateRefs, priorGlobalState);
    }

    /**
     * @internal
     * Find all sources that are affected by the global state changes and reload them.
     * Find all paint, light and sky properties that are affected and transition them from `priorGlobalState`, the state before the change.
     * For example, if a layer filter uses global-state expression, this function will find the source id of that layer.
     */
    _applyGlobalStateChanges(globalStateRefs: string[], priorGlobalState: Record<string, any>): void {
        const sourceIdsToReload = new Set<string>();
        const globalStateChange = {};

        for (const ref of globalStateRefs) {
            globalStateChange[ref] = this._globalState[ref];
        }

        for (const layerId in this._layers) {
            const layer = this._layers[layerId];
            layer.retainPriorGlobalState(globalStateRefs, priorGlobalState);

            const layoutAffectingGlobalStateRefs = layer.getLayoutAffectingGlobalStateRefs();
            const paintAffectingGlobalStateRefs = layer.getPaintAffectingGlobalStateRefs();
            const visibilityAffectingGlobalStateRefs = layer.getVisibilityAffectingGlobalStateRefs();

            for (const ref of globalStateRefs) {
                if (layoutAffectingGlobalStateRefs.has(ref)) {
                    sourceIdsToReload.add(layer.source);
                }
                if (paintAffectingGlobalStateRefs.has(ref)) {
                    for (const {name, value} of paintAffectingGlobalStateRefs.get(ref)) {
                        this._updatePaintProperty(layer, name, value);
                    }
                }
                if (visibilityAffectingGlobalStateRefs?.has(ref)) {
                    layer.recalculateVisibility();
                    this._updateLayer(layer);
                }
            }
        }

        const parameters = {now: now(), transition: this.getTransition()};
        // Loading applies the stylesheet's state before the light and the sky exist.
        this.light?.applyGlobalStateChange(globalStateRefs, priorGlobalState, parameters);
        this.sky?.applyGlobalStateChange(globalStateRefs, priorGlobalState, parameters);

        // Propagate global state changes to workers
        this.dispatcher.broadcast(MessageType.updateGlobalState, globalStateChange);

        for (const id in this.tileManagers) {
            if (sourceIdsToReload.has(id)) {
                this._reloadSource(id);
                this._changed = true;
            }
        }
    }

    async loadURL(url: string, options: StyleSwapOptions & StyleSetterOptions = {}, previousStyle?: StyleSpecification): Promise<void> {
        this._setDefinition(url, options);
        this.fire(new MapStyleDataEvent('dataloading'));

        options.validate = typeof options.validate === 'boolean' ?
            options.validate : true;

        this._loadStyleRequest = new AbortController();
        const abortController = this._loadStyleRequest;
        try {
            const request = await this.map._requestManager.transformRequest(url, 'Style');
            throwIfAborted(abortController.signal);

            const response = await getJSON<StyleSpecification>(request, abortController);
            if (this._loadStyleRequest === abortController) {
                // Clear this request only if it is still the active style load. A stale
                // request can finish after a newer loadURL() call has already installed
                // another controller, and must not clear that newer abort handle.
                this._loadStyleRequest = null;
            }
            this._load(response.data, options, previousStyle);
        } catch (error) {
            if (this._loadStyleRequest === abortController) {
                this._loadStyleRequest = null;
            }
            if (error && !abortController.signal.aborted) { // ignore abort
                this.fire(new ErrorEvent(ensureError(error)));
            }
        }
    }

    loadJSON(json: StyleSpecification, options: StyleSetterOptions & StyleSwapOptions = {}, previousStyle?: StyleSpecification): void {
        this._setDefinition(json, options);
        this.fire(new MapStyleDataEvent('dataloading'));

        this._frameRequest = new AbortController();
        browser.frameAsync(this._frameRequest, this.map._ownerWindow).then(() => {
            this._frameRequest = null;
            options.validate = options.validate !== false;
            this._load(json, options, previousStyle);
        }).catch(() => {}); // ignore abort
    }

    /**
     * Records in the map's state what the style is loading from, see `StyleState.definition`, with the options it
     * loads with on top of those it was created with.
     */
    private _setDefinition(definition: StyleSpecification | string, options: StyleSwapOptions & StyleSetterOptions): void {
        this._store.setState((state) => ({style: {...state.style, definition, options: {...state.style.options, ...options}}}));
    }

    loadEmpty(): void {
        this.fire(new MapStyleDataEvent('dataloading'));
        this._load(empty, {validate: false});
    }

    /**
     * Loads a style. The global state is set first, since the projection and the layers read it. The projection is
     * created before the sources, which read it as they are added, and the map migrates to it once the layers and the
     * light exist, so `projectiontransition` handlers can read them.
     */
    _load(json: StyleSpecification, options: StyleSwapOptions & StyleSetterOptions, previousStyle?: StyleSpecification): void {
        let nextState = options.transformStyle ? options.transformStyle(previousStyle, json) : json;
        if (options.validate && validateStyleAndEmit(this, nextState)) {
            return;
        }

        nextState = {...nextState};

        this._loaded = true;
        this.stylesheet = nextState;

        this.setGlobalState(this.stylesheet.state ?? null);
        const projectionObjects = createProjectionFromName(this.stylesheet.projection?.type || 'mercator', this._globalState);
        this.projection = projectionObjects.projection;

        for (const id in nextState.sources) {
            this._addSource(id, nextState.sources[id], {validate: false});
        }

        if (nextState.sprite) {
            this._loadSprite(nextState.sprite);
        } else {
            this.imageManager.setLoaded(true);
        }

        this.glyphManager.setURL(nextState.glyphs);
        this.glyphManager.setFontFaces(nextState['font-faces']);
        this._createLayers();

        this.light = new Light(this.stylesheet.light ?? {}, this._globalState);
        this._applyProjection(projectionObjects);

        this.sky = new Sky(this.stylesheet.sky, this._globalState);
        this.sky.setEventedParent(this);

        // The stylesheet's terrain was already validated as part of the style itself.
        this.setTerrain(this.stylesheet.terrain ?? null);

        this.fire(new MapStyleDataEvent('data'));
        this.fire(new MapStyleLoadEvent());
    }

    private _createLayers() {
        const dereferencedLayers = derefLayers(this.stylesheet.layers);

        // Broadcast layers to workers first, so that expensive style processing (createStyleLayer)
        // can happen in parallel on both main and worker threads.
        this.dispatcher.broadcast(MessageType.setLayers, dereferencedLayers);

        this._order = dereferencedLayers.map((layer) => layer.id);
        this._layers = {};
        this._symbolLayersBySource = null;

        // reset serialization field, to be populated only when needed
        this._serializedLayers = null;
        for (const layer of dereferencedLayers) {
            const styledLayer = this._createStyleLayer(layer);
            styledLayer.setEventedParent(this, {layer: {id: layer.id}});
            this._setLayer(layer.id, styledLayer);

            if (isRasterStyleLayer(styledLayer) && this.tileManagers[styledLayer.source]) {
                const rasterFadeDuration = layer.paint?.['raster-fade-duration'] ?? styledLayer.paint.get('raster-fade-duration');
                this.tileManagers[styledLayer.source].setRasterFadeDuration(rasterFadeDuration);
            }
        }
    }

    /**
     * Sets the style layer with the given `id` and drops the grouping of symbol layers by source.
     */
    private _setLayer(id: string, layer: StyleLayer): void {
        this._layers[id] = layer;
        this._symbolLayersBySource = null;
    }

    /**
     * Deletes the style layer with the given `id` and drops the grouping of symbol layers by source.
     */
    private _deleteLayer(id: string): void {
        delete this._layers[id];
        this._symbolLayersBySource = null;
    }

    async _loadSprite(sprite: SpriteSpecification, isUpdate: boolean = false, completion: (err: Error) => void = undefined): Promise<void> {
        this.imageManager.setLoaded(false);

        const abortController = new AbortController();
        this._spriteRequest = abortController;
        let err: Error;
        try {
            const images = await loadSprite(sprite, this.map._requestManager, this.map.getPixelRatio(), abortController);
            if (!images) return;

            for (const spriteId in images) {
                const {loaded, removed} = this.imageManager.setSpriteImages(spriteId, images[spriteId]);
                this._markImagesChanged(removed);
                if (isUpdate) {
                    this._markImagesChanged(loaded);
                }
            }
        } catch (error) {
            err = error;
            if (!abortController.signal.aborted) { // ignore abort
                this.fire(new ErrorEvent(err));
            }
        } finally {
            this._spriteRequest = null;
            this.imageManager.setLoaded(true);

            if (isUpdate) {
                this._changed = true;
            }

            this.dispatcher.broadcast(MessageType.setImages, this.imageManager.listImages());
            this.fire(new MapStyleDataEvent('data'));

            completion?.(err);
        }
    }

    _unloadSprite(): void {
        this._markImagesChanged(this.imageManager.removeAllSpriteImages());

        this._imagesListDirty = true;
        this._changed = true;
        this.fire(new MapStyleDataEvent('data'));
    }

    _createStyleLayer(layer: LayerSpecification | CustomLayerInterface): ReturnType<typeof createStyleLayer> {
        const source = this.tileManagers[(layer as LineLayerSpecification).source]?.getSource();
        return createStyleLayer(layer, this._globalState, source?.heightMode);
    }

    _validateLayer(layer: StyleLayer): void {
        const tileManager = this.tileManagers[layer.source];
        if (!tileManager) {
            return;
        }

        const sourceLayer = layer.sourceLayer;
        if (!sourceLayer) {
            return;
        }

        const source = tileManager.getSource();
        if (source.type === 'geojson' || (source.vectorLayerIds && !source.vectorLayerIds.includes(sourceLayer))) {
            this.fire(new ErrorEvent(new Error(
                `Source layer "${sourceLayer}" ` +
                `does not exist on source "${source.id}" ` +
                `as specified by style layer "${layer.id}".`
            )));
        }
    }

    loaded(): boolean {
        if (!this._loaded)
            return false;

        if (Object.keys(this._updatedSources).length)
            return false;

        for (const id in this.tileManagers)
            if (!this.tileManagers[id].loaded())
                return false;

        return this.imageManager.isLoaded();
    }

    /**
     * @hidden
     * take an array of string IDs, and based on this._layers, generate an array of LayerSpecification
     * @param ids - an array of string IDs, for which serialized layers will be generated. If omitted, all serialized layers will be returned
     * @param returnClone - if true, return a clone of the layer object
     * @returns generated result
     */
    private _serializeByIds(ids: string[], returnClone: boolean = false): LayerSpecification[] {

        const serializedLayersDictionary = this._serializedAllLayers();
        if (!ids || ids.length === 0) {
            return returnClone ? Object.values(clone(serializedLayersDictionary)) : Object.values(serializedLayersDictionary);
        }

        const serializedLayers = [];
        for (const id of ids) {
            // this check will skip all custom layers
            if (serializedLayersDictionary[id]) {
                const toPush = returnClone ? clone(serializedLayersDictionary[id]) : serializedLayersDictionary[id];
                serializedLayers.push(toPush);
            }
        }

        return serializedLayers;
    }

    /**
     * @hidden
     * Lazy initialization of this._serializedLayers dictionary and return it
     * @returns this._serializedLayers dictionary
     */
    private _serializedAllLayers(): {[_: string]: LayerSpecification} {
        let serializedLayers = this._serializedLayers;
        if (serializedLayers) {
            return serializedLayers;
        }

        serializedLayers = this._serializedLayers = {};
        const allLayerIds: string [] = Object.keys(this._layers);
        for (const layerId of allLayerIds) {
            const layer = this._layers[layerId];
            if (layer.type !== 'custom') {
                serializedLayers[layerId] = layer.serialize();
            }
        }

        return serializedLayers;
    }

    hasTransitions(): boolean {
        if (this.light?.hasTransition()) {
            return true;
        }

        if (this.sky?.hasTransition()) {
            return true;
        }

        if (this.projection?.hasTransition()) {
            return true;
        }

        for (const id in this.tileManagers) {
            if (this.tileManagers[id].hasTransition()) {
                return true;
            }
        }

        for (const id in this._layers) {
            if (this._layers[id].hasTransition()) {
                return true;
            }
        }

        return false;
    }

    _checkLoaded(): void {
        if (!this._loaded) {
            throw new Error('Style is not done loading.');
        }
    }

    /**
     * @internal
     * Apply queued style updates in a batch and recalculate zoom-dependent paint properties.
     */
    update(parameters: EvaluationParameters): void {
        if (!this._loaded) {
            return;
        }

        const changed = this._changed;
        if (changed) {
            if (this._imagesListDirty) {
                this.dispatcher.broadcast(MessageType.setImages, this.imageManager.listImages());
                this._imagesListDirty = false;
            }

            const updatedIds = Object.keys(this._updatedLayers);
            const removedIds = Object.keys(this._removedLayers);

            if (updatedIds.length || removedIds.length) {
                this._updateWorkerLayers(updatedIds, removedIds);
            }
            for (const id in this._updatedSources) {
                const action = this._updatedSources[id];

                if (action === 'reload') {
                    this._reloadSource(id);
                } else if (action === 'clear') {
                    this._clearSource(id);
                } else {
                    throw new Error(`Invalid action ${action}`);
                }
            }

            this._updateTilesForChangedImages();
            this._updateTilesForChangedGlyphs();

            for (const id in this._updatedPaintProps) {
                this._layers[id].updateTransitions(parameters);
            }

            this._resetUpdates();
        }

        const usedSources = new Set<string>();
        const availableImages = this.imageManager.listImages();
        for (const layerId of this._order) {
            const layer = this._layers[layerId];

            layer.recalculate(parameters, availableImages);
            if (layer.isHidden(parameters.zoom) || !layer.source) continue;

            usedSources.add(layer.source);
        }
        this._updateUsedSources(usedSources);

        this.light.recalculate(parameters);
        this.sky.recalculate(parameters);
        this.projection.recalculate(parameters);
        this.z = parameters.zoom;

        if (changed) {
            this.fire(new MapStyleDataEvent('data'));
        }
    }

    /** Whether a layer that is not hidden draws the tiles of a source. */
    isSourceUsed(id: string): boolean {
        return this.tileManagers[id].hasStrategy(this._layerTileStrategy);
    }

    /**
     * Has each source pick the tiles of its layers for as long as a layer that is not hidden uses it, and fires a
     * `visibility` event for each source whose use has changed, once all of them are up to date.
     */
    private _updateUsedSources(usedSources: Set<string>): void {
        const changedIds: string[] = [];
        for (const id in this.tileManagers) {
            const tileManager = this.tileManagers[id];
            const used = usedSources.has(id);
            tileManager.settleNeed();
            if (used === this.isSourceUsed(id)) continue;

            changedIds.push(id);
            if (used) tileManager.addStrategy(this._layerTileStrategy);
            else tileManager.removeStrategy(this._layerTileStrategy);
        }

        for (const id of changedIds) {
            this.tileManagers[id]?.fire(new MapSourceDataEvent('data', {sourceDataType: 'visibility', sourceId: id}));
        }
    }

    /*
     * Apply any queued image changes.
     */
    _updateTilesForChangedImages(): void {
        const changedImages = Object.keys(this._changedImages);
        if (changedImages.length) {
            for (const name in this.tileManagers) {
                this.tileManagers[name].reloadTilesForDependencies(['icons', 'patterns'], changedImages);
            }
            this._changedImages = {};
        }
    }

    _updateTilesForChangedGlyphs(): void {
        if (this._glyphsDidChange) {
            for (const name in this.tileManagers) {
                this.tileManagers[name].reloadTilesForDependencies(['glyphs'], ['']);
            }
            this._glyphsDidChange = false;
        }
    }

    _updateWorkerLayers(updatedIds: string[], removedIds: string[]): void {
        this.dispatcher.broadcast(MessageType.updateLayers, {
            layers: this._serializeByIds(updatedIds, false),
            removedIds
        });
    }

    /** Tells the layers that the canvas was resized. */
    resize(): void {
        for (const layerId of this._order) {
            this._layers[layerId].resize();
        }
    }

    _resetUpdates(): void {
        this._changed = false;

        this._updatedLayers = {};
        this._removedLayers = {};

        this._updatedSources = {};
        this._updatedPaintProps = {};

        this._changedImages = {};
        this._glyphsDidChange = false;
    }

    /**
     * Update this style's state to match the given style JSON, performing only
     * the necessary mutations.
     *
     * May throw an Error ('Unimplemented: METHOD') if the maplibre-gl-style-spec
     * diff algorithm produces an operation that is not supported.
     *
     * @returns true if any changes were made; false otherwise
     */
    setState(nextState: StyleSpecification, options: StyleSwapOptions & StyleSetterOptions = {}): boolean {
        this._checkLoaded();

        const serializedStyle =  this.serialize();
        nextState = options.transformStyle ? options.transformStyle(serializedStyle, nextState) : nextState;
        const validate = options.validate ?? true;
        if (validate && validateStyleAndEmit(this, nextState)) return false;

        nextState = clone(nextState);
        nextState.layers = derefLayers(nextState.layers);

        const changes = diffStyles(serializedStyle, nextState);
        const operations = this._getOperationsToPerform(changes);

        if (operations.unimplemented.length > 0) {
            throw new Error(`Unimplemented: ${operations.unimplemented.join(', ')}.`);
        }

        if (operations.operations.length === 0) {
            return false;
        }

        this._initialGlobalState = options.globalState ?? {};
        for (const styleChangeOperation of operations.operations) {
            styleChangeOperation();
        }

        this.stylesheet = nextState;

        // reset serialization field, to be populated only when needed
        this._serializedLayers = null;

        this.fire(new MapStyleLoadEvent({style: this}));

        return true;
    }

    /**
     * Translates a style diff into the calls that apply it to this style.
     * @param diff - the operations produced by the style-spec diff algorithm
     * @returns the operations to run, and the names of the commands that are not supported
     */
    _getOperationsToPerform(diff: DiffCommand[]): {operations: Array<() => void>; unimplemented: string[]} {
        const operations: Array<() => void> = [];
        const unimplemented: string[] = [];
        for (const op of diff) {
            switch (op.command) {
                case 'setCenter':
                case 'setZoom':
                case 'setBearing':
                case 'setPitch':
                case 'setRoll':
                    continue;
                case 'addLayer': {
                    const [layer, before] = op.args;
                    operations.push(() => this.addLayer(layer, before));
                    break;
                }
                case 'removeLayer': {
                    const [layerId] = op.args;
                    operations.push(() => this.removeLayer(layerId));
                    break;
                }
                case 'setPaintProperty': {
                    const [layerId, name, value] = op.args;
                    operations.push(() => this.setPaintProperty(layerId, name, value));
                    break;
                }
                case 'setLayoutProperty': {
                    const [layerId, name, value] = op.args;
                    operations.push(() => this.setLayoutProperty(layerId, name, value));
                    break;
                }
                case 'setFilter': {
                    const [layerId, filter] = op.args;
                    operations.push(() => this.setFilter(layerId, filter));
                    break;
                }
                case 'addSource': {
                    const [id, source] = op.args;
                    operations.push(() => this.addSource(id, source));
                    break;
                }
                case 'removeSource': {
                    const [id] = op.args;
                    operations.push(() => this.removeSource(id));
                    break;
                }
                case 'setLayerZoomRange': {
                    const [layerId, minzoom, maxzoom] = op.args;
                    operations.push(() => this.setLayerZoomRange(layerId, minzoom, maxzoom));
                    break;
                }
                case 'setLight': {
                    const [light] = op.args;
                    operations.push(() => this.setLight(light));
                    break;
                }
                case 'setGeoJSONSourceData': {
                    const [id, data] = op.args;
                    operations.push(() => this.setGeoJSONSourceData(id, data));
                    break;
                }
                case 'setGlyphs': {
                    const [glyphsUrl] = op.args;
                    operations.push(() => this.setGlyphs(glyphsUrl));
                    break;
                }
                case 'setFontFaces': {
                    const [fontFaces] = op.args;
                    operations.push(() => this.setFontFaces(fontFaces));
                    break;
                }
                case 'setSprite': {
                    const [sprite] = op.args;
                    operations.push(() => this.setSprite(sprite));
                    break;
                }
                case 'setTerrain': {
                    const [terrain] = op.args;
                    operations.push(() => this.setTerrain(terrain ?? null));
                    break;
                }
                case 'setSky': {
                    const [sky] = op.args;
                    operations.push(() => this.setSky(sky));
                    break;
                }
                case 'setProjection': {
                    const [projection] = op.args;
                    operations.push(() => this.setProjection(projection));
                    break;
                }
                case 'setGlobalState': {
                    const [state] = op.args;
                    operations.push(() => this.setGlobalState(state));
                    break;
                }
                case 'setTransition':
                    operations.push(() => {});
                    break;
                default:
                    unimplemented.push(op.command);
                    break;
            }
        }
        return {operations, unimplemented};
    }

    addImage(id: string, image: StyleImage): void {
        if (this.getImage(id)) {
            this.fire(new ErrorEvent(new Error(`An image named "${id}" already exists.`)));
            return;
        }
        this.imageManager.addImage(id, image);
        this._afterImageUpdated(id);
    }

    /**
     * Replaces an image that the style already has.
     *
     * @param relayout - whether the image changed in a way that moves the symbols and patterns
     * drawn with it, such as its size or its `sdf` flag, so that the tiles using it are laid out
     * again; otherwise it must keep its size and only its pixels change.
     */
    updateImage(id: string, image: StyleImage, relayout: boolean = false): void {
        this.imageManager.updateImage(id, image, !relayout);
        if (!relayout) return;

        this._markImagesChanged([id]);
        this._changed = true;
        this.fire(new MapStyleDataEvent('data'));
    }

    getImage(id: string): StyleImage {
        return this.imageManager.getImage(id);
    }

    setMissingImageResolver(resolver: MissingImageRequestHandler | null): void {
        this.imageManager.setMissingImageResolver(resolver);
    }

    removeImage(id: string): void {
        if (!this.getImage(id)) {
            this.fire(new ErrorEvent(new Error(`An image named "${id}" does not exist.`)));
            return;
        }
        this.imageManager.removeImage(id);
        this._afterImageUpdated(id);
    }

    /**
     * Queues the tiles that depend on these images to be reloaded on the next update, which is
     * needed whenever an image appears, disappears or changes size.
     */
    _markImagesChanged(ids: string[]): void {
        for (const id of ids) {
            this._changedImages[id] = true;
        }
    }

    _afterImageUpdated(id: string): void {
        this._changedImages[id] = true;
        this._imagesListDirty = true;
        this._changed = true;
        this.fire(new MapStyleDataEvent('data'));
    }

    listImages(): string[] {
        this._checkLoaded();

        return this.imageManager.listImages();
    }

    /**
     * Adds a source to this stylesheet. Where the map's terrain names the source, as when it replaces one that was
     * removed, the terrain is set again so that it reads this one.
     */
    addSource(id: string, source: SourceSpecification | CanvasSourceSpecification, options: StyleSetterOptions = {}): void {
        this._addSource(id, source, options);
        const terrain = this._store.getState().terrain.options;
        if (terrain?.source === id && this.tileManagers[id]) this.setTerrain(terrain);
    }

    /** Adds a source without setting the terrain, which a style that loads does once all of its sources are there. */
    private _addSource(id: string, source: SourceSpecification | CanvasSourceSpecification, options: StyleSetterOptions): void {
        this._checkLoaded();

        if (this.tileManagers[id] !== undefined) {
            throw new Error(`Source "${id}" already exists.`);
        }

        if (!source.type) {
            throw new Error(`The type property must be defined, but only the following properties were given: ${Object.keys(source).join(', ')}.`);
        }

        const shouldValidate = SPEC_SOURCE_TYPES.has(source.type);
        if (shouldValidate && this._validate(validateStyle.source, `sources.${id}`, source, null, options)) return;
        if (this.map?._collectResourceTiming) (source as any).collectResourceTiming = true;
        const tileManager = this.tileManagers[id] = new TileManager(id, source, this.dispatcher);
        tileManager.style = this;
        tileManager.setEventedParent(this, () => ({
            isSourceLoaded: tileManager.loaded(),
            source: tileManager.serialize(),
            sourceId: id
        }));

        tileManager.onAdd(this.map);
        this._changed = true;
    }

    /**
     * Remove a source from this stylesheet, given its id.
     * @param id - id of the source to remove
     * @throws if no source is found with the given ID
     */
    removeSource(id: string): this {
        this._checkLoaded();

        if (this.tileManagers[id] === undefined) {
            throw new Error(`There is no source with this ID=${id}`);
        }
        for (const layerId in this._layers) {
            if (this._layers[layerId].source === id) {
                return this.fire(new ErrorEvent(new Error(`Source "${id}" cannot be removed while layer "${layerId}" is using it.`)));
            }
        }

        const tileManager = this.tileManagers[id];
        delete this.tileManagers[id];
        delete this._updatedSources[id];
        tileManager.fire(new MapSourceDataEvent('data', {sourceDataType: 'metadata', sourceId: id}));
        tileManager.setEventedParent(null);
        tileManager.onRemove(this.map);
        this._changed = true;
    }

    /**
     * Set the data of a GeoJSON source, given its id.
     * @param id - id of the source
     * @param data - GeoJSON source
     */
    setGeoJSONSourceData(id: string, data: GeoJSON.GeoJSON | string): void {
        this._checkLoaded();

        if (this.tileManagers[id] === undefined) throw new Error(`There is no source with this ID=${id}`);
        const geojsonSource: GeoJSONSource = (this.tileManagers[id].getSource() as any);
        if (geojsonSource.type !== 'geojson') throw new Error(`geojsonSource.type is ${geojsonSource.type}, which is !== 'geojson`);

        geojsonSource.setData(data);
        this._changed = true;
    }

    /**
     * Get a source by ID.
     * @param id - ID of the desired source
     * @returns source
     */
    getSource(id: string): Source | undefined {
        return this.tileManagers[id]?.getSource();
    }

    /**
     * Add a layer to the map style. The layer will be inserted before the layer with
     * ID `before`, or appended if `before` is omitted.
     *
     * A source given inline is added under the layer's ID and handed to `addSource` as it is, without
     * being copied, because it can hold a DOM element such as the `canvas` of a canvas source. The layer is
     * copied shallowly to point it at that ID, so the object the caller passed in is left as it was.
     * @param layerObject - The style layer to add.
     * @param before - ID of an existing layer to insert before
     * @param options - Style setter options.
     */
    addLayer(layerObject: AddLayerObject, before?: string, options: StyleSetterOptions = {}): this {
        this._checkLoaded();

        const id = layerObject.id;

        if (this.getLayer(id)) {
            this.fire(new ErrorEvent(new Error(`Layer "${id}" already exists on this map.`)));
            return;
        }

        let layer: ReturnType<typeof createStyleLayer>;
        if (layerObject.type === 'custom') {

            if (emitValidationErrors(this, validateCustomStyleLayer(layerObject))) return;

            layer = this._createStyleLayer(layerObject);

        } else {
            if ('source' in layerObject && typeof layerObject.source === 'object') {
                this.addSource(id, layerObject.source);
                layerObject = {...layerObject, source: id} as LayerSpecification;
            }

            // this layer is not in the style.layers array, so we pass an impossible array index
            if (this._validate(validateStyle.layer,
                `layers.${id}`, layerObject, {arrayIndex: -1}, options)) return;

            layer = this._createStyleLayer(layerObject as LayerSpecification | CustomLayerInterface);
            this._validateLayer(layer);

            layer.setEventedParent(this, {layer: {id}});
        }

        const index = before ? this._order.indexOf(before) : this._order.length;
        if (before && index === -1) {
            this.fire(new ErrorEvent(new Error(`Cannot add layer "${id}" before non-existing layer "${before}".`)));
            return;
        }

        this._order.splice(index, 0, id);
        this._layerOrderChanged = true;

        this._setLayer(id, layer);

        if (this._removedLayers[id] && layer.source && layer.type !== 'custom') {
            // If, in the current batch, we have already removed this layer
            // and we are now re-adding it with a different `type`, then we
            // need to clear (rather than just reload) the underlying source's
            // tiles.  Otherwise, tiles marked 'reloading' will have buckets /
            // buffers that are set up for the _previous_ version of this
            // layer, causing, e.g.:
            // https://github.com/mapbox/mapbox-gl-js/issues/3633
            const removed = this._removedLayers[id];
            delete this._removedLayers[id];
            if (removed.type !== layer.type) {
                this._updatedSources[layer.source] = 'clear';
            } else {
                this._updatedSources[layer.source] = 'reload';
                this.tileManagers[layer.source].pause();
            }
        }
        this._updateLayer(layer);

        if (layer.onAdd) {
            layer.onAdd(this.map);
        }
    }

    /**
     * Moves a layer to a different z-position. The layer will be inserted before the layer with
     * ID `before`, or appended if `before` is omitted.
     * @param id - ID of the layer to move
     * @param before - ID of an existing layer to insert before
     */
    moveLayer(id: string, before?: string): void {
        this._checkLoaded();
        this._changed = true;

        const layer = this._layers[id];
        if (!layer) {
            this.fire(new ErrorEvent(new Error(`The layer '${id}' does not exist in the map's style and cannot be moved.`)));
            return;
        }

        if (id === before) {
            return;
        }

        if (before && !this._order.includes(before)) {
            this.fire(new ErrorEvent(new Error(`Cannot move layer "${id}" before non-existing layer "${before}".`)));
            return;
        }

        const index = this._order.indexOf(id);
        this._order.splice(index, 1);

        const newIndex = before ? this._order.indexOf(before) : this._order.length;
        this._order.splice(newIndex, 0, id);

        this._layerOrderChanged = true;
    }

    /**
     * Remove the layer with the given id from the style.
     * A {@link ErrorEvent} event will be fired if no such layer exists.
     *
     * @param id - id of the layer to remove
     */
    removeLayer(id: string): void {
        this._checkLoaded();

        const layer = this._layers[id];
        if (!layer) {
            this.fire(new ErrorEvent(new Error(`Cannot remove non-existing layer "${id}".`)));
            return;
        }

        layer.setEventedParent(null);
        layer.releaseGPUResources?.();

        const index = this._order.indexOf(id);
        this._order.splice(index, 1);

        this._layerOrderChanged = true;
        this._changed = true;
        this._removedLayers[id] = layer;
        this._deleteLayer(id);

        if (this._serializedLayers) {
            delete this._serializedLayers[id];
        }
        delete this._updatedLayers[id];
        delete this._updatedPaintProps[id];

        if (layer.type === 'symbol' && layer.source) {
            this.tileManagers[layer.source]?.resetMaxContentElevation();
        }

        if (layer.onRemove) {
            layer.onRemove(this.map);
        }
    }

    /**
     * Return the style layer object with the given `id`.
     *
     * @param id - id of the desired layer
     * @returns a layer, if one with the given `id` exists
     */
    getLayer(id: string): StyleLayer | undefined {
        return this._layers[id];
    }

    /**
     * Return the ids of all layers currently in the style, including custom layers, in order.
     *
     * @returns ids of layers, in order
     */
    getLayersOrder(): string[] {
        return [...this._order];
    }

    /**
     * Checks if a specific layer is present within the style.
     *
     * @param id - the id of the desired layer
     * @returns a boolean specifying if the given layer is present
     */
    hasLayer(id: string): boolean {
        return id in this._layers;
    }

    setLayerZoomRange(layerId: string, minzoom?: number | null, maxzoom?: number | null): void {
        this._checkLoaded();

        const layer = this.getLayer(layerId);
        if (!layer) {
            this.fire(new ErrorEvent(new Error(`Cannot set the zoom range of non-existing layer "${layerId}".`)));
            return;
        }

        if (layer.minzoom === minzoom && layer.maxzoom === maxzoom) return;

        if (minzoom != null) {
            layer.minzoom = minzoom;
        }
        if (maxzoom != null) {
            layer.maxzoom = maxzoom;
        }
        this._updateLayer(layer);
    }

    setFilter(layerId: string, filter?: FilterSpecification | null,  options: StyleSetterOptions = {}): void {
        this._checkLoaded();

        const layer = this.getLayer(layerId);
        if (!layer) {
            this.fire(new ErrorEvent(new Error(`Cannot filter non-existing layer "${layerId}".`)));
            return;
        }

        if (deepEqual(layer.filter, filter)) {
            return;
        }

        if (filter === null || filter === undefined) {
            layer.setFilter(undefined);
            this._updateLayer(layer);
            return;
        }

        if (this._validate(validateStyle.filter, `layers.${layer.id}.filter`, filter, {layerType: layer.type}, options)) {
            return;
        }

        layer.setFilter(clone(filter));
        this._updateLayer(layer);
    }

    /**
     * Get a layer's filter object
     * @param layer - the layer to inspect
     * @returns the layer's filter, if any
     */
    getFilter(layer: string): FilterSpecification | void {
        return clone(this.getLayer(layer).filter);
    }

    setLayoutProperty<K extends keyof AllLayoutProperties>(layerId: string, name: K, value: AllLayoutProperties[K],  options: StyleSetterOptions = {}): void {
        this._checkLoaded();

        const layer = this.getLayer(layerId);
        if (!layer) {
            this.fire(new ErrorEvent(new Error(`Cannot style non-existing layer "${layerId}".`)));
            return;
        }

        if (deepEqual(layer.getLayoutProperty(name), value)) return;

        if (name !== 'visibility' && value !== null && value !== undefined && this._validateLayerProperty(layer, validateStyle.layoutProperty, `layers.${layer.id}.layout.${name}`, name, value, options)) return;

        layer.setLayoutProperty(name, value);
        this._updateLayer(layer);
    }

    /**
     * Get a layout property's value from a given layer
     * @param layerId - the layer to inspect
     * @param name - the name of the layout property
     * @returns the property value
     */
    getLayoutProperty<K extends keyof AllLayoutProperties>(layerId: string, name: K): AllLayoutProperties[K] | undefined {
        const layer = this.getLayer(layerId);
        if (!layer) {
            this.fire(new ErrorEvent(new Error(`Cannot get style of non-existing layer "${layerId}".`)));
            return;
        }

        return layer.getLayoutProperty(name);
    }

    setPaintProperty<K extends keyof AllPaintProperties>(layerId: string, name: K, value: AllPaintProperties[K], options: StyleSetterOptions = {}): void {
        this._checkLoaded();

        const layer = this.getLayer(layerId);
        if (!layer) {
            this.fire(new ErrorEvent(new Error(`Cannot style non-existing layer "${layerId}".`)));
            return;
        }

        if (deepEqual(layer.getPaintProperty(name), value)) return;

        if (value !== null && value !== undefined && this._validateLayerProperty(layer, validateStyle.paintProperty, `layers.${layer.id}.paint.${name}`, name, value, options)) return;

        this._updatePaintProperty(layer, name, value);
    }

    _updatePaintProperty<K extends keyof AllPaintProperties>(layer: StyleLayer, name: K, value: AllPaintProperties[K]): void {
        const requiresRelayout = layer.setPaintProperty(name, value);
        if (requiresRelayout) {
            this._updateLayer(layer);
        }

        if (isRasterStyleLayer(layer) && name === 'raster-fade-duration') {
            this.tileManagers[layer.source].setRasterFadeDuration(value as number);
        }

        this._changed = true;
        this._updatedPaintProps[layer.id] = true;
        if (layer.type === 'symbol') this.triggerSymbolPlacement();
        // reset serialization field, to be populated only when needed
        this._serializedLayers = null;
    }

    getPaintProperty<K extends keyof AllPaintProperties>(layer: string, name: K): AllPaintProperties[K] {
        return this.getLayer(layer).getPaintProperty(name);
    }

    setFeatureState(target: FeatureIdentifier, state: any): void {
        this._checkLoaded();
        const sourceId = target.source;
        const sourceLayer = target.sourceLayer;
        const tileManager = this.tileManagers[sourceId];

        if (tileManager === undefined) {
            this.fire(new ErrorEvent(new Error(`The source '${sourceId}' does not exist in the map's style.`)));
            return;
        }
        const sourceType = tileManager.getSource().type;
        if (sourceType === 'geojson' && sourceLayer) {
            this.fire(new ErrorEvent(new Error('GeoJSON sources cannot have a sourceLayer parameter.')));
            return;
        }
        if (sourceType === 'vector' && !sourceLayer) {
            this.fire(new ErrorEvent(new Error('The sourceLayer parameter must be provided for vector source types.')));
            return;
        }
        if (target.id === undefined) {
            this.fire(new ErrorEvent(new Error('The feature id parameter must be provided.')));
            return;
        }
        const forbiddenStateKeys = ['__proto__', 'constructor', 'prototype'];
        if (state && Object.keys(state).some((stateKey: string) => forbiddenStateKeys.includes(stateKey))){
            this.fire(new ErrorEvent(new Error(`The feature state should not include one of the following keys: ${forbiddenStateKeys}`)));
            return;
        }

        tileManager.setFeatureState(sourceLayer, target.id, state);
    }

    removeFeatureState(target: FeatureIdentifier, key?: string): void {
        this._checkLoaded();
        const sourceId = target.source;
        const tileManager = this.tileManagers[sourceId];

        if (tileManager === undefined) {
            this.fire(new ErrorEvent(new Error(`The source '${sourceId}' does not exist in the map's style.`)));
            return;
        }

        const sourceType = tileManager.getSource().type;
        const sourceLayer = sourceType === 'vector' ? target.sourceLayer : undefined;

        if (sourceType === 'vector' && !sourceLayer) {
            this.fire(new ErrorEvent(new Error('The sourceLayer parameter must be provided for vector source types.')));
            return;
        }

        if (key && (typeof target.id !== 'string' && typeof target.id !== 'number')) {
            this.fire(new ErrorEvent(new Error('A feature id is required to remove its specific state property.')));
            return;
        }

        tileManager.removeFeatureState(sourceLayer, target.id, key);
    }

    getFeatureState(target: FeatureIdentifier): FeatureState {
        this._checkLoaded();
        const sourceId = target.source;
        const sourceLayer = target.sourceLayer;
        const tileManager = this.tileManagers[sourceId];

        if (tileManager === undefined) {
            this.fire(new ErrorEvent(new Error(`The source '${sourceId}' does not exist in the map's style.`)));
            return;
        }
        const sourceType = tileManager.getSource().type;
        if (sourceType === 'vector' && !sourceLayer) {
            this.fire(new ErrorEvent(new Error('The sourceLayer parameter must be provided for vector source types.')));
            return;
        }
        if (target.id === undefined) {
            this.fire(new ErrorEvent(new Error('The feature id parameter must be provided.')));
        }

        return tileManager.getFeatureState(sourceLayer, target.id);
    }

    getTransition(): {duration: number; delay: number} & TransitionSpecification {
        return {duration: 300, delay: 0, ...this.stylesheet?.transition};
    }

    serialize(): StyleSpecification | undefined {
        // We return undefined before we're loaded, following the pattern of Map.getStyle() before
        // the Style object is initialized.
        // Internally, Style._validate() calls Style.serialize() but callers are responsible for
        // calling Style._checkLoaded() first if their validation requires the style to be loaded.
        if (!this._loaded) return;

        const sources = Object.fromEntries(Object.entries(this.tileManagers).map(([id, tileManager]) => [id, tileManager.serialize()]));
        const layers = this._serializeByIds(this._order, true);
        const terrain = this._store.getState().terrain.options || undefined;
        const myStyleSheet = this.stylesheet;

        return filterObject({
            version: myStyleSheet.version,
            name: myStyleSheet.name,
            metadata: myStyleSheet.metadata,
            light: myStyleSheet.light,
            sky: myStyleSheet.sky,
            center: myStyleSheet.center,
            zoom: myStyleSheet.zoom,
            bearing: myStyleSheet.bearing,
            pitch: myStyleSheet.pitch,
            sprite: myStyleSheet.sprite,
            glyphs: myStyleSheet.glyphs,
            'font-faces': myStyleSheet['font-faces'],
            transition: myStyleSheet.transition,
            projection: myStyleSheet.projection,
            state: myStyleSheet.state,
            sources,
            layers,
            terrain,
        },
        (value) => value !== undefined);
    }

    _updateLayer(layer: StyleLayer): void {
        this._updatedLayers[layer.id] = true;
        if (layer.source && !this._updatedSources[layer.source] &&
            //Skip for raster layers (https://github.com/mapbox/mapbox-gl-js/issues/7865)
            this.tileManagers[layer.source].getSource().type !== 'raster') {
            this._updatedSources[layer.source] = 'reload';
            this.tileManagers[layer.source].pause();
        }

        // upon updating, serialized layer dictionary should be reset.
        // When needed, it will be populated with the correct copy again.
        this._serializedLayers = null;
        this._changed = true;
    }

    _flattenAndSortRenderedFeatures(sourceResults: QueryRenderedFeaturesResults[]): MapGeoJSONFeature[] {
        // Feature order is complicated.
        // The order between features in two 2D layers is always determined by layer order.
        // The order between features in two 3D layers is always determined by depth.
        // The order between a feature in a 2D layer and a 3D layer is tricky:
        //      Most often layer order determines the feature order in this case. If
        //      a line layer is above a extrusion layer the line feature will be rendered
        //      above the extrusion. If the line layer is below the extrusion layer,
        //      it will be rendered below it.
        //
        //      There is a weird case though.
        //      You have layers in this order: extrusion_layer_a, line_layer, extrusion_layer_b
        //      Each layer has a feature that overlaps the other features.
        //      The feature in extrusion_layer_a is closer than the feature in extrusion_layer_b so it is rendered above.
        //      The feature in line_layer is rendered above extrusion_layer_a.
        //      This means that that the line_layer feature is above the extrusion_layer_b feature despite
        //      it being in an earlier layer.

        const isLayer3D = layerId => this._layers[layerId].type === 'fill-extrusion';

        const layerIndex = {};
        const features3D: QueryRenderedFeaturesResultsItem[] = [];
        for (let l = this._order.length - 1; l >= 0; l--) {
            const layerId = this._order[l];
            if (isLayer3D(layerId)) {
                layerIndex[layerId] = l;
                for (const sourceResult of sourceResults) {
                    const layerFeatures = sourceResult[layerId];
                    if (layerFeatures) {
                        for (const featureWrapper of layerFeatures) {
                            features3D.push(featureWrapper);
                        }
                    }
                }
            }
        }

        features3D.sort((a, b) => {
            return (b.intersectionZ as number) - (a.intersectionZ as number);
        });

        const features: MapGeoJSONFeature[] = [];
        for (let l = this._order.length - 1; l >= 0; l--) {
            const layerId = this._order[l];

            if (isLayer3D(layerId)) {
                // add all 3D features that are in or above the current layer
                for (let i = features3D.length - 1; i >= 0; i--) {
                    const topmost3D = features3D[i].feature;
                    if (layerIndex[topmost3D.layer.id] < l) break;
                    features.push(topmost3D);
                    features3D.pop();
                }
            } else {
                for (const sourceResult of sourceResults) {
                    const layerFeatures = sourceResult[layerId];
                    if (layerFeatures) {
                        for (const featureWrapper of layerFeatures) {
                            features.push(featureWrapper.feature);
                        }
                    }
                }
            }
        }

        return features;
    }

    queryRenderedFeatures(queryGeometry: Point[], params: QueryRenderedFeaturesOptions, projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper): MapGeoJSONFeature[] {
        if (params?.filter) {
            this._validate(validateStyle.filter, 'queryRenderedFeatures.filter', params.filter, null, params);
        }

        const includedSources = {};
        if (params?.layers) {
            const isArrayOrSet = Array.isArray(params.layers) || params.layers instanceof Set;
            if (!isArrayOrSet) {
                this.fire(new ErrorEvent(new Error('parameters.layers must be an Array or a Set of strings')));
                return [];
            }
            for (const layerId of params.layers) {
                const layer = this._layers[layerId];
                if (!layer) {
                    // this layer is not in the style.layers array
                    this.fire(new ErrorEvent(new Error(`The layer '${layerId}' does not exist in the map's style and cannot be queried for features.`)));
                    return [];
                }
                includedSources[layer.source] = true;
            }
        }

        const sourceResults: QueryRenderedFeaturesResults[] = [];

        params.availableImages = this.imageManager.listImages();

        // LayerSpecification is serialized StyleLayer, and this casting is safe.
        const serializedLayers = this._serializedAllLayers() as {[_: string]: StyleLayer};

        const layersAsSet = params.layers instanceof Set ? params.layers : Array.isArray(params.layers) ? new Set(params.layers) : null;
        const paramsStrict: QueryRenderedFeaturesOptionsStrict = {
            ...params,
            layers: layersAsSet,
            globalState: this._globalState
        };

        for (const id in this.tileManagers) {
            if (params.layers && !includedSources[id]) continue;
            sourceResults.push(
                queryRenderedFeatures(
                    this.tileManagers[id],
                    this._layers,
                    serializedLayers,
                    queryGeometry,
                    paramsStrict,
                    projectedCamera,
                    worldCoordinateHelper,
                    this.map.terrain)
            );
        }

        if (this.placement) {
            // If a placement has run, query against its CollisionIndex
            // for symbol results, and treat it as an extra source to merge
            sourceResults.push(
                queryRenderedSymbols(
                    this._layers,
                    serializedLayers,
                    this.tileManagers,
                    queryGeometry,
                    paramsStrict,
                    this.placement.collisionIndex,
                    this.placement.retainedQueryData,
                    worldCoordinateHelper)
            );
        }

        return this._flattenAndSortRenderedFeatures(sourceResults);
    }

    querySourceFeatures(
        sourceID: string,
        params?: QuerySourceFeatureOptions
    ): GeoJSONFeature[] {
        if (params?.filter) {
            this._validate(validateStyle.filter, 'querySourceFeatures.filter', params.filter, null, params);
        }
        const tileManager = this.tileManagers[sourceID];
        if (!tileManager) return [];
        const paramsStrict = {...params, globalState: this._globalState, worldCoordinateHelper: this.projection.worldCoordinateHelper};
        return querySourceFeatures(tileManager, paramsStrict);
    }

    getLight(): LightSpecification {
        return this.light.getLight();
    }

    setLight(lightOptions: LightSpecification, options: StyleSetterOptions = {}): void {
        this._checkLoaded();

        const light = this.light.getLight();
        let _update = false;
        for (const key in lightOptions) {
            if (!deepEqual(lightOptions[key], light[key])) {
                _update = true;
                break;
            }
        }
        if (!_update) return;

        const parameters = {
            now: now(),
            transition: {
                duration: 300,
                delay: 0,
                ...this.stylesheet.transition,
            }
        };

        if (!this.light.setLight(lightOptions, options)) return;
        this.stylesheet.light = this.light.getLight();
        this.light.updateTransitions(parameters);
    }

    getProjection(): ProjectionSpecification {
        return this.stylesheet?.projection;
    }

    setProjection(projection?: ProjectionSpecification): void {
        this._checkLoaded();
        const resolvedProjection = projection ?? {type: 'mercator'};
        this.stylesheet.projection = projection;
        if (this.projection) {
            if (this.projection.name === resolvedProjection.type) {
                return;
            }
            this.projection.destroy();
            delete this.projection;
        }
        this._setProjectionInternal(resolvedProjection.type);
    }

    /**
     * Sets the terrain of the map in its store, or removes it with null. The options are taken as valid.
     * @throws when the style has no source with the ID the terrain names, leaving the terrain as it was
     */
    setTerrain(options: TerrainSpecification | null): void {
        if (options && !this.tileManagers[options.source]) {
            throw new Error(`cannot load terrain, because there exists no source with ID: ${options.source}`);
        }
        setTerrainOptions(this._store, options);
    }

    getSky(): SkySpecification {
        return this.stylesheet?.sky;
    }

    setSky(skyOptions?: SkySpecification, options: StyleSetterOptions = {}): void {
        this._checkLoaded();

        const sky = this.getSky();

        let update = false;
        if (!skyOptions && !sky) return;

        if (skyOptions && !sky) {
            update = true;
        } else if (!skyOptions && sky) {
            update = true;
        } else {
            for (const key in skyOptions) {
                if (!deepEqual(skyOptions[key], sky[key])) {
                    update = true;
                    break;
                }
            }
        }
        if (!update) return;

        const parameters = {
            now: now(),
            transition: {
                duration: 300,
                delay: 0,
                ...this.stylesheet.transition,
            }
        };

        if (!this.sky.setSky(skyOptions, options)) return;
        this.stylesheet.sky = skyOptions;
        this.sky.updateTransitions(parameters);
    }

    _setProjectionInternal(name: ProjectionSpecification['type']): void {
        this._applyProjection(createProjectionFromName(name, this._globalState));
    }

    /**
     * Puts a projection in place and moves the map's camera onto it, which fires `projectiontransition`, then reloads
     * the tiles in it.
     */
    private _applyProjection(projectionObjects: ReturnType<typeof createProjectionFromName>): void {
        this.projection = projectionObjects.projection;
        this.map.migrateProjection(projectionObjects.cameraProjection, projectionObjects.projection.worldCoordinateHelper);
        for (const key in this.tileManagers) {
            this.tileManagers[key].reload();
        }
    }

    _validate(validate: Validator, key: string, value: any, props: any, options: StyleSetterOptions = {}): boolean {
        if (options.validate === false) return false;

        return validateAndEmit(this, validate, {
            key,
            style: this.serialize(),
            value,
            ...props
        }, options);
    }

    /**
     * @internal
     * Validates a layout or paint property value of a layer, firing what it finds on the layer.
     * @returns whether validation failed
     */
    _validateLayerProperty(layer: StyleLayer, validate: Validator, key: string, name: string, value: unknown, options: StyleSetterOptions): boolean {
        return validateAndEmit(layer, validate, {
            key,
            layerType: layer.type,
            objectKey: name,
            value
        }, options);
    }

    _remove(mapRemoved: boolean = true): void {
        this._detach();
        if (mapRemoved) {
            this.dispatcher.broadcast(MessageType.removeMap, undefined);
        }
        this.dispatcher.remove(mapRemoved);
    }

    /**
     * Cancels pending requests, releases GPU resources and detaches the style from the map and its listeners.
     * Shared by `_remove` and `destroy`, so that nothing global keeps the style alive after either.
     */
    private _detach(): void {
        if (this._frameRequest) {
            this._frameRequest.abort();
            this._frameRequest = null;
        }
        if (this._loadStyleRequest) {
            this._loadStyleRequest.abort();
            this._loadStyleRequest = null;
        }
        if (this._spriteRequest) {
            this._spriteRequest.abort();
            this._spriteRequest = null;
        }
        rtlMainThreadPluginFactory().off(RTLPluginLoadedEventName, this._rtlPluginLoaded);
        for (const layerId in this._layers) {
            const layer = this._layers[layerId];
            layer.setEventedParent(null);
            layer.releaseGPUResources?.();
        }
        for (const id in this.tileManagers) {
            const tileManager = this.tileManagers[id];
            tileManager.setEventedParent(null);
            tileManager.onRemove(this.map);
        }
        this.patternAtlas.destroy();
        this.lineAtlas.destroy();
        this.projection?.destroy();
        delete this.projection;
        this.imageManager.setEventedParent(null);
        this.setEventedParent(null);
    }

    _clearSource(id: string): void {
        this.tileManagers[id].clearTiles();
    }

    _reloadSource(id: string): void {
        this.tileManagers[id].resume();
        this.tileManagers[id].reload();
    }

    /**
     * Returns the symbol layers that draw from the source `sourceId`, hidden ones included.
     * The grouping by source is built on first use and kept until a layer is added or removed.
     * @internal
     */
    getSymbolLayersOfSource(sourceId: string): SymbolStyleLayer[] {
        if (!this._symbolLayersBySource) {
            const bySource: Record<string, SymbolStyleLayer[]> = {};
            for (const layerId in this._layers) {
                const layer = this._layers[layerId];
                if (layer.type !== 'symbol') continue;
                (bySource[layer.source] ||= []).push(layer as SymbolStyleLayer);
            }
            this._symbolLayersBySource = bySource;
        }
        return this._symbolLayersBySource[sourceId] ?? [];
    }

    _updateSources(projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper): void {
        for (const id in this.tileManagers) {
            this.tileManagers[id].update(projectedCamera, worldCoordinateHelper, this.map.terrain?.elevationProvider);
        }
    }

    _generateCollisionBoxes(): void {
        for (const id in this.tileManagers) {
            this._reloadSource(id);
        }
    }

    /**
     * Re-places symbols on the next frame.
     * Placement is skipped while its inputs look unchanged, so call this when something
     * the map cannot see for itself has moved symbols.
     */
    triggerSymbolPlacement(): void {
        this._symbolPlacementTriggered = true;
    }

    /**
     * Whether re-running symbol placement could produce a different result than the last run.
     * Every camera and viewport parameter placement can observe perturbs the model-view-projection
     * matrix, so comparing the matrix covers them all. Inputs the matrix cannot see arrive as
     * {@link triggerSymbolPlacement} calls.
     *
     * @internal
     */
    _placementInputsChanged(projectedCamera: ProjectedCamera, showCollisionBoxes: boolean, crossSourceCollisions: boolean): boolean {
        const lastPlacement = this.pauseablePlacement;
        return !lastPlacement ||
            this._symbolPlacementTriggered ||
            this._placedProjectionTransition !== this.projection?.transitionState ||
            lastPlacement._showCollisionBoxes !== showCollisionBoxes ||
            lastPlacement.placement.collisionGroups.crossSourceCollisions !== crossSourceCollisions ||
            lastPlacement.placement.projectedCamera.renderWorldCopies !== projectedCamera.renderWorldCopies ||
            !mat4.exactEquals(lastPlacement.placement.projectedCamera.modelViewProjectionMatrix, projectedCamera.modelViewProjectionMatrix);
    }

    _updatePlacement(projectedCamera: ProjectedCamera, worldCoordinateHelper: WorldCoordinateHelper, showCollisionBoxes: boolean, fadeDuration: number, crossSourceCollisions: boolean, forceFullPlacement: boolean = false): boolean {
        let symbolBucketsChanged = false;
        let placementCommitted = false;

        const layerTiles = {};

        for (const layerID of this._order) {
            const styleLayer = this._layers[layerID];
            if (styleLayer.type !== 'symbol') continue;

            if (!layerTiles[styleLayer.source]) {
                const tileManager = this.tileManagers[styleLayer.source];
                layerTiles[styleLayer.source] = tileManager.getRenderableIds(true)
                    .map((id) => tileManager.getTileByID(id))
                    .sort((a, b) => (b.tileID.overscaledZ - a.tileID.overscaledZ) || (a.tileID.isLessThan(b.tileID) ? -1 : 1));
            }

            const layerBucketsChanged = this.crossTileSymbolIndex.addLayer(styleLayer, layerTiles[styleLayer.source], worldCoordinateHelper.wraps ? projectedCamera.center.lng : 0);
            symbolBucketsChanged ||= layerBucketsChanged;
        }
        this.crossTileSymbolIndex.pruneUnusedLayers(this._order);

        // Anything that changes our "in progress" layer and tile indices requires us
        // to start over. When we start over, we do a full placement instead of incremental
        // to prevent starvation.
        // We need to restart placement to keep layer indices in sync.
        // Also force full placement when fadeDuration === 0 to ensure that newly loaded
        // tiles will fully display symbols in their first frame
        forceFullPlacement ||= this._layerOrderChanged || fadeDuration === 0;

        const placementInputsChanged = symbolBucketsChanged || this._placementInputsChanged(projectedCamera, showCollisionBoxes, crossSourceCollisions);

        const placementSettled = this.pauseablePlacement?.isDone() && !this.placement.stillRecent(now(), projectedCamera.zoom);

        if (forceFullPlacement || !this.pauseablePlacement || (placementSettled && (placementInputsChanged || this.placement.stale))) {
            this._symbolPlacementTriggered = false;
            this._placedProjectionTransition = this.projection?.transitionState;
            this.pauseablePlacement = new PauseablePlacement(projectedCamera, this.map.terrain, this._order, forceFullPlacement, showCollisionBoxes, fadeDuration, crossSourceCollisions, this.placement);
            this._layerOrderChanged = false;
        }

        if (this.pauseablePlacement.isDone()) {
            // the last placement finished running, but the next one hasn’t
            // started yet because of the `stillRecent` check immediately
            // above, so mark it stale to ensure that we request another
            // render frame
            // if nothing changed, skip this so the map can go idle
            if (placementInputsChanged) this.placement.setStale();
        } else {
            this.pauseablePlacement.continuePlacement(this._order, this._layers, layerTiles);

            if (this.pauseablePlacement.isDone()) {
                this.placement = this.pauseablePlacement.commit(now());
                placementCommitted = true;
            }

            if (symbolBucketsChanged) {
                // since the placement gets split over multiple frames it is possible
                // these buckets were processed before they were changed and so the
                // placement is already stale while it is in progress
                this.pauseablePlacement.placement.setStale();
            }
        }

        if (placementCommitted || symbolBucketsChanged) {
            for (const layerID of this._order) {
                const styleLayer = this._layers[layerID];
                if (styleLayer.type !== 'symbol') continue;
                this.placement.updateLayerOpacities(styleLayer, layerTiles[styleLayer.source]);
            }
        }

        // false when we have just finished a placement that didn't change the visibility of any symbols
        return !this.pauseablePlacement.isDone() || this.placement.hasTransitions(now());
    }

    _releaseSymbolFadeTiles(): void {
        for (const id in this.tileManagers) {
            this.tileManagers[id].releaseSymbolFadeTiles();
        }
    }

    // Callbacks from web workers

    async getImages(mapId: string | number, params: GetImagesParameters): Promise<GetImagesResponse> {
        const images = await this.imageManager.getImages(params.icons);

        // Apply queued image changes before setting the tile's dependencies so that the tile
        // is not reloaded unnecessarily. Without this forced update the reload could happen in cases
        // like this one:
        // - icons contains "my-image"
        // - imageManager.getImages(...) resolves "my-image" with a missing-image resolver
        // - addImage adds "my-image" to this._changedImages
        // - the next frame triggers a reload of this tile even though it already has the latest version
        this._updateTilesForChangedImages();

        const tileManager = this.tileManagers[params.source];
        if (tileManager) {
            tileManager.setDependencies(params.tileID.key, params.type, params.icons);
        }
        return images;
    }

    async getGlyphs(mapId: string | number, params: GetGlyphsParameters): Promise<GlyphMap> {
        const glyphs = await this.glyphManager.getGlyphs(params.stacks);
        const tileManager = this.tileManagers[params.source];
        if (tileManager) {
            // we are not setting stacks as dependencies since for now
            // we just need to know which tiles have glyph dependencies
            tileManager.setDependencies(params.tileID.key, params.type, ['']);
        }
        return glyphs;
    }

    getGlyphsUrl(): string | null {
        return this.stylesheet.glyphs || null;
    }

    setGlyphs(glyphsUrl: string | null | undefined, options: StyleSetterOptions = {}): void {
        this._checkLoaded();

        if (glyphsUrl && this._validate(validateStyle.glyphs, 'glyphs', glyphsUrl, null, options)) {
            return;
        }

        this._changed = true;
        this._glyphsDidChange = true;
        this.stylesheet.glyphs = glyphsUrl;
        this.glyphManager.entries = {};
        this.glyphManager.setURL(glyphsUrl);
    }

    getFontFaces(): FontFacesSpecification | null {
        return this.stylesheet['font-faces'] || null;
    }

    setFontFaces(fontFaces: FontFacesSpecification | null | undefined): void {
        this._checkLoaded();

        this._changed = true;
        this._glyphsDidChange = true;
        this.stylesheet['font-faces'] = fontFaces;
        this.glyphManager.setFontFaces(fontFaces);
    }

    async getDashes(mapId: string | number, params: GetDashesParameters): Promise<GetDashesResponse> {
        const result: GetDashesResponse = {};
        for (const [key, dash] of Object.entries(params.dashes)) {
            result[key] = this.lineAtlas.getDash(dash.dasharray, dash.round);
        }
        return result;
    }

    /**
     * Add a sprite.
     *
     * @param id - The id of the desired sprite
     * @param url - The url to load the desired sprite from
     * @param options - The style setter options
     * @param completion - The completion handler
     */
    addSprite(id: string, url: string, options: StyleSetterOptions = {}, completion?: (err: Error) => void): void {
        this._checkLoaded();

        const spriteToAdd = [{id, url}];
        const updatedSprite = [
            ...coerceSpriteToArray(this.stylesheet.sprite),
            ...spriteToAdd
        ];

        if (this._validate(validateStyle.sprite, 'sprite', updatedSprite, null, options)) return;

        this.stylesheet.sprite = updatedSprite;
        this._loadSprite(spriteToAdd, true, completion);
    }

    /**
     * Remove a sprite by its id. When the last sprite is removed, the whole `this.stylesheet.sprite` object becomes
     * `undefined`. This falsy `undefined` value later prevents attempts to load the sprite when it's absent.
     *
     * @param id - the id of the sprite to remove
     */
    removeSprite(id: string): void {
        this._checkLoaded();

        const internalSpriteRepresentation = coerceSpriteToArray(this.stylesheet.sprite);

        if (!internalSpriteRepresentation.find(sprite => sprite.id === id)) {
            this.fire(new ErrorEvent(new Error(`Sprite "${id}" doesn't exists on this map.`)));
            return;
        }

        const changedImages = this.imageManager.removeSpriteImages(id);
        this._markImagesChanged(changedImages);

        internalSpriteRepresentation.splice(internalSpriteRepresentation.findIndex(sprite => sprite.id === id), 1);
        this.stylesheet.sprite = internalSpriteRepresentation.length > 0 ? internalSpriteRepresentation : undefined;

        this._imagesListDirty = true;
        this._changed = true;
        this.fire(new MapStyleDataEvent('data'));
    }

    /**
     * Get the current sprite value.
     *
     * @returns empty array when no sprite is set; id-url pairs otherwise
     */
    getSprite(): Array<{id: string; url: string}> {
        return coerceSpriteToArray(this.stylesheet.sprite);
    }

    /**
     * Set a new value for the style's sprite.
     *
     * @param sprite - new sprite value
     * @param options - style setter options
     * @param completion - the completion handler
     */
    setSprite(sprite: SpriteSpecification, options: StyleSetterOptions = {}, completion?: (err: Error) => void): void {
        this._checkLoaded();

        if (sprite && this._validate(validateStyle.sprite, 'sprite', sprite, null, options)) {
            return;
        }

        this.stylesheet.sprite = sprite;

        if (sprite) {
            this._loadSprite(sprite, true, completion);
        } else {
            this._unloadSprite();
            if (completion) {
                completion(null);
            }
        }
    }

    /**
     * Destroys all internal resources of the style (sources, images, layers, etc.)
     */
    destroy(): void {
        this._detach();
        this.tileManagers = Object.create(null);

        // Destroy imageManager and clear images
        if (this.imageManager) {
            this.imageManager.destroy();
        }

        // Destroy glyphManager
        if (this.glyphManager) {
            this.glyphManager.destroy();
        }

        // Remove layers
        for (const layerId in this._layers) {
            const layer = this._layers[layerId];
            if (layer.onRemove) layer.onRemove(this.map);
        }

        // reset internal state
        this._setInitialValues();

        // Remove event listeners
        this.dispatcher.unregisterMessageHandler(MessageType.getGlyphs);
        this.dispatcher.unregisterMessageHandler(MessageType.getImages);
        this.dispatcher.unregisterMessageHandler(MessageType.getDashes);
        this.dispatcher.remove(true);
        this._listeners = {};
        this._oneTimeListeners = {};
    }
}
