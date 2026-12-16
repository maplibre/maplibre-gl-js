import Point from '@mapbox/point-geometry';
import {type FeatureTable, decodeTile, encodeTile, type Feature as MLTFeature, type FeatureGeometry, type FeatureInput, GEOMETRY_TYPE, type Layer, type Position, type PropertyType} from '@maplibre/mlt';

import type {VectorTileFeatureLike, VectorTileLayerLike, VectorTileLike} from '../data/vector_tile_like.ts';

/**
 * Returns a value with every `bigint` in it turned into a `number`, however deeply it is nested in maps and lists.
 * MLT gives every value of a 64-bit integer column as a `bigint`, small ones included, and expressions only compare
 * numbers.
 */
function toNumbers(value: unknown): unknown {
    if (typeof value === 'bigint') return Number(value);
    if (Array.isArray(value)) return value.map(toNumbers);
    if (value !== null && typeof value === 'object') return toNumberProperties(value as Record<string, unknown>);
    return value;
}

/** Returns a copy of an MLT feature's properties with every `bigint` in them turned into a `number`. */
function toNumberProperties(properties: Record<string, unknown>): Record<string, any> {
    const result: Record<string, any> = {};
    for (const key in properties) {
        result[key] = toNumbers(properties[key]);
    }
    return result;
}

class MLTVectorTileFeature implements VectorTileFeatureLike {
    _featureData: MLTFeature;
    properties: Record<string, any>;
    type: VectorTileFeatureLike['type'];
    extent: VectorTileFeatureLike['extent'];
    id: VectorTileFeatureLike['id'];

    constructor(feature: MLTFeature, extent: number) {
        this._featureData = feature;
        this.properties = toNumberProperties(this._featureData.properties);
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
        const features = decodeTile(new Uint8Array(buffer));
        this.layers = features.reduce((acc, f) => ({...acc, [f.name]: new MLTVectorTileLayer(f)}), {});
    }
}

/**
 * Returns the positions of a ring rounded to whole tile units, which is all MLT stores. Geometry clipped for an
 * overzoomed tile has fractional positions where a line crosses the clip edge.
 */
function toPositions(ring: Point[]): Position[] {
    return ring.map(point => [Math.round(point.x), Math.round(point.y)]);
}

/**
 * Returns the geometry of a feature in the form MLT encodes. A vector tile stores the parts of a multi-geometry as
 * consecutive rings, and so does MLT: a polygon feature goes out as one polygon holding every ring, which readers split
 * by winding as they do for any vector tile.
 *
 * Every feature gets a geometry, because a query finds a feature by its index in the layer. A feature with no positions
 * goes out as an empty multi-geometry of its type, and one of unknown type, whose geometry the vector tile
 * specification lets readers ignore, as an empty multi-point.
 */
function toMLTGeometry(feature: VectorTileFeatureLike): FeatureGeometry {
    const rings = feature.loadGeometry();

    switch (feature.type) {
        case 1:
            return toMLTPoints(rings);
        case 2: {
            const lines = rings.filter(ring => ring.length > 0);
            return lines.length === 1 ?
                {type: 'LineString', coordinates: toPositions(lines[0])} :
                {type: 'MultiLineString', coordinates: lines.map(toPositions)};
        }
        case 3: {
            const polygonRings = rings.filter(ring => ring.length > 0);
            return polygonRings.length > 0 ?
                {type: 'Polygon', coordinates: polygonRings.map(toPositions)} :
                {type: 'MultiPolygon', coordinates: []};
        }
        default:
            return {type: 'MultiPoint', coordinates: []};
    }
}

/**
 * Returns the geometry of a point feature, whose points a vector tile gives one ring each. Most features of a GeoJSON
 * point layer hold a single point, which is read without building any list in between.
 */
function toMLTPoints(rings: Point[][]): FeatureGeometry {
    if (rings.length === 1 && rings[0].length === 1) {
        const point = rings[0][0];
        return {type: 'Point', coordinates: [Math.round(point.x), Math.round(point.y)]};
    }
    const positions: Position[] = [];
    for (const ring of rings) {
        for (const point of ring) positions.push([Math.round(point.x), Math.round(point.y)]);
    }
    return positions.length === 1 ? {type: 'Point', coordinates: positions[0]} : {type: 'MultiPoint', coordinates: positions};
}

/** Returns the kind of value MLT would store a property value as, telling a nested value from the scalar types. */
function valueKind(value: unknown): string {
    return typeof value === 'object' ? 'nested' : typeof value;
}

/**
 * Returns the column type for every property whose values are of more than one kind across the features of the given
 * layers. An MLT column holds one type, and only a nested column can hold both strings and numbers, say, which GeoJSON
 * and MVT both allow under one key. The types apply by name to every layer of a tile, so a property that mixes types in
 * one layer is nested in all of them.
 */
function mixedPropertyTypes(layers: Layer[]): Record<string, PropertyType> {
    const kinds: Record<string, string> = {};
    const mixed: Record<string, PropertyType> = {};
    for (const {properties} of layers.flatMap(layer => layer.features)) {
        for (const key in properties) {
            const value = properties[key];
            if (value === null || value === undefined) continue;
            const kind = valueKind(value);
            kinds[key] ??= kind;
            if (kinds[key] !== kind) mixed[key] = 'map';
        }
    }
    return mixed;
}

function toMLTLayer(layer: VectorTileLayerLike): Layer {
    const features: FeatureInput[] = [];
    for (let i = 0; i < layer.length; i++) {
        const feature = layer.feature(i);
        features.push({id: feature.id, geometry: toMLTGeometry(feature), properties: feature.properties});
    }
    return {name: layer.name, extent: layer.extent, features};
}

/**
 * Encodes a tile to MLT, for the main thread to decode when it queries the features of a tile that the worker made
 * rather than received, such as a GeoJSON tile or an overzoomed one.
 *
 * A property whose values mix types goes into a nested column, which keeps every value as it is.
 * Strings are dictionary encoded, so a value repeated across features, as most GeoJSON property values are, is
 * stored once.
 */
export function encodeMLT(tile: VectorTileLike): ArrayBuffer {
    const layers = Object.values(tile.layers).map(toMLTLayer);
    return encodeTile(layers, {propertyTypes: mixedPropertyTypes(layers), stringEncodings: 'dictionary'}).buffer as ArrayBuffer;
}
