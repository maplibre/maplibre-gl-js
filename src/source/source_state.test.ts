
import {describe, test, expect, vi} from 'vitest';
import {SourceFeatureState} from './source_state';
import {type InViewTiles} from '../tile/tile_manager_in_view_tiles';

describe('SourceFeatureState', () => {
    test('keeps the state of a feature whose id is __proto__ off Object.prototype', () => {
        const sourceState = new SourceFeatureState();
        const inViewTilesMock = {setFeatureState: vi.fn()} as unknown as InViewTiles;
        try {
            sourceState.updateState('layer', '__proto__', {hover: true});
            sourceState.coalesceChanges(inViewTilesMock, null);
            sourceState.removeFeatureState('layer', '__proto__', 'hover');
            sourceState.coalesceChanges(inViewTilesMock, null);

            expect(Object.prototype).not.toHaveProperty('hover');
            expect(sourceState.getState('layer', '__proto__')).toEqual({});
        } finally {
            delete Object.prototype['hover'];
        }
    });

    test('keeps the state of a source layer whose id is __proto__ off Object.prototype', () => {
        const sourceState = new SourceFeatureState();
        const inViewTilesMock = {setFeatureState: vi.fn()} as unknown as InViewTiles;
        try {
            sourceState.updateState('__proto__', 'feature', {hover: true});
            sourceState.removeFeatureState('__proto__', 'feature', 'selected');
            sourceState.coalesceChanges(inViewTilesMock, null);

            expect(Object.prototype).not.toHaveProperty('feature');
            expect(sourceState.getState('__proto__', 'feature')).toEqual({hover: true});
            expect(inViewTilesMock.setFeatureState).toHaveBeenCalledWith(
                expect.objectContaining({['__proto__']: {feature: {hover: true}}}), null);
        } finally {
            delete Object.prototype['feature'];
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
