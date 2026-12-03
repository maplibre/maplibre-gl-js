import {describe, expect, test} from 'vitest';
import {encodeTile} from '@maplibre/mlt';
import {MLTVectorTile} from './vector_tile_mlt.ts';

describe('MLTVectorTile', () => {
    test('returns int64 and uint64 properties as numbers', () => {
        const buffer = encodeTile([{
            name: 'roads',
            features: [{
                geometry: {type: 'LineString', coordinates: [[0, 0], [10, 10]]},
                properties: {z_index: -1, lanes: 3, name: 'Market St'}
            }]
        }], {propertyTypes: {z_index: 'int64', lanes: 'uint64'}});

        const tile = new MLTVectorTile(buffer.buffer as ArrayBuffer);

        expect(tile.layers.roads.feature(0).properties).toEqual({z_index: -1, lanes: 3, name: 'Market St'});
    });
});
