import {describe, expect, test} from 'vitest';
import Point from '@mapbox/point-geometry';
import {bilinearImageWarp, rasterUniformValues} from './raster_program.ts';
import {EvaluationParameters} from '../../style/evaluation_parameters.ts';
import {RasterStyleLayer} from '../../style/style_layer/raster_style_layer.ts';

function contrastFactor(contrast: number) {
    const layer = new RasterStyleLayer({
        id: 'raster',
        type: 'raster',
        source: 'tiles',
        paint: {'raster-contrast': contrast}
    }, {});
    layer.recalculate(new EvaluationParameters(0), []);
    const corners = [new Point(0, 0), new Point(1, 0), new Point(1, 1), new Point(0, 1)];
    return rasterUniformValues([0, 0], 1, {mix: 0, opacity: 1}, layer, corners, bilinearImageWarp).u_contrast_factor;
}

describe('rasterUniformValues', () => {
    test('keeps the contrast factor finite at maximum contrast', () => {
        expect(Number.isFinite(contrastFactor(1))).toBe(true);
    });

    test('preserves the contrast curve just below the maximum', () => {
        expect(contrastFactor(0.9995)).toBeCloseTo(2000);
    });
});
