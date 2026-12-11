import {describe, test, expect} from 'vitest';
import {deserialize, type Bucket} from './bucket';

import type {Style} from '../style/style';

describe('deserialize', () => {
    test('drops removed layers from stateDependentLayers', () => {
        const kept = {id: 'kept'};
        const style = {getLayer: (id: string) => id === 'kept' ? kept : undefined} as unknown as Style;
        const bucket = {
            layerIds: ['kept', 'removed'],
            stateDependentLayerIds: ['kept', 'removed']
        } as unknown as Bucket;

        const output = deserialize([bucket], style);

        expect(output['kept']).toBe(bucket);
        expect(bucket.layers).toEqual([kept]);
        expect(bucket.stateDependentLayers).toEqual([kept]);
    });
});
