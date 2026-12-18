import {ErrorEvent, Evented} from '../util/evented.ts';
import {MapSourceDataEvent, type SourceEventType} from '../ui/events.ts';
import {clamp, ensureError, warnOnce, type ExactlyOne} from '../util/util.ts';
import {EXTENT} from '../data/extent.ts';
import {browser} from '../util/browser.ts';
import {applySourceDiff, mergeSourceDiffs, toUpdateable} from './geojson_source_diff.ts';
import {getGeoJSONBounds} from '../util/geojson_bounds.ts';
import {isAbortError} from '../util/abort_error.ts';
import {MessageType} from '../util/actor_messages.ts';
import {tileIdToLngLatBounds} from '../tile/tile_id_to_lng_lat_bounds.ts';
import {UpdateQueue} from '../util/update_queue.ts';
import {LngLatBounds} from '../geo/lng_lat_bounds.ts';
import {getRegisteredProjection} from '../geo/projection/projection_crud.ts';
import {identityCrs} from '../geo/projection/crs.ts';

import type {Source} from './source.ts';
import type {Map} from '../ui/map.ts';
import type {Dispatcher} from '../util/dispatcher.ts';
import type {Tile} from '../tile/tile.ts';
import type {Actor} from '../util/actor.ts';
import type {GeoJSONWorkerSourceLoadDataResult} from '../util/actor_messages.ts';
import type {GeoJSONSourceSpecification, PromoteIdSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {GeoJSONFeatureId, GeoJSONSourceDiff} from './geojson_source_diff.ts';
import type {GeoJSONWorkerOptions, LoadGeoJSONParameters} from './geojson_worker_source.ts';
import type {WorkerTileParameters} from './worker_source.ts';

/** Data needed to rebuild a URL source without fetching it again. @internal */
export type GeoJSONRecovery = {url: string; data: Uint8Array; updates: GeoJSONSourceDiff[]};

/**
 * Options object for GeoJSONSource.
 */
export type GeoJSONSourceOptions = GeoJSONSourceSpecification & {
    workerOptions?: GeoJSONWorkerOptions;
    collectResourceTiming?: boolean;
    keepGeoJSONUrlDataInWorker?: boolean;
    /** @internal */
    recovery?: GeoJSONRecovery;
    data: GeoJSON.GeoJSON | string;
};

export type GeoJSONSourceInternalOptions = {
    data?: GeoJSON.GeoJSON | string | undefined;
    cluster?: boolean;
    clusterMaxZoom?: number;
    clusterRadius?: number;
    clusterMinPoints?: number;
    generateId?: boolean;
};

/**
 * @internal
 */
export type GeoJSONSourceShouldReloadTileOptions = {
    /**
     * Refresh all tiles that WILL contain these bounds.
     */
    affectedBounds: LngLatBounds[];
};

/**
 * The cluster options to set
 */
export type SetClusterOptions = {
    /**
     * Whether or not to cluster
     */
    cluster?: boolean;
    /**
     * The cluster's max zoom.
     * Non-integer values are rounded to the closest integer due to supercluster integer value requirements.
     */
    clusterMaxZoom?: number;
    /**
     * The cluster's radius
     */
    clusterRadius?: number;
};

/**
 * The cluster options currently configured on a source, as returned by `getClusterOptions`
 */
export type GetClusterOptions = {
    /**
     * Whether or not the source is clustered
     */
    cluster: boolean;
    /**
     * The cluster's max zoom
     */
    clusterMaxZoom: number;
    /**
     * The cluster's radius, in pixels
     */
    clusterRadius: number;
};

/**
 * A change to the data a source's worker already has: a diff to it and a refresh of its clusters, applied in
 * that order.
 */
type GeoJSONWorkerChange = {
    diff?: GeoJSONSourceDiff;
    /** Whether the change was already accepted before a recovery. */
    replay?: true;
    /**
     * Whether the worker has to regroup its clusters with the current options. New data needs no such
     * refresh, since it is sent with the options current at that time.
     */
    updateCluster?: true;
};

/**
 * One update of a source's data in the worker: either new data, or a change to the data it has.
 */
type GeoJSONWorkerUpdate = {data: GeoJSON.GeoJSON | string; recovery?: GeoJSONRecovery} | GeoJSONWorkerChange;

/** Copies an update with the same structured-clone semantics used for worker messages. */
async function cloneRecoveryDiff(diff: GeoJSONSourceDiff): Promise<GeoJSONSourceDiff> {
    const channel = new MessageChannel();
    try {
        return await new Promise<GeoJSONSourceDiff>((resolve, reject) => {
            channel.port1.onmessage = event => resolve(event.data);
            channel.port1.onmessageerror = () => reject(new Error('Could not copy GeoJSON update'));
            channel.port2.postMessage(diff);
        });
    } finally {
        channel.port1.close();
        channel.port2.close();
    }
}

/**
 * A source containing GeoJSON.
 * (See the [Style Specification](https://maplibre.org/maplibre-style-spec/#sources-geojson) for detailed documentation of options.)
 *
 * GeoJSON is tiled internally for rendering. Features exposed from rendered tiles and related events come from vector-tile data, so GeoJSON foreign members that cannot be represented by the vector-tile format are not preserved there. Keep that data separately, or map it to supported feature properties, if you need it after tiling.
 *
 * @group Sources
 *
 * @example
 * ```ts
 * map.addSource('some id', {
 *     type: 'geojson',
 *     data: 'https://d2ad6b4ur7yvpq.cloudfront.net/naturalearth-3.3.0/ne_10m_ports.geojson'
 * });
 * ```
 *
 * @example
 * ```ts
 * map.addSource('some id', {
 *    type: 'geojson',
 *    data: {
 *        "type": "FeatureCollection",
 *        "features": [{
 *            "type": "Feature",
 *            "properties": {},
 *            "geometry": {
 *                "type": "Point",
 *                "coordinates": [
 *                    -76.53063297271729,
 *                    39.18174077994108
 *                ]
 *            }
 *        }]
 *    }
 * });
 * ```
 *
 * @example
 * ```ts
 * map.getSource('some id').setData({
 *   "type": "FeatureCollection",
 *   "features": [{
 *       "type": "Feature",
 *       "properties": { "name": "Null Island" },
 *       "geometry": {
 *           "type": "Point",
 *           "coordinates": [ 0, 0 ]
 *       }
 *   }]
 * });
 * ```
 * @see [Draw GeoJSON points](https://maplibre.org/maplibre-gl-js/docs/examples/draw-geojson-points/)
 * @see [Add a GeoJSON line](https://maplibre.org/maplibre-gl-js/docs/examples/add-a-geojson-line/)
 * @see [Create a heatmap from points](https://maplibre.org/maplibre-gl-js/docs/examples/create-a-heatmap-layer/)
 * @see [Create and style clusters](https://maplibre.org/maplibre-gl-js/docs/examples/create-and-style-clusters/)
 */
export class GeoJSONSource extends Evented<SourceEventType> implements Source {
    type: 'geojson';
    id: string;
    minzoom: number;
    maxzoom: number;
    tileSize: number;
    attribution: string;
    promoteId: PromoteIdSpecification;

    isTileClipped: boolean;
    reparseOverscaled: boolean;
    _data: ExactlyOne<{
        url: string;
        geojson: GeoJSON.GeoJSON;
        updateable: globalThis.Map<GeoJSONFeatureId, GeoJSON.Feature>;
    }>;
    _options: GeoJSONSourceInternalOptions;
    workerOptions: GeoJSONWorkerOptions;
    map: Map;
    actorPromise: Promise<Actor>;
    _workerUpdates: UpdateQueue<GeoJSONWorkerUpdate, GeoJSONWorkerSourceLoadDataResult>;
    _collectResourceTiming: boolean;
    _keepGeoJSONUrlDataInWorker: boolean;
    _removed: boolean;
    /** Serialized initial URL data and accepted diffs, retained until the source data is replaced. */
    private _recovery: GeoJSONRecovery | undefined;

    /** @internal */
    constructor(id: string, options: GeoJSONSourceOptions, dispatcher: Dispatcher, eventedParent: Evented) {
        super();

        this.id = id;

        // `type` is a property rather than a constant to make it easy for 3rd
        // parties to use GeoJSONSource to build their own source types.
        this.type = 'geojson';

        this.minzoom = 0;
        this.maxzoom = 18;
        this.tileSize = 512;
        this.isTileClipped = true;
        this.reparseOverscaled = true;
        this._removed = false;
        this._workerUpdates = new UpdateQueue({
            send: (update) => this._sendWorkerUpdate(update),
            onResult: (update, result, replaced) => this._onWorkerUpdateResult(update, result, replaced),
            onError: (_update, error) => this._onWorkerUpdateError(error)
        });
        if (options.data !== undefined) this._workerUpdates.enqueue({data: options.data, recovery: options.recovery});
        if (options.recovery) {
            this._recovery = {url: options.recovery.url, data: options.recovery.data, updates: [...options.recovery.updates]};
            for (const diff of options.recovery.updates) this._workerUpdates.enqueue({diff, replay: true});
        }

        this.actorPromise = dispatcher.getActor();
        this.setEventedParent(eventedParent);

        this._data = typeof options.data === 'string' ? {url: options.data} : {geojson: options.data};
        this._options = {...options};
        delete (this._options as GeoJSONSourceOptions).recovery;
        delete (this._options as GeoJSONSourceOptions).keepGeoJSONUrlDataInWorker;
        this._keepGeoJSONUrlDataInWorker = options.keepGeoJSONUrlDataInWorker;

        this._collectResourceTiming = options.collectResourceTiming;

        if (options.maxzoom !== undefined) this.maxzoom = options.maxzoom;
        if (options.type) this.type = options.type;
        if (options.attribution) this.attribution = options.attribution;
        this.promoteId = options.promoteId;

        if (options.clusterMaxZoom !== undefined && this.maxzoom <= options.clusterMaxZoom) {
            warnOnce(`The maxzoom value "${this.maxzoom}" is expected to be greater than the clusterMaxZoom value "${options.clusterMaxZoom}".`);
        }

        // sent to the worker, along with `url: ...` or `data: literal geojson`,
        // so that it can load/parse/index the geojson data
        // extending with `options.workerOptions` helps to make it easy for
        // third-party sources to hack/reuse GeoJSONSource.
        this.workerOptions = {
            source: this.id,
            geojsonVtOptions: {
                buffer: this._pixelsToTileUnits(options.buffer !== undefined ? options.buffer : 128),
                tolerance: this._pixelsToTileUnits(options.tolerance !== undefined ? options.tolerance : 0.375),
                extent: EXTENT,
                maxZoom: this.maxzoom,
                lineMetrics: options.lineMetrics || false,
                generateId: options.generateId || false,
                promoteId: this._promoteIdKey,
                cluster: options.cluster || false,
                clusterOptions: {
                    maxZoom: this._getClusterMaxZoom(options.clusterMaxZoom),
                    minPoints: Math.max(2, options.clusterMinPoints || 2),
                    extent: EXTENT,
                    radius: this._pixelsToTileUnits(options.clusterRadius || 50),
                    log: false,
                    generateId: options.generateId || false
                },
            },
            clusterProperties: options.clusterProperties as GeoJSONWorkerOptions['clusterProperties'],
            filter: options.filter,
            ...options.workerOptions,
        };
    }

    /** The `promoteId` property name, when it is a plain string. */
    private get _promoteIdKey(): string | undefined {
        return typeof this.promoteId === 'string' ? this.promoteId : undefined;
    }

    private _pixelsToTileUnits(pixelValue: number): number {
        return pixelValue * (EXTENT / this.tileSize);
    }

    private _tileUnitsToPixels(tileUnitValue: number): number {
        return tileUnitValue / (EXTENT / this.tileSize);
    }

    private _getClusterMaxZoom(clusterMaxZoom: number): number {
        const effectiveClusterMaxZoom = clusterMaxZoom ? Math.round(clusterMaxZoom) : this.maxzoom - 1;
        if (!(Number.isInteger(clusterMaxZoom) || clusterMaxZoom === undefined)) {
            warnOnce(`Integer expected for option 'clusterMaxZoom': provided value "${clusterMaxZoom}" rounded to "${effectiveClusterMaxZoom}"`);
        }
        return effectiveClusterMaxZoom;
    }

    async load(): Promise<void> {
        if (this._workerUpdates.isIdle()) {
            warnOnce(`No pending worker updates for GeoJSONSource ${this.id}.`);
            return;
        }
        await this._workerUpdates.flush();
    }

    onAdd(map: Map): void {
        this.map = map;
        this.load();
    }

    /**
     * Sets the GeoJSON data and re-renders the map.
     *
     * @param data - A GeoJSON data object or a URL to one. The latter is preferable in the case of large GeoJSON files.
     */
    setData(data: GeoJSON.GeoJSON | string): Promise<void> {
        this._data = typeof data === 'string' ? {url: data} : {geojson: data};
        this._recovery = undefined;
        this._workerUpdates.replace({data});
        return this._workerUpdates.flush();
    }

    /**
     * Updates the source's GeoJSON, and re-renders the map.
     *
     * For sources with lots of features, this method can be used to make updates more quickly.
     *
     * This approach requires unique IDs for every feature in the source. The IDs can either be specified on the feature,
     * or by using the promoteId option to specify which property should be used as the ID.
     *
     * It is an error to call updateData on a source that did not have unique IDs for each of its features already.
     *
     * Updates are applied on a best-effort basis, updating an ID that does not exist will not result in an error.
     *
     * @param diff - The changes that need to be applied.
     */
    updateData(diff: GeoJSONSourceDiff): Promise<void> {
        const waiting = this._getWaitingWorkerChange();
        if (waiting) {
            waiting.diff = mergeSourceDiffs(waiting.diff, diff, this._promoteIdKey);
        } else {
            this._workerUpdates.enqueue({diff});
        }
        return this._workerUpdates.flush();
    }

    /**
     * Allows to get the source's actual GeoJSON data.
     *
     * Data set as a URL is returned once it has loaded.
     *
     * @returns a promise which resolves to the source's actual GeoJSON data
     */
    async getData(): Promise<GeoJSON.GeoJSON> {
        if (this._data.url && this._keepGeoJSONUrlDataInWorker) {
            await this._workerUpdates.flush();
            if (this._data.url) return (await this.actorPromise).sendAsync({type: MessageType.getGeoJSONData, data: {type: this.type, source: this.id}});
        }
        while (this._data.url) {
            await this.once('data');
        }
        if (this._data.geojson) {
            return this._data.geojson;
        }
        return {
            type: 'FeatureCollection',
            features: Array.from(this._data.updateable.values())
        };
    }

    /**
     * Allows getting the source's boundaries.
     * If there's a problem with the source's data, it will return an empty {@link LngLatBounds}.
     * @returns a promise which resolves to the source's boundaries
     */
    async getBounds(): Promise<LngLatBounds> {
        return getGeoJSONBounds(await this.getData());
    }

    /**
     * To disable/enable clustering on the source options
     * @param options - The options to set
     * @example
     * ```ts
     * map.getSource('some id').setClusterOptions({cluster: false});
     * map.getSource('some id').setClusterOptions({cluster: false, clusterRadius: 50, clusterMaxZoom: 14});
     * ```
     */
    setClusterOptions(options: SetClusterOptions): Promise<void> {
        this.workerOptions.geojsonVtOptions.cluster = options.cluster;
        if (options.clusterRadius !== undefined) {
            this.workerOptions.geojsonVtOptions.clusterOptions.radius = this._pixelsToTileUnits(options.clusterRadius);
        }
        if (options.clusterMaxZoom !== undefined) {
            this.workerOptions.geojsonVtOptions.clusterOptions.maxZoom = this._getClusterMaxZoom(options.clusterMaxZoom);
        }
        if (!this._workerUpdates.some((update) => 'data' in update)) {
            const waiting = this._getWaitingWorkerChange();
            if (waiting) {
                waiting.updateCluster = true;
            } else {
                this._workerUpdates.enqueue({updateCluster: true});
            }
        }
        return this._workerUpdates.flush();
    }

    /**
     * The change queued last for the worker, which a later change merges into, if it is still waiting to be sent.
     * Returns `undefined` when nothing is waiting or the update queued last is new data, which a change has to
     * wait behind instead.
     */
    private _getWaitingWorkerChange(): GeoJSONWorkerChange | undefined {
        const top = this._workerUpdates.top();
        return top && !('data' in top) && !top.replay ? top : undefined;
    }

    /**
     * Gets the cluster options currently configured on the source.
     * The returned values mirror the options accepted by `setClusterOptions`.
     *
     * @returns the source's current cluster options
     * @example
     * ```ts
     * const {cluster, clusterMaxZoom, clusterRadius} = map.getSource('some id').getClusterOptions();
     * ```
     */
    getClusterOptions(): GetClusterOptions {
        const {cluster, clusterOptions} = this.workerOptions.geojsonVtOptions;
        return {
            cluster,
            clusterMaxZoom: clusterOptions.maxZoom,
            clusterRadius: this._tileUnitsToPixels(clusterOptions.radius)
        };
    }

    /**
     * For clustered sources, fetches the zoom at which the given cluster expands.
     *
     * @param clusterId - The value of the cluster's `cluster_id` property.
     * @returns a promise that is resolved with the zoom number
     */
    async getClusterExpansionZoom(clusterId: number): Promise<number> {
        return (await this.actorPromise).sendAsync({type: MessageType.getClusterExpansionZoom, data: {type: this.type, clusterId, source: this.id}});
    }

    /**
     * For clustered sources, fetches the children of the given cluster on the next zoom level (as an array of GeoJSON features).
     *
     * @param clusterId - The value of the cluster's `cluster_id` property.
     * @returns a promise that is resolved when the features are retrieved
     */
    async getClusterChildren(clusterId: number): Promise<GeoJSON.Feature[]> {
        return (await this.actorPromise).sendAsync({type: MessageType.getClusterChildren, data: {type: this.type, clusterId, source: this.id}});
    }

    /**
     * For clustered sources, fetches the original points that belong to the cluster (as an array of GeoJSON features).
     *
     * @param clusterId - The value of the cluster's `cluster_id` property.
     * @param limit - The maximum number of features to return.
     * @param offset - The number of features to skip (e.g. for pagination).
     * @returns a promise that is resolved when the features are retrieved
     * @example
     * Retrieve cluster leaves on click
     * ```ts
     * map.on('click', 'clusters', (e) => {
     *   let features = map.queryRenderedFeatures(e.point, {
     *     layers: ['clusters']
     *   });
     *
     *   let clusterId = features[0].properties.cluster_id;
     *   let pointCount = features[0].properties.point_count;
     *   let clusterSource = map.getSource('clusters');
     *
     *   const features = await clusterSource.getClusterLeaves(clusterId, pointCount);
     *   // Print cluster leaves in the console
     *   console.log('Cluster leaves:', features);
     * });
     * ```
     */
    async getClusterLeaves(clusterId: number, limit: number, offset: number): Promise<GeoJSON.Feature[]> {
        return (await this.actorPromise).sendAsync({type: MessageType.getClusterLeaves, data: {
            type: this.type,
            source: this.id,
            clusterId,
            limit,
            offset
        }});
    }

    /**
     * Create the parameters object that will be sent to the worker and used to load GeoJSON.
     */
    private async _getLoadGeoJSONParameters(update: GeoJSONWorkerUpdate): Promise<LoadGeoJSONParameters> {
        const params: LoadGeoJSONParameters = {type: this.type, source: this.id, ...this.workerOptions};
        const crs = this._getCRSParameters();
        if (crs) params.crs = crs;

        if (!('data' in update)) {
            if (update.diff) params.dataDiff = update.diff;
            if (update.updateCluster) params.updateCluster = true;
            return params;
        }

        if (typeof update.data === 'string') {
            if (update.recovery) {
                params.recoveryData = update.recovery.data.slice();
                return params;
            }
            params.request = await this.map._requestManager.transformRequest(browser.resolveURL(update.data), 'Source');
            params.request.collectResourceTiming = this._collectResourceTiming;
            params.keepGeoJSONUrlDataInWorker = this._keepGeoJSONUrlDataInWorker;
            return params;
        }

        params.data = update.data;
        return params;
    }

    /**
     * The map's registered projection as the workers take it, see {@link LoadGeoJSONParameters.crs}. The workers can
     * build a projection's converter from its `definition`, or the built-in identity one without, so any other
     * projection is left out with a warning.
     */
    private _getCRSParameters(): LoadGeoJSONParameters['crs'] | undefined {
        const crs = getRegisteredProjection(this.map?.style?.projection?.name);
        if (!crs) return undefined;
        if (!crs.definition && crs !== identityCrs) {
            warnOnce(`GeoJSON source "${this.id}" is drawn in the wrong place: the projection "${crs.name}" has no \`definition\` to project its data with.`);
            return undefined;
        }
        return {name: crs.name, definition: crs.definition, tileMatrixSet: crs.tileMatrixSet};
    }

    /**
     * Responsible for invoking WorkerSource's geojson.loadData target, which
     * handles loading the geojson data and preparing to serve it up as tiles,
     * using geojson-vt or supercluster as appropriate. A diff recorded for recovery is cloned before it is sent,
     * so later caller mutations cannot change what is replayed.
     */
    private async _sendWorkerUpdate(update: GeoJSONWorkerUpdate): Promise<GeoJSONWorkerSourceLoadDataResult> {
        if (!('data' in update) && update.diff && this._recovery && !update.replay) update.diff = typeof structuredClone === 'function' ? structuredClone(update.diff) : await cloneRecoveryDiff(update.diff);
        this.fire(new MapSourceDataEvent('dataloading'));
        const params = await this._getLoadGeoJSONParameters(update);
        return (await this.actorPromise).sendAsync({type: MessageType.loadData, data: params});
    }

    /**
     * Applies the result of a worker update to this source and fires the events that reload its tiles.
     *
     * The worker sends back the data it loaded from a URL, which becomes this source's copy of the data.
     *
     * An update that a `setData` call replaced while it was being sent leaves this source's copy of the data alone,
     * since the data its result describes is no longer the source's, and still fires its events.
     *
     * A diff reloads only the tiles it touches, but a cluster refresh can regroup points on any tile,
     * so an update that carries one reloads every tile, whatever diff comes with it. So does any diff on a map in a
     * registered projection, where the lng/lat box of a tile, see {@link tileIdToLngLatBounds}, can miss part of it.
     */
    private _onWorkerUpdateResult(update: GeoJSONWorkerUpdate, result: GeoJSONWorkerSourceLoadDataResult, replaced: boolean) {
        if (this._removed || result.abandoned) {
            this.fire(new MapSourceDataEvent('dataabort'));
            return;
        }

        if (!replaced && result.recoveryData && 'data' in update && typeof update.data === 'string') {
            this._recovery = {url: update.data, data: result.recoveryData, updates: []};
        }
        if (!replaced && !('data' in update) && !update.replay && update.diff && this._recovery) {
            this._recovery.updates.push(update.diff);
        }

        if (result.data && !replaced) {
            this._data = {geojson: result.data};
        }

        const diff = 'data' in update || replaced ? undefined : update.diff;
        const affectedGeometries = this._applyDiffToSource(diff);
        const refreshesClusters = !('data' in update) && update.updateCluster;
        const reloadsEveryTile = refreshesClusters || this.map?.style?.projection?.worldCoordinateHelper.wraps === false;
        const shouldReloadTileOptions = reloadsEveryTile ? undefined : this._getShouldReloadTileOptions(affectedGeometries);

        const eventData: {resourceTiming?: PerformanceResourceTiming[]} = {};
        this._applyResourceTiming(eventData, result);

        // Fire the metadata event to let the TileManager know it's ok to start requesting tiles.
        this.fire(new MapSourceDataEvent('data', {...eventData, sourceDataType: 'metadata'}));
        this.fire(new MapSourceDataEvent('data', {...eventData, sourceDataType: 'content', shouldReloadTileOptions}));
    }

    private _onWorkerUpdateError(error: unknown) {
        if (this._removed) {
            this.fire(new MapSourceDataEvent('dataabort'));
            return;
        }
        this.fire(new ErrorEvent(ensureError(error)));
    }

    /**
     * Apply resource timing data to the event object.
     */
    private _applyResourceTiming(eventData: {resourceTiming?: PerformanceResourceTiming[]}, result: GeoJSONWorkerSourceLoadDataResult) {
        if (!this._collectResourceTiming) return;

        const timingData = result.resourceTiming?.[this.id];
        if (!timingData) return;

        const resourceTiming = timingData.slice(0);
        if (!resourceTiming?.length) return;

        eventData.resourceTiming = resourceTiming;
    }

    /**
     * Apply a diff to this source's data and return the affected feature geometries.
     * @param diff - The {@link GeoJSONSourceDiff} to apply.
     * @returns The affected geometries, or undefined if the diff is not applicable or all geometries are affected,
     * as they are whenever the source is clustered: a changed point can regroup clusters on any tile.
     */
    private _applyDiffToSource(diff: GeoJSONSourceDiff): GeoJSON.Geometry[] | undefined {
        if (!diff) {
            return undefined;
        }

        const promoteId = this._promoteIdKey;

        // Lazily convert `this._data` to updateable if it's not already
        if (!this._data.url && !this._data.updateable) {
            const updateable = toUpdateable(this._data.geojson, promoteId);
            if (!updateable) throw new Error(`GeoJSONSource "${this.id}": GeoJSON data is not compatible with updateData`);
            this._data = {updateable};
        }

        if (!this._data.updateable) {
            return undefined;
        }
        const affectedGeometries = applySourceDiff(this._data.updateable, diff, promoteId);

        if (diff.removeAll || this.workerOptions.geojsonVtOptions.cluster) {
            return undefined;
        }

        return affectedGeometries;
    }

    /**
     * Get options for use in determining whether to reload a tile based on the modified features.
     * A geometry without coordinates is on no tile, so it adds no bounds.
     * @param affectedGeometries - The feature geometries affected by the update.
     * @returns A {@link GeoJSONSourceShouldReloadTileOptions} object which contains an array of affected bounds caused by the update.
     */
    private _getShouldReloadTileOptions(affectedGeometries: GeoJSON.Geometry[]): GeoJSONSourceShouldReloadTileOptions | undefined {
        if (!affectedGeometries) return undefined;

        const affectedBounds = affectedGeometries
            .filter(Boolean)
            .map(g => getGeoJSONBounds(g))
            .filter(bounds => !bounds.isEmpty());

        return {affectedBounds};
    }

    /**
     * Determine whether a tile should be reloaded based on a set of options associated with a {@link MapSourceDataChangedEvent}.
     * A tile is reloaded if it contains, or will contain, an updated feature.
     * The worker tiles a coordinate past the edge of the world on that edge,
     * so the affected bounds are clamped to the latitudes of the world before they are compared with the tile.
     * @internal
     */
    shouldReloadTile(tile: Tile, {affectedBounds}: GeoJSONSourceShouldReloadTileOptions): boolean {
        if (tile.state === 'loading') {
            return true;
        }
        if (tile.state === 'unloaded') {
            return false;
        }

        const {buffer, extent} = this.workerOptions.geojsonVtOptions;
        const worldCoordinateHelper = this.map.style.projection.worldCoordinateHelper;
        const tileBounds = tileIdToLngLatBounds(
            tile.tileID.canonical,
            buffer / extent,
            worldCoordinateHelper
        );
        const north = worldCoordinateHelper.lngLatFromWorld(0, 0).lat;
        const south = worldCoordinateHelper.lngLatFromWorld(0, 1).lat;
        for (const bounds of affectedBounds) {
            const clampedBounds = new LngLatBounds(
                [bounds.getWest(), clamp(bounds.getSouth(), south, north)],
                [bounds.getEast(), clamp(bounds.getNorth(), south, north)]
            );
            if (tileBounds.intersects(clampedBounds)) {
                return true;
            }
        }

        return false;
    }

    loaded(): boolean {
        return this._workerUpdates.isIdle();
    }

    async loadTile(tile: Tile): Promise<void> {
        const message = !tile.actor ?  MessageType.loadTile :  MessageType.reloadTile;
        tile.actor = await this.actorPromise;
        const params: WorkerTileParameters = {
            type: this.type,
            uid: tile.uid,
            tileID: tile.tileID,
            zoom: tile.tileID.overscaledZ,
            maxZoom: this.maxzoom,
            tileSize: this.tileSize,
            source: this.id,
            pixelRatio: this.map.getPixelRatio(),
            showCollisionBoxes: this.map.showCollisionBoxes,
            promoteId: this.promoteId,
            subdivisionGranularity: this.map.style.projection.subdivisionGranularity
        };

        tile.abortController = new AbortController();
        try {
            const data = await (await this.actorPromise).sendAsync({type: message, data: params}, tile.abortController);
            delete tile.abortController;
            tile.unloadVectorData();

            if (!tile.aborted) {
                tile.loadVectorData(data, this.map.style, message ===  MessageType.reloadTile);
            }
        } catch (err) {
            delete tile.abortController;
            if (tile.aborted || isAbortError(err)) {
                return;
            }
            throw err;
        }
    }

    async abortTile(tile: Tile): Promise<void> {
        if (tile.abortController) {
            tile.abortController.abort();
            delete tile.abortController;
        }
        tile.aborted = true;
    }

    async unloadTile(tile: Tile): Promise<void> {
        tile.unloadVectorData();
        await (await this.actorPromise).sendAsync({type: MessageType.removeTile, data: {uid: tile.uid, type: this.type, source: this.id}});
    }

    /**
     * Drops the worker updates waiting to be sent, which would otherwise rebuild the worker's state for a source
     * that is gone. The update being sent ends in a `dataabort` event.
     */
    onRemove(): void {
        this._removed = true;
        this._workerUpdates.clear();
        this.actorPromise.then(actor => actor.sendAsync({type: MessageType.removeSource, data: {type: this.type, source: this.id}}));
    }

    /** Returns the retained data and accepted updates for rebuilding this source. @internal */
    _getRecovery(): GeoJSONRecovery | undefined {
        return this._recovery;
    }

    serialize(): GeoJSONSourceSpecification {
        return {...this._options, type: this.type,
            data: this._data.updateable ?
                {
                    type: 'FeatureCollection',
                    features: Array.from(this._data.updateable.values())
                } :
                this._data.url || this._data.geojson};
    }

    hasTransition() {
        return false;
    }
}
