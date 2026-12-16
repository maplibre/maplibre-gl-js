import {describe, expect, test} from 'vitest';
import Point from '@mapbox/point-geometry';
import {encodeTile} from '@maplibre/mlt';
import {toVectorTile, type GeoJSONVTFeature} from '@maplibre/geojson-vt';
import {featureFilter} from '@maplibre/maplibre-gl-style-spec';
import {encodeMLT, MLTVectorTile} from './vector_tile_mlt.ts';

import type {VectorTileLayerLike, VectorTileLike} from '../data/vector_tile_like.ts';

function createTile(layers: Record<string, GeoJSONVTFeature[]>): VectorTileLike {
    const tiles = Object.fromEntries(Object.entries(layers).map(([name, features]) => [name, {features}]));
    return toVectorTile(tiles);
}

function featuresOf(layer: VectorTileLayerLike) {
    return Array.from({length: layer.length}, (_, i) => {
        const {type, id, properties} = layer.feature(i);
        return {type, id, properties, geometry: layer.feature(i).loadGeometry()};
    });
}

describe('MLTVectorTile', () => {
    test('returns int64 and uint64 properties as numbers, which numeric filters accept', () => {
        const buffer = encodeTile([{
            name: 'roads',
            features: [{
                geometry: {type: 'LineString', coordinates: [[0, 0], [10, 10]]},
                properties: {z_index: -1, lanes: 3, name: 'Market St'}
            }]
        }], {propertyTypes: {z_index: 'int64', lanes: 'uint64'}});

        const feature = new MLTVectorTile(buffer.buffer as ArrayBuffer).layers.roads.feature(0);
        const filter = featureFilter(['<=', ['get', 'z_index'], -1], 'layers[0].filter');

        expect(feature.properties).toEqual({z_index: -1, lanes: 3, name: 'Market St'});
        expect(filter.filter({zoom: 14}, feature)).toBe(true);
    });

    test('returns 64-bit integers nested in maps and lists as numbers', () => {
        const big = 2 ** 40;
        const buffer = encodeTile([{
            name: 'roads',
            features: [{
                geometry: {type: 'Point', coordinates: [0, 0]},
                properties: {meta: {big, lanes: [big, 1], deep: {big}}}
            }]
        }]);

        const feature = new MLTVectorTile(buffer.buffer as ArrayBuffer).layers.roads.feature(0);

        expect(feature.properties).toEqual({meta: {big, lanes: [big, 1], deep: {big}}});
    });

    test('gives a feature encoded without an id no id', () => {
        const buffer = encodeTile([{
            name: 'roads',
            features: [{geometry: {type: 'Point', coordinates: [0, 0]}, properties: {}}]
        }]);

        const feature = new MLTVectorTile(buffer.buffer as ArrayBuffer).layers.roads.feature(0);

        expect(feature.id).toBeUndefined();
    });
});

describe('encodeMLT', () => {
    test('keeps the type, id, properties and geometry of every feature', () => {
        const tile = createTile({shapes: [
            {type: 1, id: 1, geometry: [[10, 20]], tags: {name: 'point', rank: 3, population: 2 ** 40, meta: {area: 2 ** 40}}},
            {type: 2, id: 3, geometry: [[[0, 0], [100, 100]]], tags: {name: 'line'}},
            {type: 2, id: 4, geometry: [[[0, 0], [100, 100]], [[200, 200], [300, 300]]], tags: {name: 'lines'}},
            {type: 3, id: 5, geometry: [
                [[0, 0], [1000, 0], [1000, 1000], [0, 1000], [0, 0]],
                [[200, 200], [200, 800], [800, 800], [800, 200], [200, 200]],
                [[2000, 2000], [3000, 2000], [3000, 3000], [2000, 2000]]
            ], tags: {name: 'polygons'}},
            {type: 1, geometry: [[50, 50]], tags: {name: 'no id', score: 0.1}}
        ]});

        const decoded = new MLTVectorTile(encodeMLT(tile));

        expect(featuresOf(decoded.layers.shapes)).toEqual(featuresOf(tile.layers.shapes));
    });

    test('gives a multi-point one ring per point, as a decoded vector tile does', () => {
        const tile = createTile({points: [{type: 1, id: 1, geometry: [[10, 20], [30, 40]], tags: {}}]});

        const layer = new MLTVectorTile(encodeMLT(tile)).layers.points;

        expect(layer.feature(0).loadGeometry()).toEqual([[new Point(10, 20)], [new Point(30, 40)]]);
    });

    test('rounds fractional positions, such as those of a clipped overzoomed tile, to whole tile units', () => {
        const tile: VectorTileLike = {layers: {lines: {
            name: 'lines', version: 2, extent: 4096, length: 1,
            feature: () => ({type: 2, id: 1, extent: 4096, properties: {}, loadGeometry: () => [[new Point(0.6, -0.7), new Point(2.4, 3.5)]]})
        }}};

        const layer = new MLTVectorTile(encodeMLT(tile)).layers.lines;

        expect(layer.feature(0).loadGeometry()).toEqual([[new Point(1, -1), new Point(2, 4)]]);
    });

    test('keeps the index of a feature with no positions', () => {
        const tile = createTile({shapes: [
            {type: 1, id: 1, geometry: [[10, 20]], tags: {}},
            {type: 2, id: 2, geometry: [], tags: {}},
            {type: 3, id: 3, geometry: [], tags: {}},
            {type: 1, id: 4, geometry: [[30, 40]], tags: {}}
        ]});

        const layer = new MLTVectorTile(encodeMLT(tile)).layers.shapes;

        expect(layer).toHaveLength(4);
        expect(layer.feature(1).loadGeometry()).toEqual([]);
        expect(layer.feature(2).loadGeometry()).toEqual([]);
        expect(layer.feature(3).id).toBe(4);
    });

    test('keeps a feature of unknown type as a feature with no positions', () => {
        const tile: VectorTileLike = {layers: {shapes: {
            name: 'shapes', version: 2, extent: 4096, length: 1,
            feature: () => ({type: 0, id: 1, extent: 4096, properties: {}, loadGeometry: () => []})
        }}};

        const layer = new MLTVectorTile(encodeMLT(tile)).layers.shapes;

        expect(layer).toHaveLength(1);
        expect(layer.feature(0).loadGeometry()).toEqual([]);
    });

    test('keeps every value of a property whose type differs between the features of a layer', () => {
        const tile = createTile({
            mixed: [
                {type: 1, id: 1, geometry: [[0, 0]], tags: {ref: 'A1', meta: {k: [1, 'x']}}},
                {type: 1, id: 2, geometry: [[1, 1]], tags: {ref: 42, meta: 'none'}},
                {type: 1, id: 3, geometry: [[2, 2]], tags: {ref: true}}
            ],
            plain: [
                {type: 1, id: 4, geometry: [[3, 3]], tags: {ref: 'B2'}}
            ]
        });

        const decoded = new MLTVectorTile(encodeMLT(tile));

        expect(featuresOf(decoded.layers.mixed).map(feature => feature.properties)).toEqual([
            {ref: 'A1', meta: {k: [1, 'x']}},
            {ref: 42, meta: 'none'},
            {ref: true}
        ]);
        expect(decoded.layers.plain.feature(0).properties).toEqual({ref: 'B2'});
    });
});
