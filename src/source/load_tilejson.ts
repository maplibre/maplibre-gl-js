import {pick, extend, type TileJSON} from '../util/util';
import {getJSON} from '../util/ajax';
import {ResourceType} from '../util/request_manager';
import {browser} from '../util/browser';

import type {RequestManager} from '../util/request_manager';
import type {RasterDEMSourceSpecification, RasterSourceSpecification, VectorSourceSpecification} from '@maplibre/maplibre-gl-style-spec';

export type LoadTileJsonResponse = {
    tiles: string[];
    minzoom: number;
    maxzoom: number;
    attribution: string;
    bounds: RasterSourceSpecification['bounds'];
    scheme: RasterSourceSpecification['scheme'];
    tileSize: number;
    encoding: RasterDEMSourceSpecification['encoding'];
    vectorLayerIds?: string[];
};

/**
 * The smallest tile size a tiled source accepts. Halving the tile size quadruples the number of tiles that cover the
 * viewport, so a tile size of a few pixels asks for millions of them.
 */
const MIN_TILE_SIZE = 16;

export async function loadTileJson(
    options: RasterSourceSpecification | RasterDEMSourceSpecification | VectorSourceSpecification,
    requestManager: RequestManager,
    abortController: AbortController,
    targetWindow?: Window,
): Promise<LoadTileJsonResponse | null> {
    let tileJSON: TileJSON | typeof options = options;
    if (options.url) {
        const response = await getJSON<TileJSON>(await requestManager.transformRequest(options.url, ResourceType.Source), abortController);
        tileJSON = response.data;
    } else {
        await browser.frameAsync(abortController, targetWindow);
    }
    if (!tileJSON) {
        return null;
    }
    const result = pick(
        // explicit source options take precedence over TileJSON
        extend(tileJSON, options),
        ['tiles', 'minzoom', 'maxzoom', 'attribution', 'bounds', 'scheme', 'tileSize', 'encoding']
    ) as LoadTileJsonResponse;

    validateNumbers(result);

    if ('vector_layers' in tileJSON && tileJSON.vector_layers) {
        result.vectorLayerIds = tileJSON.vector_layers.map((layer) => layer.id);
    }

    return result;
}

/**
 * Throws unless the zoom levels are finite numbers and the tile size is a finite number of at least `MIN_TILE_SIZE`.
 * A zoom level that is not a number never compares as reached, so the tiles covering the viewport would be split
 * without end.
 */
function validateNumbers({minzoom, maxzoom, tileSize}: LoadTileJsonResponse) {
    for (const [name, value] of Object.entries({minzoom, maxzoom})) {
        if (value !== undefined && !Number.isFinite(value)) {
            throw new Error(`${name} must be a finite number, got ${JSON.stringify(value)}`);
        }
    }
    if (tileSize !== undefined && !(Number.isFinite(tileSize) && tileSize >= MIN_TILE_SIZE)) {
        throw new Error(`tileSize must be a number of at least ${MIN_TILE_SIZE}, got ${JSON.stringify(tileSize)}`);
    }
}
