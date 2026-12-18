import {PbfReader} from 'pbf';
import {VectorTile} from '@mapbox/vector-tile';
import {fromVectorTileJs, type VectorTileLike} from '@maplibre/vt-pbf';
import {type ExpiryData, getArrayBuffer, type RequestParameters} from '../util/ajax.ts';
import {WorkerTile} from './worker_tile.ts';
import {WorkerTileState} from './worker_tile_state.ts';
import {BoundedLRUCache} from '../tile/tile_cache.ts';
import {ensureError} from '../util/util.ts';
import {RequestPerformance} from '../util/request_performance.ts';
import {VectorTileOverzoomed, sliceVectorTileLayer} from './vector_tile_overzoomed.ts';
import {MLTVectorTile} from './vector_tile_mlt.ts';
import {featuresNeedingOutlines, gatherRoofOutlines, outlinesInSlice, roofLayoutLayer} from './roof_outlines.ts';
import {DEFAULT_TILE_BUFFER} from '../data/extent_bounds.ts';
import {MessageType} from '../util/actor_messages.ts';
import {AbortError, throwIfAborted} from '../util/abort_error.ts';

import type {
    WorkerSource,
    WorkerTileParameters,
    TileParameters,
    WorkerTileResult
} from '../source/worker_source.ts';
import type {IActor} from '../util/actor.ts';
import type {StyleLayerIndex} from '../style/style_layer_index.ts';

const GATHERED_TILE_CACHE_SIZE = 32;

type PendingTile = {
    controller: AbortController;
    consumers: number;
    promise: Promise<VectorTileLike | null>;
};

function tileCacheKey(params: WorkerTileParameters, request: RequestParameters): string {
    return JSON.stringify([params.source, params.encoding, request.url, request.method, request.body, request.headers, request.credentials]);
}

export type LoadVectorTileResult = {
    vectorTile: VectorTileLike;
    rawData: ArrayBuffer;
};

/**
 * The {@link WorkerSource} implementation that supports {@link VectorTileSource}. This class is
 * used by vector tile sources to perform tile processing operations in a separate worker thread.
 */
export class VectorTileWorkerSource implements WorkerSource {
    actor: IActor;
    layerIndex: StyleLayerIndex;
    availableImages: string[];
    tileState: WorkerTileState;
    overzoomedTileResultCache: BoundedLRUCache<string, LoadVectorTileResult>;
    private readonly gatheredTileCache = new BoundedLRUCache<string, VectorTileLike>(GATHERED_TILE_CACHE_SIZE);
    private readonly pendingTiles = new Map<string, PendingTile>();

    constructor(actor: IActor, layerIndex: StyleLayerIndex, availableImages: string[]) {
        this.actor = actor;
        this.layerIndex = layerIndex;
        this.availableImages = availableImages;
        this.tileState = new WorkerTileState();
        this.overzoomedTileResultCache = new BoundedLRUCache<string, LoadVectorTileResult>(1000);
    }

    /**
     * Loads a vector tile
     */
    loadVectorTile(params: WorkerTileParameters, rawData: ArrayBuffer): LoadVectorTileResult {
        try {
            const vectorTile = params.encoding !== 'mlt'
                ? new VectorTile(new PbfReader(rawData))
                : new MLTVectorTile(rawData);

            return {vectorTile, rawData};
        } catch (ex) {
            const bytes = new Uint8Array(rawData);
            const isGzipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
            let errorMessage = `Unable to parse the tile at ${params.request.url}, `;
            if (isGzipped) {
                errorMessage += 'please make sure the data is not gzipped and that you have configured the relevant header in the server';
            } else {
                errorMessage += `got error: ${ensureError(ex).message}`;
            }
            throw new Error(errorMessage);
        }
    }

