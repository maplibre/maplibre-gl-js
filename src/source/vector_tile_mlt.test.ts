import {describe, expect, test} from 'vitest';
import {encodeTile, encodeVectorTile} from '@maplibre/mlt';
import {toVectorTile} from '@maplibre/geojson-vt';
import {featureFilter} from '@maplibre/maplibre-gl-style-spec';
import {MLTVectorTile} from './vector_tile_mlt.ts';

import type {VectorTileLayerLike} from '../data/vector_tile_like.ts';

function featuresOf(layer: VectorTileLayerLike) {
    return Array.from({length: layer.length}, (_, i) => {
        const {type, id, properties} = layer.feature(i);
        return {type, id, properties, geometry: layer.feature(i).loadGeometry()};
    });
}

describe('MLTVectorTile', () => {
    test('reads the type, id, properties and geometry of every feature as a decoded vector tile does', () => {
        const tile = toVectorTile({shapes: {features: [
            {type: 1, id: 1, geometry: [[10, 20]], tags: {name: 'point', rank: 3}},
            {type: 2, id: 2, geometry: [[[0, 0], [100, 100]]], tags: {name: 'line'}},
            {type: 2, id: 3, geometry: [[[0, 0], [100, 100]], [[200, 200], [300, 300]]], tags: {name: 'lines'}},
            {type: 3, id: 4, geometry: [
                [[0, 0], [1000, 0], [1000, 1000], [0, 1000], [0, 0]],
                [[200, 200], [200, 800], [800, 800], [800, 200], [200, 200]],
                [[2000, 2000], [3000, 2000], [3000, 3000], [2000, 2000]]
            ], tags: {name: 'polygons'}}
        ]}});

        const decoded = new MLTVectorTile(encodeVectorTile(tile).buffer as ArrayBuffer);

        expect(featuresOf(decoded.layers.shapes)).toEqual(featuresOf(tile.layers.shapes));
    });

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

    test('gives a feature encoded without an id no id', () => {
        const buffer = encodeTile([{
            name: 'roads',
            features: [{geometry: {type: 'Point', coordinates: [0, 0]}, properties: {}}]
        }]);

        const feature = new MLTVectorTile(buffer.buffer as ArrayBuffer).layers.roads.feature(0);

        expect(feature.id).toBeUndefined();
    });
});
