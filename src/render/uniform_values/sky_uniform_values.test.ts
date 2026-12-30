import {describe, expect, test} from 'vitest';
import {getSkyHorizonUniforms} from './sky_uniform_values.ts';
import {Sky} from '../../style/sky.ts';
import {createTestCamera} from '../../util/test/util.ts';

import type {PaddingOptions} from '../../geo/edge_insets.ts';

function getHorizon(padding?: PaddingOptions): [number, number] {
    const {projectedCamera} = createTestCamera({minZoom: 0, maxZoom: 22, minPitch: 0, maxPitch: 85, renderWorldCopies: true, width: 512, height: 512, zoom: 12, pitch: 80, padding});
    return getSkyHorizonUniforms(new Sky({}, {}).getEvaluated(), projectedCamera, 2)['u_horizon'];
}

describe('getSkyHorizonUniforms', () => {
    test('moves the horizon with the padded center, with y pointing up', () => {
        const [x, y] = getHorizon();

        const [paddedX, paddedY] = getHorizon({top: 100, left: 60});

        expect(paddedX).toBeCloseTo(x + 60, 6);
        expect(paddedY).toBeCloseTo(y - 100, 6);
    });
});
