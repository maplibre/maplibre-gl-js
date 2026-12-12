
import {describe, test, expect, vi} from 'vitest';
import {SourceFeatureState} from './source_state';
import {type InViewTiles} from '../tile/tile_manager_in_view_tiles';

describe('SourceFeatureState', () => {
    test('does not write onto Object.prototype for a feature whose id is __proto__', () => {
        const sourceState = new SourceFeatureState();
        try {
            sourceState.updateState('layer', '__proto__', {polluted: true});
            sourceState.coalesceChanges({setFeatureState: vi.fn()} as unknown as InViewTiles, null);

            expect(Object.prototype).not.toHaveProperty('polluted');
        } finally {
            delete Object.prototype['polluted'];
        }
    });

    test('coalesceChanges updates revision when changes occur', () => {
        const sourceState = new SourceFeatureState();
        expect(sourceState.revision).toBe(0);

        const inViewTilesMock = {
            setFeatureState: vi.fn()
        } as unknown as InViewTiles;
        const painterMock = {};

        sourceState.coalesceChanges(inViewTilesMock, painterMock);
        expect(sourceState.revision).toBe(0);

        sourceState.updateState('layer1', 'feature1', {prop: true});
        sourceState.coalesceChanges(inViewTilesMock, painterMock);
        expect(sourceState.revision).toBe(1);
    });
});
