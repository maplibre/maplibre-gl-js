import {JSON_PREFIX} from '../util/util.ts';

import type {VectorTileFeatureLike, VectorTileLayerLike} from '@maplibre/vt-pbf';

/** Parses, in place, the array and object properties that the worker stored as {@link JSON_PREFIX} strings. */
function parseJSONProperties(properties: Record<string, any>): void {
    for (const key in properties) {
        const value = properties[key];
        if (typeof value !== 'string' || !value.startsWith(JSON_PREFIX)) continue;
        properties[key] = JSON.parse(value.slice(JSON_PREFIX.length));
    }
}

/** A GeoJSON tile layer whose features have the same property values on the main thread as in the worker. */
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
