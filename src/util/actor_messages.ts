import type {LoadGeoJSONParameters} from '../source/geojson_worker_source.ts';
import type {TileParameters, WorkerDEMTileParameters, WorkerTileParameters, WorkerTileResult} from '../source/worker_source.ts';
import type {DEMData} from '../data/dem_data.ts';
import type {StyleImage} from '../style/style_image.ts';
import type {GlyphMap, GlyphRequests} from '../style/style_glyph.ts';
import type {PluginState} from '../source/rtl_text_plugin_status.ts';
import type {LayerSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {CanonicalTileID, OverscaledTileID} from '../tile/tile_id.ts';
import type {GetResourceResponse, RequestParameters} from './ajax.ts';
import type {DashEntry} from '../render/line_atlas.ts';

/**
 * The parameters needed in order to get information about the cluster
 */
export type ClusterIDAndSource = {
    type: 'geojson';
    clusterId: number;
    source: string;
};

/**
 * Parameters needed to get the leaves of a cluster
 */
export type GetClusterLeavesParams = ClusterIDAndSource & { limit: number; offset: number };

/**
 * The result of the call to load a geojson source
 */
export type GeoJSONWorkerSourceLoadDataResult = {
    resourceTiming?: {[_: string]: PerformanceResourceTiming[]};
    abandoned?: boolean;
    data?: GeoJSON.GeoJSON;
};

/**
 * Parameters needed to remove a source
 */
export type RemoveSourceParams = {
    source: string;
    type: string;
};

/**
 * Parameters needed to update the layers
 */
export type UpdateLayersParameters = {
    layers: LayerSpecification[];
    removedIds: string[];
};

/**
 * Parameters needed to get the images
 */
export type GetImagesParameters = {
    icons: string[];
    source: string;
    tileID: OverscaledTileID;
    type: string;
};

/**
 * Parameters needed to get the glyphs
 */
export type GetGlyphsParameters = {
    type: string;
    /** Grapheme clusters requested for each font stack and variant. */
    stacks: GlyphRequests;
    source: string;
    tileID: OverscaledTileID;
};

/**
 * A response object returned when requesting images
 */
export type GetImagesResponse = {[_: string]: StyleImage};

/**
 * Parameters needed to get the line dashes
 */
export type GetDashesParameters = {
    dashes: {[key: string]: {
        dasharray: number[];
        round: boolean;
    };};
};

/**
 * A response object returned when requesting line dashes
 */
export type GetDashesResponse = {[dashId: string]: DashEntry};

/**
 * Parameters needed to get the request for a tile of a source
 */
export type GetTileRequestParameters = {
    source: string;
    tileID: CanonicalTileID;
};

/**
 * All the possible message types that can be sent to and from the worker
 */
export const enum MessageType {
    loadDEMTile = 'LDT',
    getClusterExpansionZoom = 'GCEZ',
    getClusterChildren = 'GCC',
    getClusterLeaves = 'GCL',
    loadData = 'LD',
    loadTile = 'LT',
    reloadTile = 'RT',
    getGlyphs = 'GG',
    getDashes = 'GDA',
    getImages = 'GI',
    setImages = 'SI',
    updateGlobalState = 'UGS',
    setLayers = 'SL',
    updateLayers = 'UL',
    syncRTLPluginState = 'SRPS',
    setReferrer = 'SR',
    removeSource = 'RS',
    removeMap = 'RM',
    importScript = 'IS',
    removeTile = 'RMT',
    abortTile = 'AT',
    removeDEMTile = 'RDT',
    getResource = 'GR',
    ping = 'PI',
    getTileRequest = 'GTR',
}

/**
 * This is basically a mapping between all the calls that are made to and from the workers.
 * The key is the event name, the first parameter is the event input type, and the last parameter is the output type.
 */
export type RequestResponseMessageMap = {
    [MessageType.loadDEMTile]: [WorkerDEMTileParameters, DEMData];
    [MessageType.getClusterExpansionZoom]: [ClusterIDAndSource, number];
    [MessageType.getClusterChildren]: [ClusterIDAndSource, GeoJSON.Feature[]];
    [MessageType.getClusterLeaves]: [GetClusterLeavesParams, GeoJSON.Feature[]];
    [MessageType.loadData]: [LoadGeoJSONParameters, GeoJSONWorkerSourceLoadDataResult];
    [MessageType.loadTile]: [WorkerTileParameters, WorkerTileResult];
    [MessageType.reloadTile]: [WorkerTileParameters, WorkerTileResult];
    [MessageType.getGlyphs]: [GetGlyphsParameters, GlyphMap];
    [MessageType.getImages]: [GetImagesParameters, GetImagesResponse];
    [MessageType.setImages]: [string[], void];
    [MessageType.updateGlobalState]: [Record<string, any>, void];
    [MessageType.setLayers]: [LayerSpecification[], void];
    [MessageType.updateLayers]: [UpdateLayersParameters, void];
    [MessageType.syncRTLPluginState]: [PluginState, PluginState];
    [MessageType.setReferrer]: [string, void];
    [MessageType.removeSource]: [RemoveSourceParams, void];
    [MessageType.removeMap]: [undefined, void];
    [MessageType.importScript]: [string, void];
    [MessageType.removeTile]: [TileParameters, void];
    [MessageType.abortTile]: [TileParameters, void];
    [MessageType.removeDEMTile]: [TileParameters, void];
    [MessageType.getResource]: [RequestParameters, GetResourceResponse<any>];
    [MessageType.getDashes]: [GetDashesParameters, GetDashesResponse];
    [MessageType.ping]: [undefined, void];
    [MessageType.getTileRequest]: [GetTileRequestParameters, RequestParameters];
};

/**
 * The message to be sent by the actor
 */
export type ActorMessage<T extends MessageType> = {
    type: T;
    data: RequestResponseMessageMap[T][0];
    targetMapId?: string | number | null;
    mustQueue?: boolean;
    sourceMapId?: string | number | null;
};
