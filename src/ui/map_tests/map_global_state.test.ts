import {describe, beforeEach, test, expect, vi} from 'vitest';
import {createMap, beforeMapTest, createStyleSource} from '../../util/test/util.ts';

import type {FillExtrusionStyleLayer} from '../../style/style_layer/fill_extrusion_style_layer.ts';

beforeEach(() => {
    beforeMapTest();
});

describe('setGlobalStateProperty', () => {
    test('sets state', async () => {
        const map = createMap({
            style: {
                version: 8,
                state: {
                    backgroundColor: {
                        default: 'red'
                    }
                },
                sources: {},
                layers: [{
                    id: 'background',
                    type: 'background',
                    paint: {
                        'background-color': ['global-state', 'backgroundColor']
                    }
                }]
            }
        });

        await map.once('style.load');
        map._update = vi.fn();

        map.setGlobalStateProperty('backgroundColor', 'blue');

        expect(map.getGlobalState()).toEqual({backgroundColor: 'blue'});
        expect(map._update).toHaveBeenCalledWith(true);
    });

    test('resets state to default value when called with null', async () => {
        const map = createMap({
            style: {
                version: 8,
                state: {
                    backgroundColor: {
                        default: 'red'
                    }
                },
                sources: {},
                layers: [{
                    id: 'background',
                    type: 'background',
                    paint: {
                        'background-color': ['global-state', 'backgroundColor']
                    }
                }]
            }
        });

        await map.once('style.load');
        map._update = vi.fn();

        map.setGlobalStateProperty('backgroundColor', 'blue');

        expect(map.getGlobalState()).toEqual({backgroundColor: 'blue'});
        expect(map._update).toHaveBeenCalledTimes(1);
        expect(map._update).toHaveBeenCalledWith(true);

        map.setGlobalStateProperty('backgroundColor', null);

        expect(map.getGlobalState()).toEqual({backgroundColor: 'red'});
        expect(map._update).toHaveBeenCalledTimes(2);
        expect(map._update).toHaveBeenNthCalledWith(2, true);
    });

    test('changes the elevation color of extrusions', async () => {
        const map = createMap({style: {version: 8, state: {wall: {default: 'red'}}, sources: {buildings: createStyleSource()}, layers: [{
            id: 'buildings',
            type: 'fill-extrusion',
            source: 'buildings',
            paint: {'fill-extrusion-color': ['step', ['elevation'], ['global-state', 'wall'], 10, 'white']}
        }]}});
        await map.once('style.load');
        const {context} = map.painter;
        const layer = map.getLayer('buildings') as FillExtrusionStyleLayer;
        layer.getElevationColorRamp(context, 20, 16);

        map.setGlobalStateProperty('wall', 'blue');
        layer.getElevationColorRamp(context, 20, 16);

        const colors = vi.mocked(context.gl.texSubImage2D).mock.lastCall.at(-1) as unknown as Uint8Array;
        expect([...colors.slice(0, 4)]).toEqual([0, 0, 255, 255]);
        map.remove();
    });
});
