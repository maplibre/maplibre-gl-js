import Point from '@mapbox/point-geometry';
import {type FeatureTable, decodeTile, encodeVectorTile, type Feature as MLTFeature, GEOMETRY_TYPE} from '@maplibre/mlt';

import type {VectorTileFeatureLike, VectorTileLayerLike, VectorTileLike} from '../data/vector_tile_like.ts';

class MLTVectorTileFeature implements VectorTileFeatureLike {
    _featureData: MLTFeature;
    properties: Record<string, any>;
    type: VectorTileFeatureLike['type'];
    extent: VectorTileFeatureLike['extent'];
    id: VectorTileFeatureLike['id'];

    constructor(feature: MLTFeature, extent: number) {
        this._featureData = feature;
        this.properties = this._featureData.properties;
        switch (this._featureData.geometry?.type) {
            case GEOMETRY_TYPE.POINT:
            case GEOMETRY_TYPE.MULTIPOINT:
                this.type = 1;
                break;
            case GEOMETRY_TYPE.LINESTRING:
            case GEOMETRY_TYPE.MULTILINESTRING:
                this.type = 2;
                break;
            case GEOMETRY_TYPE.POLYGON:
            case GEOMETRY_TYPE.MULTIPOLYGON:
                this.type = 3;
                break;
            default:
                this.type = 0;
        };
        this.extent = extent;
        this.id = this._featureData.id === undefined ? undefined : Number(this._featureData.id);
    }

    loadGeometry(): Point[][] {
        const points: Point[][] = [];
        for (const ring of this._featureData.geometry.coordinates) {
            const pointRing: Point[] = [];
            for (const coord of ring) {
                pointRing.push(new Point(coord.x, coord.y));
            }
            points.push(pointRing);
        }
        return points;
    }
}

class MLTVectorTileLayer implements VectorTileLayerLike {
    featureTable: FeatureTable;
    name: string;
    length: number;
    version: number;
    extent: number;

    constructor(featureTable: FeatureTable) {
        this.featureTable = featureTable;
        this.name = featureTable.name;
        this.extent = featureTable.extent;
        this.version = 2;
        this.length = featureTable.numFeatures;
    }

    /** Returns the feature at index `i`, decoding only its properties, so reading a few features of a layer is cheap. */
    feature(i: number): VectorTileFeatureLike {
        return new MLTVectorTileFeature(this.featureTable.getFeature(i), this.extent);
    }
}

export class MLTVectorTile implements VectorTileLike {
    layers: Record<string, VectorTileLayerLike> = {};

    constructor(buffer: ArrayBuffer) {
        const features = decodeTile(new Uint8Array(buffer), undefined, true, true);
        this.layers = features.reduce((acc, f) => ({...acc, [f.name]: new MLTVectorTileLayer(f)}), {});
    }
}

/**
 * Encodes a tile to MLT, for the main thread to decode when it queries the features of a tile that the worker made
 * rather than received, such as a GeoJSON tile or an overzoomed one. Strings are dictionary encoded, so a value repeated
 * across features, as most GeoJSON property values are, is stored once.
 */
export function encodeMLT(tile: VectorTileLike): ArrayBuffer {
    return encodeVectorTile(tile, {stringEncodings: 'dictionary'}).buffer as ArrayBuffer;
}
