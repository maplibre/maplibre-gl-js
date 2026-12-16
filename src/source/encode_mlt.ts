import {encodeTile, type FeatureGeometry, type FeatureInput, type Layer, type Position, type PropertyType} from '@maplibre/mlt';

import type Point from '@mapbox/point-geometry';
import type {VectorTileFeatureLike, VectorTileLayerLike, VectorTileLike} from '../data/vector_tile_like.ts';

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
    const rings = feature.loadGeometry().filter(ring => ring.length > 0);

    switch (feature.type) {
        case 2:
            return rings.length === 1 ?
                {type: 'LineString', coordinates: toPositions(rings[0])} :
                {type: 'MultiLineString', coordinates: rings.map(toPositions)};
        case 3:
            return rings.length > 0 ?
                {type: 'Polygon', coordinates: rings.map(toPositions)} :
                {type: 'MultiPolygon', coordinates: []};
        case 1: {
            const points = toPositions(rings.flat());
            return points.length === 1 ? {type: 'Point', coordinates: points[0]} : {type: 'MultiPoint', coordinates: points};
        }
        default:
            return {type: 'MultiPoint', coordinates: []};
    }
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
 */
export function encodeMLT(tile: VectorTileLike): ArrayBuffer {
    const layers = Object.values(tile.layers).map(toMLTLayer);
    return encodeTile(layers, {propertyTypes: mixedPropertyTypes(layers)}).buffer as ArrayBuffer;
}