    /**
     * Implements {@link WorkerSource.loadTile}.
     * An unchanged ETag skips parsing only when this worker holds a decoded copy of that version,
     * which is what a later `reloadTile` reparses; otherwise the response is parsed and stored like a new tile.
     */
    async loadTile(params: WorkerTileParameters): Promise<WorkerTileResult | null> {
        const {uid, overzoomParameters} = params;

        if (overzoomParameters) {
            params.request = overzoomParameters.overzoomRequest;
        }

        const timing = this._startRequestTiming(params);
        const workerTile = new WorkerTile(params);

        this.tileState.startLoading(uid, workerTile);
        const abortController = new AbortController();
        workerTile.abort = abortController;
        try {
            // Download the tile data from the network.
            const tileResponse = await getArrayBuffer(params.request, abortController);

            const loadedTile = this.tileState.getLoaded(uid);
            // Tile data hasn't changed (etag support) - return an unmodified result
            if (params.etag && params.etag === tileResponse.etag && loadedTile?.etag === tileResponse.etag) {
                this.tileState.finishLoading(uid);
                return this._getEtagUnmodifiedResult(tileResponse, timing);
            }

            const tileResult = this.loadVectorTile(params, tileResponse.data);
            if (!tileResult) {
                this.tileState.finishLoading(uid);
                return null;
            }

            let {vectorTile, rawData} = tileResult;
            const fetchedTile = vectorTile;
            if (overzoomParameters) {
                this.gatheredTileCache.set(tileCacheKey(params, params.request), fetchedTile);
                ({vectorTile, rawData} = this._getOverzoomTile(params, vectorTile, tileResponse.etag));
            }
            await this._gatherRoofOutlines(workerTile, params, vectorTile, fetchedTile);
            throwIfAborted(abortController.signal);
            this.tileState.finishLoading(uid);

            const cacheControl = this._getExpiryData(tileResponse);
            const resourceTiming = this._finishRequestTiming(timing);

            workerTile.vectorTile = vectorTile;
            workerTile.etag = tileResponse.etag;
            this.tileState.markLoaded(uid, workerTile);
            const parsingState = {rawData, cacheControl, resourceTiming};
            this.tileState.setParsing(uid, parsingState);

            return await this._parseWorkerTile(workerTile, params);
        } catch (err) {
            if (abortController.signal.aborted) throw err;
            this.tileState.finishLoading(uid);
            this.tileState.markLoaded(uid, workerTile);
            throw err;
        }
    }

    _getEtagUnmodifiedResult(response: ExpiryData, timing: RequestPerformance): WorkerTileResult {
        const cacheControl = this._getExpiryData(response);
        const resourceTiming = this._finishRequestTiming(timing);
        return {etagUnmodified: true as const, ...cacheControl, ...resourceTiming};
    }

    async _parseWorkerTile(workerTile: WorkerTile, params: WorkerTileParameters): Promise<WorkerTileResult> {
        const parseState = this.tileState.getParsing(workerTile.uid);

        let result = await workerTile.parse(workerTile.vectorTile, this.layerIndex, this.availableImages, this.actor, params.subdivisionGranularity);

        // We need to pass rawTileData back to the main thread so that it can be stored in the Tile and FeatureIndex.
        // After the main thread has successfully received and stored rawTileData,
        // we no longer need to store it in the worker or transfer additional copies of it.
        if (parseState) {
            const {rawData, cacheControl, resourceTiming} = parseState;
            // Overzoomed tiles are always re-encoded to MVT protobuf by _getOverzoomTile
            const encoding = workerTile.overzoomParameters ? 'mvt' : params.encoding;
            // Return a copy of rawData to the main thread to avoid clearing the worker's buffer
            result = {rawTileData: rawData.slice(0), encoding, ...result, ...cacheControl, ...resourceTiming};
            this.tileState.removeParsing(workerTile.uid);
        } else if (workerTile.etag) {
            // Reload: return the stored etag since the main thread overwrites the tile's etag with every
            // result (#3309). cacheControl/expires are deliberately not re-sent: the main thread anchors
            // max-age to the time it receives them, and the tile's expiration already survives a reload.
            result = {...result, etag: workerTile.etag};
        }

        return result;
    }

    _getExpiryData({expires, cacheControl, etag}: ExpiryData): ExpiryData {
        const data: ExpiryData = {};
        if (expires) data.expires = expires;
        if (cacheControl) data.cacheControl = cacheControl;
        if (etag) data.etag = etag;
        return data;
    }

    _startRequestTiming(params: WorkerTileParameters): RequestPerformance | undefined {
        if (!params.request?.collectResourceTiming) return;
        return new RequestPerformance(params.request.url);
    }

