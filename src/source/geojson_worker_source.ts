import {getJSON} from '../util/ajax.ts';
import {applySourceDiff, toUpdateable} from './geojson_source_diff.ts';
import {RequestPerformance} from '../util/request_performance.ts';
import {fromVectorTileJs, GeoJSONWrapper} from '@maplibre/vt-pbf';
import {EXTENT} from '../data/extent.ts';
import {GeoJSONVT, type GeoJSONVTOptions} from '@maplibre/geojson-vt';
import {createExpression, type FilterSpecification} from '@maplibre/maplibre-gl-style-spec';
import {isAbortError} from '../util/abort_error.ts';
import {WorkerTile} from './worker_tile.ts';
import {WorkerTileState} from './worker_tile_state.ts';
import {JSON_PREFIX} from '../util/util.ts';
import {createWorkerCRSHelper} from './projection_handler_worker.ts';
import {reprojectGeoJSONFromWorld, reprojectGeoJSONSourceDiffToWorld, reprojectGeoJSONToWorld} from '../util/geojson_reproject.ts';

import type {GeoJSONFeatureId, GeoJSONSourceDiff} from './geojson_source_diff.ts';
import type {WorkerSource, WorkerTileParameters, TileParameters, WorkerTileResult} from './worker_source.ts';
import type {LoadVectorTileResult} from './vector_tile_worker_source.ts';
import type {RequestParameters} from '../util/ajax.ts';
import type {ClusterIDAndSource, GeoJSONWorkerSourceLoadDataResult, RemoveSourceParams} from '../util/actor_messages.ts';
import type {IActor} from '../util/actor.ts';
import type {StyleLayerIndex} from '../style/style_layer_index.ts';
import type {CRS, CRSWorldCoordinateHelper} from '../geo/projection/crs.ts';

/**
 * The geojson worker options that can be passed to the worker
 */
export type GeoJSONWorkerOptions = {
    source?: string;
    geojsonVtOptions?: GeoJSONVTOptions;
    clusterProperties?: Record<string, [unknown, unknown]>;
    filter?: FilterSpecification;
    collectResourceTiming?: boolean;
};

/**
 * Parameters needed to load GeoJSON to the worker - must specify either a `request`, `data` or `dataDiff`.
 */
export type LoadGeoJSONParameters = GeoJSONWorkerOptions & {
    type: 'geojson';
    /** The geojson source ID. */
    source: string;
    /**
     * Request parameters including a URL to fetch GeoJSON data.
     */
    request?: RequestParameters;
    /**
     * GeoJSON data to set as the source's data.
     */
    data?: GeoJSON.GeoJSON;
    /** Serialized URL data used to restore a lost worker. */
    recoveryData?: Uint8Array;
    /**
     * GeoJSONSourceDiff to apply to the existing GeoJSON source data.
     */
    dataDiff?: GeoJSONSourceDiff;
    /**
     * Update the supercluster using the latest worker cluster options, after applying {@link dataDiff} if there is one.
     */
    updateCluster?: boolean;
    /** Retain URL-loaded data in the worker for on-demand access. */
    keepGeoJSONUrlDataInWorker?: boolean;
    /**
     * The map's registered projection, if it has one: the data is moved into that projection's world square before it
     * is tiled, the way tiles of the projection's own grid sit in it.
     */
    crs?: Pick<CRS, 'name' | 'definition' | 'tileMatrixSet'>;
};

/**
 * The {@link WorkerSource} implementation that supports {@link GeoJSONSource}.
 * This class is designed to be easily reused to support custom source types
 * for data formats that can be parsed/converted into an in-memory GeoJSON
 * representation. To do so, create it with
 * `new GeoJSONWorkerSource(actor, layerIndex, customLoadGeoJSONFunction)`.
 * For a full example, see [mapbox-gl-topojson](https://github.com/developmentseed/mapbox-gl-topojson).
 */
export class GeoJSONWorkerSource implements WorkerSource {
    actor: IActor;
    layerIndex: StyleLayerIndex;
    availableImages: string[];
    tileState: WorkerTileState;

    _pendingRequest: AbortController;
    private _retainedData: GeoJSON.GeoJSON | undefined;
    private _retainedUpdateable: Map<GeoJSONFeatureId, GeoJSON.Feature> | undefined;
    _geoJSONIndex: GeoJSONVT;
    _createGeoJSONIndex: typeof createGeoJSONIndex;
    /**
     * The world coordinate helper of the registered projection the index holds its data in, see
     * {@link LoadGeoJSONParameters.crs}: `undefined` without one, or without a projection handler to build it with.
     */
    _crsHelper: CRSWorldCoordinateHelper | undefined;

