import {describe, expect, test} from 'vitest';
import {SubdivisionGranularityExpression} from './subdivision_granularity_settings.ts';

describe('SubdivisionGranularityExpression', () => {
    test('getMaxDepthBelowGlobe shrinks with the grid cells once the granularity reaches its minimum', () => {
        const granularity = new SubdivisionGranularityExpression(128, 2);

        expect(granularity.getMaxDepthBelowGlobe(0)).toBeCloseTo(3837, 0);
        expect(granularity.getMaxDepthBelowGlobe(6)).toBe(granularity.getMaxDepthBelowGlobe(0));
        expect(granularity.getMaxDepthBelowGlobe(8)).toBeCloseTo(240, 0);
    });
});
