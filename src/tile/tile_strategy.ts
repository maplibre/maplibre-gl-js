import {coveringTiles} from '../geo/projection/covering_tiles.ts';
import {getCameraMath} from '../camera/camera_math_factory.ts';
import {OverscaledTileID} from './tile_id.ts';

import type {Source} from '../source/source.ts';
import type {Terrain} from '../render/terrain.ts';
import type {ProjectedCamera} from '../camera/projected_camera.ts';
import type {WorldCoordinateHelper} from '../geo/world_types.ts';

export type TileView = {
    projectedCamera: ProjectedCamera;
    worldCoordinateHelper: WorldCoordinateHelper;
    terrain?: Terrain;
};

/**
 * @internal
 * Picks the tiles of a source that a consumer of the source needs for a view.
 */
export interface TileStrategy {
    getTileIDs(view: TileView): OverscaledTileID[];
}

/**
 * @internal
 * Picks the tiles the layers of a source draw.
 */
export class LayerTileStrategy implements TileStrategy {
    zoomLevelsToOverscale: number | undefined;
    maxContentElevation: number = 0;
    _source: Source;

    constructor(source: Source) {
        this._source = source;
    }

    getTileIDs({projectedCamera, worldCoordinateHelper, terrain}: TileView): OverscaledTileID[] {
        const source = this._source;
        if (source.tileID) { // image source
            return getCameraMath(projectedCamera).getVisibleUnwrappedCoordinates(projectedCamera, worldCoordinateHelper, source.tileID)
                .map((unwrapped) => new OverscaledTileID(unwrapped.canonical.z, unwrapped.wrap, unwrapped.canonical.z, unwrapped.canonical.x, unwrapped.canonical.y));
        }

        const tileIDs = coveringTiles(projectedCamera, worldCoordinateHelper, {
            tileSize: source.tileSize,
            minzoom: source.minzoom,
            maxzoom: source.type === 'vector' && this.zoomLevelsToOverscale !== undefined
                ? Math.max(source.maxzoom, projectedCamera.maxZoom - this.zoomLevelsToOverscale)
                : source.maxzoom,
            roundZoom: source.roundZoom,
            reparseOverscaled: source.reparseOverscaled,
            terrain,
            calculateTileZoom: source.calculateTileZoom,
            maxContentElevation: this.maxContentElevation,
        });

        return inBounds(source, tileIDs);
    }
}

/**
 * @internal
 * Picks the tiles of a raster-dem source that the terrain reads its elevation from.
 */
export class TerrainTileStrategy implements TileStrategy {
    _source: Source;
    _tileSize: number;

    constructor(source: Source, tileSize: number) {
        this._source = source;
        this._tileSize = tileSize;
    }

    getTileIDs({projectedCamera, worldCoordinateHelper, terrain}: TileView): OverscaledTileID[] {
        const source = this._source;
        const tileIDs = inBounds(source, coveringTiles(projectedCamera, worldCoordinateHelper, {
            tileSize: this._tileSize,
            minzoom: source.minzoom,
            maxzoom: source.maxzoom,
            roundZoom: false,
            reparseOverscaled: source.reparseOverscaled,
            terrain,
            calculateTileZoom: source.calculateTileZoom,
        }));

        // also load parent tiles for complete rendering of 3d terrain levels
        const ancestors = [];
        for (const tileID of tileIDs) {
            if (tileID.canonical.z <= source.minzoom) continue;
            ancestors.push(tileID.scaledTo(tileID.canonical.z - 1));
            // load very low zoom to calculate tile visibility in coveringTiles and high zoom levels correct
            ancestors.push(tileID.scaledTo(Math.max(source.minzoom, Math.min(tileID.canonical.z, 5))));
        }

        return tileIDs.concat(ancestors);
    }
}

function inBounds(source: Source, tileIDs: OverscaledTileID[]): OverscaledTileID[] {
    return source.hasTile ? tileIDs.filter((tileID) => source.hasTile(tileID)) : tileIDs;
}