    constructor(actor: IActor, layerIndex: StyleLayerIndex, availableImages: string[], createGeoJSONIndexFunc: typeof createGeoJSONIndex = createGeoJSONIndex) {
        this.actor = actor;
        this.layerIndex = layerIndex;
        this.availableImages = availableImages;
        this.tileState = new WorkerTileState();
        this._createGeoJSONIndex = createGeoJSONIndexFunc;
    }

    /**
     * Retrieves and sends loaded vector tiles to the main thread.
     */
    loadVectorTile(params: WorkerTileParameters): LoadVectorTileResult | null {
        if (!this._geoJSONIndex) throw new Error('Unable to parse the data into a cluster or geojson');

        const {z, x, y} = params.tileID.canonical;
        const geoJSONTile = this._geoJSONIndex.getTile(z, x, y);
        if (!geoJSONTile) return null;

        const geojsonWrapper = new GeoJSONWrapper(geoJSONTile.features, {version: 2, extent: EXTENT});
        return {
            vectorTile: geojsonWrapper,
            rawData: fromVectorTileJs(geojsonWrapper, JSON_PREFIX).buffer as ArrayBuffer
        };

    }

    /**
     * Implements {@link WorkerSource.loadTile}.
     */
    async loadTile(params: WorkerTileParameters): Promise<WorkerTileResult | null> {
        const {uid} = params;

        const workerTile = new WorkerTile(params);
        workerTile.abort = new AbortController();
        try {
            const loadResult = this.loadVectorTile(params);
            if (!loadResult) return null;

            const {vectorTile, rawData} = loadResult;

            workerTile.vectorTile = vectorTile;
            this.tileState.markLoaded(uid, workerTile);
            const parsingState = {rawData};
            this.tileState.setParsing(uid, parsingState);

            return await this._parseWorkerTile(workerTile, params);
        } catch (err) {
            this.tileState.markLoaded(uid, workerTile);
            throw err;
        }
    }

    async _parseWorkerTile(workerTile: WorkerTile, params: WorkerTileParameters): Promise<WorkerTileResult> {
        const parseState = this.tileState.getParsing(workerTile.uid);

        let result = await workerTile.parse(workerTile.vectorTile, this.layerIndex, this.availableImages, this.actor, params.subdivisionGranularity);

        // We need to pass rawTileData back to the main thread so that it can be stored in the Tile and FeatureIndex.
        // After the main thread has successfully received and stored rawTileData,
        // we no longer need to store it in the worker or transfer additional copies of it.
        if (parseState) {
            const {rawData} = parseState;
            // Return a copy of rawData to the main thread to avoid clearing the worker's buffer
            result = {rawTileData: rawData.slice(0), encoding: 'mvt', ...result};
            this.tileState.removeParsing(workerTile.uid);
        }

        return result;
    }

    /**
     * Implements {@link WorkerSource.abortTile}.
     */
    async abortTile(params: TileParameters): Promise<void> {
        this.tileState.abort(params.uid);
    }

    /**
     * Implements {@link WorkerSource.removeTile}.
     */
    async removeTile(params: TileParameters): Promise<void> {
        this.tileState.removeLoaded(params.uid);
    }

    /**
     * Fetches (if appropriate), parses and indexes geojson data into tiles. This
     * preparatory method must be called before {@link GeoJSONWorkerSource.loadTile}
     * can correctly serve up tiles. The first call to this method must contain a valid
     * {@link params.data}, {@link params.request} or {@link params.dataDiff}. Subsequent
     * calls may omit these parameters to reprocess the existing data (such as to update
     * clustering options).
     *
     * Defers to {@link GeoJSONWorkerSource.loadAndProcessGeoJSON} for the pre-processing.
     *
     * When a `loadData` request comes in while a previous one is being processed,
     * the previous one is aborted.
     *
     * @param params - the parameters
     * @returns a promise that resolves when the data is loaded and parsed into a GeoJSON object
     */
    async loadData(params: LoadGeoJSONParameters): Promise<GeoJSONWorkerSourceLoadDataResult> {
        this._pendingRequest?.abort();

        const timing = this._startRequestTiming(params);
        this._pendingRequest = new AbortController();
        try {
            await this.loadAndProcessGeoJSON(params, this._pendingRequest);
            delete this._pendingRequest;
            this.tileState.clearLoaded();

            const result: GeoJSONWorkerSourceLoadDataResult = {};
            if (params.request && !params.keepGeoJSONUrlDataInWorker) result.data = params.data;
            if (params.request && params.keepGeoJSONUrlDataInWorker) result.recoveryData = new TextEncoder().encode(JSON.stringify(params.data));

            this._finishRequestTiming(timing, params, result);
            return result;
        } catch (err) {
            delete this._pendingRequest;
            if (!isAbortError(err)) throw err;
            return {abandoned: true};
        }
    }

