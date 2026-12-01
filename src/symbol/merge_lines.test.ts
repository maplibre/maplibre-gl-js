import {describe, test, expect} from 'vitest';
import {mergeLines} from './merge_lines.ts';
import Point from '@mapbox/point-geometry';
import {createExpression} from '@maplibre/maplibre-gl-style-spec';
import {CanonicalTileID} from '../tile/tile_id.ts';

function makeFeatures(lines) {
    const features = [];
    for (const line of lines) {
        const points = [];
        for (let j = 1; j < line.length; j++) {
            points.push(new Point(line[j], 0));
        }
        features.push({text: line[0], geometry: [points]});
    }
    return features;
}

describe('mergeLines', () => {
    test('mergeLines merges lines with the same text', () => {
        expect(
            mergeLines(makeFeatures([['a', 0, 1, 2], ['b', 4, 5, 6], ['a', 8, 9], ['a', 2, 3, 4], ['a', 6, 7, 8], ['a', 5, 6]])).map(feature => feature.lines)
        ).toEqual(makeFeatures([['a', 0, 1, 2, 3, 4], ['b', 4, 5, 6], ['a', 5, 6, 7, 8, 9]]).map(feature => feature.geometry));
    });

    test('mergeLines handles merge from both ends', () => {
        expect(
            mergeLines(makeFeatures([['a', 0, 1, 2], ['a', 4, 5, 6], ['a', 2, 3, 4]])).map(feature => feature.lines)
        ).toEqual(makeFeatures([['a', 0, 1, 2, 3, 4, 5, 6]]).map(feature => feature.geometry));
    });

    test('mergeLines handles circular lines', () => {
        expect(
            mergeLines(makeFeatures([['a', 0, 1, 2], ['a', 2, 3, 4], ['a', 4, 0]])).map(feature => feature.lines)
        ).toEqual(makeFeatures([['a', 0, 1, 2, 3, 4, 0]]).map(feature => feature.geometry));
    });

    test('mergeLines merges a chain arriving in order', () => {
        expect(
            mergeLines(makeFeatures([['a', 0, 1], ['a', 1, 2], ['a', 2, 3], ['a', 3, 4], ['a', 4, 5]])).map(feature => feature.lines)
        ).toEqual(makeFeatures([['a', 0, 1, 2, 3, 4, 5]]).map(feature => feature.geometry));
    });

    test('mergeLines merges a chain arriving in reverse order', () => {
        expect(
            mergeLines(makeFeatures([['a', 4, 5], ['a', 3, 4], ['a', 2, 3], ['a', 1, 2], ['a', 0, 1]])).map(feature => feature.lines)
        ).toEqual(makeFeatures([['a', 0, 1, 2, 3, 4, 5]]).map(feature => feature.geometry));
    });

    test('mergeLines merges a chain that arrives interleaved', () => {
        expect(
            mergeLines(makeFeatures([['a', 0, 1], ['a', 2, 3], ['a', 4, 5], ['a', 1, 2], ['a', 3, 4]])).map(feature => feature.lines)
        ).toEqual(makeFeatures([['a', 0, 1, 2, 3, 4, 5]]).map(feature => feature.geometry));
    });

    test('mergeLines leaves a feature with no geometry alone', () => {
        const feature = {text: null, geometry: []};
        expect(mergeLines([feature] as any)).toEqual([feature]);
        expect(feature.geometry).toEqual([]);
    });

    test('mergeLines labels a multipart feature appended to an earlier line along its remaining lines', () => {
        const first = {text: 'a', geometry: [[new Point(0, 0), new Point(1, 0)], [new Point(10, 0), new Point(11, 0)]]};
        const second = {text: 'a', geometry: [[new Point(1, 0), new Point(2, 0)], [new Point(20, 0), new Point(21, 0)]]};

        expect(mergeLines([first, second] as any)).toEqual([
            {text: 'a', geometry: [[new Point(0, 0), new Point(1, 0)], [new Point(10, 0), new Point(11, 0)]],
                lines: [[new Point(0, 0), new Point(1, 0), new Point(2, 0)], [new Point(10, 0), new Point(11, 0)]]},
            {text: 'a', geometry: [[new Point(1, 0), new Point(2, 0)], [new Point(20, 0), new Point(21, 0)]],
                lines: [[new Point(20, 0), new Point(21, 0)]]}
        ]);
    });

    test('mergeLines labels a multipart feature prepended to a later line along its remaining lines', () => {
        const first = {text: 'a', geometry: [[new Point(1, 0), new Point(2, 0)], [new Point(10, 0), new Point(11, 0)]]};
        const second = {text: 'a', geometry: [[new Point(0, 0), new Point(1, 0)], [new Point(20, 0), new Point(21, 0)]]};

        expect(mergeLines([first, second] as any)).toEqual([
            {text: 'a', geometry: [[new Point(1, 0), new Point(2, 0)], [new Point(10, 0), new Point(11, 0)]],
                lines: [[new Point(0, 0), new Point(1, 0), new Point(2, 0)], [new Point(10, 0), new Point(11, 0)]]},
            {text: 'a', geometry: [[new Point(0, 0), new Point(1, 0)], [new Point(20, 0), new Point(21, 0)]],
                lines: [[new Point(20, 0), new Point(21, 0)]]}
        ]);
    });

    test('mergeLines labels the remaining lines of features joined through a middle line in the order they were joined', () => {
        const left = {text: 'a', geometry: [[new Point(0, 0), new Point(1, 0)], [new Point(10, 0), new Point(11, 0)]]};
        const right = {text: 'a', geometry: [[new Point(2, 0), new Point(3, 0)], [new Point(20, 0), new Point(21, 0)]]};
        const middle = {text: 'a', geometry: [[new Point(1, 0), new Point(2, 0)], [new Point(30, 0), new Point(31, 0)]]};

        expect(mergeLines([left, right, middle] as any).map(feature => feature.lines)).toEqual([
            [[new Point(0, 0), new Point(1, 0), new Point(2, 0), new Point(3, 0)], [new Point(10, 0), new Point(11, 0)]],
            [[new Point(30, 0), new Point(31, 0)]],
            [[new Point(20, 0), new Point(21, 0)]]
        ]);
    });

    test('mergeLines leaves a multipart feature labelled along its own lines when nothing joins it', () => {
        const feature = {text: 'a', geometry: [[new Point(0, 0), new Point(1, 0)], [new Point(1, 0), new Point(2, 0)]]};

        const merged = mergeLines([feature] as any);

        expect(merged).toEqual([feature]);
        expect(merged[0]).toBe(feature);
        expect(merged[0].lines).toEqual([[new Point(0, 0), new Point(1, 0)], [new Point(1, 0), new Point(2, 0)]]);
    });

    test('mergeLines evaluates within against the whole feature after its first line is joined onto another', () => {
        const before = {text: 'Road', type: 'LineString', properties: {}, geometry: [[new Point(5900, 4096), new Point(6000, 4096)]]};
        const outside = [new Point(6000, 4096), new Point(6100, 4096)];
        const inside = [new Point(4000, 4096), new Point(4100, 4096)];
        const feature = {text: 'Road', type: 'LineString', properties: {}, geometry: [outside, inside]};
        const within = createExpression(['within', {
            type: 'Polygon',
            coordinates: [[[-10, -10], [10, -10], [10, 10], [-10, 10], [-10, -10]]]
        }], 'layers[0].paint.text-color[1]');
        if (within.result !== 'success') throw new Error('Invalid within expression');

        const merged = mergeLines([before, feature] as any);

        expect(merged[1].lines).toEqual([inside]);
        expect(within.value.evaluate({zoom: 0}, merged[1], {}, new CanonicalTileID(0, 0, 0))).toBe(false);
    });
});
