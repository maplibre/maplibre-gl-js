import {describe, expect, test} from 'vitest';
import {encodeTile} from '@maplibre/mlt';
import {featureFilter} from '@maplibre/maplibre-gl-style-spec';
import {MLTVectorTile} from './vector_tile_mlt.ts';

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