    _startRequestTiming(params: LoadGeoJSONParameters): RequestPerformance | undefined {
        if (!params.request?.collectResourceTiming) return;
        return new RequestPerformance(params.request.url);
    }

    _finishRequestTiming(timing: RequestPerformance, params: LoadGeoJSONParameters, result: GeoJSONWorkerSourceLoadDataResult): void {
        const timingData = timing?.finish();
        if (!timingData) return;

        // it's necessary to eval the result of getEntriesByName() here via parse/stringify
        // late evaluation in the main thread causes TypeError: illegal invocation
        result.resourceTiming = {[params.source]: JSON.parse(JSON.stringify(timingData))};
    }

    /**
     * Implements {@link WorkerSource.reloadTile}.
     *
     * If the tile is loaded, reload by re-parsing the already available tile data.
     * Otherwise, such as after a setData() call, we load the tile fresh.
     *
     * @param params - the parameters
     * @returns A promise that resolves when the tile is reloaded
     */
    async reloadTile(params: WorkerTileParameters): Promise<WorkerTileResult> {
        const uid = params.uid;
        const workerTile = this.tileState.getLoaded(uid);
        if (!workerTile) {
            return await this.loadTile(params);
        }

        // If there was no vector tile data on the initial load, don't try to reparse the tile.
        if (!workerTile.vectorTile) {
            return;
        }

        workerTile.showCollisionBoxes = params.showCollisionBoxes;
        workerTile.tileID = workerTile.tileID.unwrapTo(params.tileID.wrap);
        return await this._parseWorkerTile(workerTile, params);
    }

    /**
     * Fetch, parse and process GeoJSON according to the given parameters.
     * Defers to {@link GeoJSONWorkerSource._loadGeoJSONFromString} for the fetching and parsing.
     *
     * @param params - the parameters
     * @param abortController - the abort controller that allows aborting this operation
     * @returns a promise that is resolved with the processes GeoJSON
     */
    async loadAndProcessGeoJSON(params: LoadGeoJSONParameters, abortController: AbortController): Promise<GeoJSON.GeoJSON> {
        if (params.recoveryData) {
            params.data = JSON.parse(new TextDecoder().decode(params.recoveryData));
        }
        if (params.request) {
            this._retainedData = undefined;
            this._retainedUpdateable = undefined;
            params.data = (await getJSON<GeoJSON.GeoJSON>(params.request, abortController)).data;
        }

        this._crsHelper = params.crs ? createWorkerCRSHelper(params.crs) : undefined;

        if (params.data) {
            params.data = this._filterGeoJSON(params.data, params.filter, params.source);
            this._retainedData = (params.request && params.keepGeoJSONUrlDataInWorker) || params.recoveryData ? params.data : undefined;
            this._retainedUpdateable = undefined;
            const indexData = this._crsHelper ? reprojectGeoJSONToWorld(params.data, this._crsHelper) : params.data;
            this._geoJSONIndex = this._createGeoJSONIndex(indexData, params, this._crsHelper !== undefined);
            return;
        }

        if (params.dataDiff) {
            let retainedUpdateable: Map<GeoJSONFeatureId, GeoJSON.Feature> | undefined;
            if (this._retainedData || this._retainedUpdateable) {
                retainedUpdateable = this._retainedUpdateable ?? toUpdateable(this._retainedData, params.geojsonVtOptions.promoteId);
                if (!retainedUpdateable) throw new Error(`GeoJSONSource "${params.source}": GeoJSON data is not compatible with updateData`);
            }
            this._geoJSONIndex ??= this._createGeoJSONIndex({type: 'FeatureCollection', features: []}, params, this._crsHelper !== undefined);
            const indexDiff = this._crsHelper ? reprojectGeoJSONSourceDiffToWorld(params.dataDiff, this._crsHelper) : params.dataDiff;
            this._geoJSONIndex.updateData(indexDiff, this._getFilterPredicate(params.filter, params.source));
            if (retainedUpdateable) {
                applySourceDiff(retainedUpdateable, params.dataDiff, params.geojsonVtOptions.promoteId);
                this._retainedData = undefined;
                this._retainedUpdateable = retainedUpdateable;
            }
        }

        if (params.updateCluster) {
            this._geoJSONIndex.updateClusterOptions(params.geojsonVtOptions.cluster, getSuperclusterOptions(params));
        }

        if (this._geoJSONIndex == null) {
            throw new Error(`Input data given to '${params.source}' is not a valid GeoJSON object.`);
        }
    }