    _finishRequestTiming(timing: RequestPerformance): {resourceTiming?: PerformanceResourceTiming[]} {
        const timingData = timing?.finish();
        if (!timingData) return {};

        // it's necessary to eval the result of getEntriesByName() here via parse/stringify
        // late evaluation in the main thread causes TypeError: illegal invocation
        return {resourceTiming: JSON.parse(JSON.stringify(timingData))};
    }

    private _roofedSourceLayers(source: string): string[] {
        const families = this.layerIndex.familiesBySource[source] ?? {};
        return Object.keys(families).filter(id => families[id].some(roofLayoutLayer));
    }

    /**
     * If we are seeking a tile deeper than the source's max available canonical tile, get the overzoomed tile
     * @param params - the worker tile parameters
     * @param maxZoomVectorTile - the original vector tile at the source's max available canonical zoom
     * @param etag - the parent tile's ETag; slices are cached only when it is set
     * @returns the overzoomed tile and its raw data
     */
    private _getOverzoomTile(params: WorkerTileParameters, maxZoomVectorTile: VectorTileLike, etag?: string): LoadVectorTileResult {
        const {tileID, source, overzoomParameters} = params;
        const {maxZoomTileID} = overzoomParameters;
        const roofedSourceLayers = this._roofedSourceLayers(source);
        const cacheKey = etag && JSON.stringify([tileCacheKey(params, overzoomParameters.overzoomRequest), etag, maxZoomTileID.key, tileID.key, roofedSourceLayers]);
        const cachedOverzoomTile = cacheKey && this.overzoomedTileResultCache.get(cacheKey);

        if (cachedOverzoomTile) {
            return cachedOverzoomTile;
        }

        const overzoomedVectorTile = new VectorTileOverzoomed();

        for (const sourceLayer of Object.values(maxZoomVectorTile.layers)) {
            const keepPolygons = roofedSourceLayers.includes(sourceLayer.name);
            const slicedTileLayer = sliceVectorTileLayer(sourceLayer, maxZoomTileID, tileID.canonical, keepPolygons);
            if (slicedTileLayer.length > 0) {
                overzoomedVectorTile.addLayer(slicedTileLayer);
            }
        }
        const overzoomedVectorTileResult = {
            vectorTile: overzoomedVectorTile,
            rawData: fromVectorTileJs(overzoomedVectorTile).buffer as ArrayBuffer
        };
        if (cacheKey) this.overzoomedTileResultCache.set(cacheKey, overzoomedVectorTileResult);

        return overzoomedVectorTileResult;
    }

    /**
     * Implements {@link WorkerSource.reloadTile}.
     */
    async reloadTile(params: WorkerTileParameters): Promise<WorkerTileResult> {
        const uid = params.uid;
        const workerTile = this.tileState.getLoaded(uid);
        if (!workerTile) throw new Error('Should not be trying to reload a tile that was never loaded or has been removed');

        // If there was no vector tile data on the initial load, don't try to reparse the tile.
        if (!workerTile.vectorTile) {
            return;
        }

        workerTile.showCollisionBoxes = params.showCollisionBoxes;
        workerTile.tileID = workerTile.tileID.unwrapTo(params.tileID.wrap);
        if (workerTile.abort.signal.aborted) workerTile.abort = new AbortController();
        const controller = workerTile.abort;
        if (workerTile.overzoomParameters) await this._restoreParentPolygons(workerTile, params);
        await this._gatherRoofOutlines(workerTile, params, workerTile.vectorTile);
        throwIfAborted(controller.signal);
        return await this._parseWorkerTile(workerTile, params);
    }

    /** Re-slices source layers that started drawing roofs after the overzoomed tile was loaded. */
    private async _restoreParentPolygons(workerTile: WorkerTile, params: WorkerTileParameters): Promise<void> {
        const {vectorTile: slice, overzoomParameters, abort} = workerTile;
        if (!(slice instanceof VectorTileOverzoomed)) return;
        const missing = this._roofedSourceLayers(params.source).filter(id => slice.layers[id] && !slice.layers[id].hasParentPolygons);
        if (!missing.length) return;

        const {overzoomRequest, maxZoomTileID} = overzoomParameters;
        const parent = await this._loadGatheredTile(params, overzoomRequest, abort.signal);
        throwIfAborted(abort.signal);
        if (!parent) throw new Error('Unable to reload parent tile for roof geometry');
        const updated = new VectorTileOverzoomed();
        for (const layer of Object.values(slice.layers)) updated.addLayer(layer);
        for (const id of missing) {
            if (!parent.layers[id]) throw new Error(`Parent tile no longer contains source layer "${id}"`);
            updated.addLayer(sliceVectorTileLayer(parent.layers[id], maxZoomTileID, params.tileID.canonical, true));
        }
        workerTile.vectorTile = updated;
    }

