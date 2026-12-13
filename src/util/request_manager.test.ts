import {describe, test, expect} from 'vitest';
import {RequestManager, type ResourceType} from './request_manager.ts';

import type {RequestParameters} from './ajax.ts';

/**
 * A `transformRequest` like the one in https://github.com/maplibre/maplibre-gl-js/issues/3195: it
 * takes `resourceType` as a {@link ResourceType}, without `undefined`, and adds a header to tile
 * requests only.
 */
function transformRequest(url: string, resourceType: ResourceType): RequestParameters {
    if (resourceType === 'Tile') {
        return {url, headers: {Authorization: 'token'}};
    }
    return {url};
}

describe('RequestManager', () => {
    test('passes the resource type to a transformRequest that relies on it', () => {
        const requestManager = new RequestManager(transformRequest);

        expect(requestManager.transformRequest('https://example.com/tile.pbf', 'Tile')).toEqual({
            url: 'https://example.com/tile.pbf',
            headers: {Authorization: 'token'}
        });
        expect(requestManager.transformRequest('https://example.com/style.json', 'Style')).toEqual({
            url: 'https://example.com/style.json'
        });
    });
});