    /**
     * Applies a filter to a GeoJSON object.
     */
    _filterGeoJSON(data: GeoJSON.GeoJSON, filter: FilterSpecification, source: string): GeoJSON.GeoJSON {
        if (data.type !== 'FeatureCollection') return data;

        const predicate = this._getFilterPredicate(filter, source);
        if (!predicate) return data;

        return {type: 'FeatureCollection', features: data.features.filter(feature => predicate(feature))};
    }

    /**
     * Gets a predicate function that can be used to filter GeoJSON features.
     */
    _getFilterPredicate(filter: FilterSpecification, source: string): (feature: GeoJSON.Feature) => boolean {
        if (typeof filter !== 'boolean' && !filter?.length) return undefined;

        const compiled = createExpression(filter, `sources.${source}.filter`, {type: 'boolean', 'property-type': 'data-driven', overridable: false, transition: false} as any);
        if (compiled.result === 'error') {
            throw new Error(compiled.value.map(err => `${err.key}: ${err.message}`).join(', '));
        }

        return (feature: GeoJSON.Feature) => compiled.value.evaluate({zoom: 0}, feature as any);
    }

    /** Returns the retained URL data, including any updates, or throws if it is unavailable. */
    getData(): GeoJSON.GeoJSON {
        if (this._retainedUpdateable) return {type: 'FeatureCollection', features: Array.from(this._retainedUpdateable.values())};
        if (!this._retainedData) throw new Error('GeoJSON data is not available');
        return this._retainedData;
    }

    async removeSource(_params: RemoveSourceParams): Promise<void> {
        this._pendingRequest?.abort();
    }

    getClusterExpansionZoom(params: ClusterIDAndSource): number {
        return this._geoJSONIndex.getClusterExpansionZoom(params.clusterId);
    }

    getClusterChildren(params: ClusterIDAndSource): GeoJSON.Feature[] {
        return this._toLngLat(this._geoJSONIndex.getClusterChildren(params.clusterId));
    }

    getClusterLeaves(params: {
        clusterId: number;
        limit: number;
        offset: number;
    }): GeoJSON.Feature[] {
        return this._toLngLat(this._geoJSONIndex.getClusterLeaves(params.clusterId, params.limit, params.offset));
    }

    /**
     * Moves features the index returns back from the registered projection's world square to lng/lat.
     */
    _toLngLat(features: GeoJSON.Feature[]): GeoJSON.Feature[] {
        return this._crsHelper ? features.map(feature => reprojectGeoJSONFromWorld(feature, this._crsHelper)) : features;
    }
}

/**
 * Builds the geojson-vt index of a GeoJSON source's data.
 * @param worldCoordinates - whether the data is in the registered projection's world coordinates instead of lng/lat
 */
export function createGeoJSONIndex(data: GeoJSON.GeoJSON, params: LoadGeoJSONParameters, worldCoordinates: boolean): GeoJSONVT {
    const options: GeoJSONVTOptions = {
        ...params.geojsonVtOptions,
        updateable: true,
        clusterOptions: getSuperclusterOptions(params),
        coordinates: worldCoordinates ? 'unitSquare' : 'lngLat',
        wrap: !worldCoordinates,
    };

    return new GeoJSONVT(data, options);
}

function getSuperclusterOptions({geojsonVtOptions, clusterProperties, source}: LoadGeoJSONParameters) {
    if (!clusterProperties || !geojsonVtOptions.clusterOptions) return geojsonVtOptions.clusterOptions;

    const mapExpressions = {};
    const reduceExpressions = {};
    const globals = {accumulated: null, zoom: 0};
    const feature = {properties: null};
    const propertyNames = Object.keys(clusterProperties);

    for (const key of propertyNames) {
        const [operator, mapExpression] = clusterProperties[key];

        const mapExpressionParsed = createExpression(mapExpression, `sources.${source}.clusterProperties.${key}[1]`);
        const reduceExpressionParsed = createExpression(
            typeof operator === 'string' ? [operator, ['accumulated'], ['get', key]] : operator, `sources.${source}.clusterProperties.${key}[0]`);

        mapExpressions[key] = mapExpressionParsed.value;
        reduceExpressions[key] = reduceExpressionParsed.value;
    }

    geojsonVtOptions.clusterOptions.map = (pointProperties) => {
        feature.properties = pointProperties;
        const properties = {};
        for (const key of propertyNames) {
            properties[key] = mapExpressions[key].evaluate(globals, feature);
        }
        return properties;
    };
    geojsonVtOptions.clusterOptions.reduce = (accumulated, clusterProperties) => {
        feature.properties = clusterProperties;
        for (const key of propertyNames) {
            globals.accumulated = accumulated[key];
            accumulated[key] = reduceExpressions[key].evaluate(globals, feature);
        }
    };
    return geojsonVtOptions.clusterOptions;
}