    /** Gathers unclipped building outlines from neighbouring tiles for tile-split pitched roofs. */
    async _gatherRoofOutlines(workerTile: WorkerTile, params: WorkerTileParameters, tile: VectorTileLike, fetchedTile?: VectorTileLike): Promise<void> {
        const {source, tileID} = params;
        const {overzoomParameters, promoteId, abort} = workerTile;
        const families = this.layerIndex.familiesBySource[source];
        if (!families) return;

        const request = featuresNeedingOutlines(tile, families, workerTile.zoom ?? tileID.overscaledZ, tileID.canonical,
            promoteId, this.availableImages, DEFAULT_TILE_BUFFER, workerTile.roofOutlines);
        if (Object.keys(request).length === 0) return;

        const fetchedTileID = overzoomParameters?.maxZoomTileID ?? tileID.canonical;
        if (fetchedTile && !overzoomParameters) this.gatheredTileCache.set(tileCacheKey(params, params.request), fetchedTile);
        const fetched = fetchedTile ?? (overzoomParameters ? await this._loadGatheredTile(params, overzoomParameters.overzoomRequest, abort.signal) : tile);
        if (!fetched) return;

        const outlines = await gatherRoofOutlines(fetched, fetchedTileID, request, DEFAULT_TILE_BUFFER, promoteId, async (id) => {
            const neighbour = await this.actor.sendAsync({type: MessageType.getTileRequest, data: {source, tileID: id}}, abort);
            return this._loadGatheredTile(params, neighbour, abort.signal);
        }, abort.signal);
        const added = overzoomParameters ? outlinesInSlice(outlines, fetchedTileID, tileID.canonical) : outlines;
        const known = workerTile.roofOutlines ??= Object.create(null);
        for (const layer in added) {
            const byId = known[layer] ??= Object.create(null);
            for (const id in added[layer]) byId[id] = added[layer][id];
        }
    }

    /** Loads a tile for roof outlines, sharing requests until their last consumer aborts. */
    private async _loadGatheredTile(params: WorkerTileParameters, request: RequestParameters, signal: AbortSignal): Promise<VectorTileLike | null> {
        throwIfAborted(signal);
        const key = tileCacheKey(params, request);
        const cached = this.gatheredTileCache.get(key);
        if (cached) return cached;

        let pending = this.pendingTiles.get(key);
        if (!pending) {
            const controller = new AbortController();
            const promise = getArrayBuffer(request, controller).then(response => {
                const tile = this.loadVectorTile({...params, request}, response.data).vectorTile;
                if (!controller.signal.aborted && !this.gatheredTileCache.get(key)) this.gatheredTileCache.set(key, tile);
                return tile;
            }, () => null);
            pending = {controller, promise, consumers: 0};
            this.pendingTiles.set(key, pending);
        }
        pending.consumers++;
        let onAbort: () => void;
        const aborted = new Promise<never>((_, reject) => {
            onAbort = () => reject(new AbortError(signal.reason));
            signal.addEventListener('abort', onAbort);
        });
        try {
            return await Promise.race([pending.promise, aborted]);
        } finally {
            signal.removeEventListener('abort', onAbort);
            if (--pending.consumers === 0) {
                this.pendingTiles.delete(key);
                if (signal.aborted) pending.controller.abort();
            }
        }
    }

    /**
     * Implements {@link WorkerSource.abortTile}.
     */
    async abortTile(params: TileParameters): Promise<void> {
        this.tileState.abort(params.uid);
        this.tileState.getLoaded(params.uid)?.abort?.abort();
    }

    /**
     * Implements {@link WorkerSource.removeTile}.
     */
    async removeTile(params: TileParameters): Promise<void> {
        this.tileState.abort(params.uid);
        this.tileState.getLoaded(params.uid)?.abort?.abort();
        this.tileState.removeLoaded(params.uid);
    }
}
