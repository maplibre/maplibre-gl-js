import type Point from '@mapbox/point-geometry';

/**
 * A feature of a vector tile, as buckets and queries read it, whichever format the tile came in.
 */
export interface VectorTileFeatureLike {
    /** 0 for an unknown geometry type, 1 for points, 2 for lines and 3 for polygons. */
    type: 0 | 1 | 2 | 3;
    properties: Record<string, any>;
    id: number | undefined;
    extent: number;
    /** Returns the positions of the feature in tile coordinates, ring by ring. */
    loadGeometry(): Point[][];
}

/**
 * A layer of a vector tile, as buckets and queries read it.
 */
export interface VectorTileLayerLike {
    version: number;
    name: string;
    extent: number;
    length: number;
    feature(i: number): VectorTileFeatureLike;
}

/**
 * A vector tile, as buckets and queries read it: a decoded MVT or MLT tile, a GeoJSON tile or an overzoomed tile.
 */
export type VectorTileLike = {
    layers: Record<string, VectorTileLayerLike>;
};
