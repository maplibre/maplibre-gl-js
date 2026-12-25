import {JSON_PREFIX} from '../util/util.ts';

import type {VectorTileFeatureLike, VectorTileLayerLike} from '@maplibre/vt-pbf';

/**
 * Restores the arrays and objects among a feature's properties, which a vector tile can only hold as text. The
 * worker marks that text with {@link JSON_PREFIX} when it serializes a GeoJSON tile, which tells it apart from
 * a string that merely looks like JSON.
 */
function parseJSONProperties(properties: Record<string, any>): void {
    for (const key in properties) {
        const value = properties[key];
        if (typeof value !== 'string' || !value.startsWith(JSON_PREFIX)) continue;
        properties[key] = JSON.parse(value.slice(JSON_PREFIX.length));
    }
}

/**
 * The layer of a serialized GeoJSON tile. Its features have the same property values as the ones the worker laid
 * the tile out with, so filters and expressions evaluate to the same result on both threads.
 */
export class GeoJSONVectorTileLayer implements VectorTileLayerLike {
    version: number;
    name: string;
    extent: number;
    length: number;
    private readonly layer: VectorTileLayerLike;

    constructor(layer: VectorTileLayerLike) {
        this.version = layer.version;
        this.name = layer.name;
        this.extent = layer.extent;
        this.length = layer.length;
        this.layer = layer;
    }

    feature(i: number): VectorTileFeatureLike {
        const feature = this.layer.feature(i);
        parseJSONProperties(feature.properties);
        return feature;
    }
}
