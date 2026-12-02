import {describe, test, expect} from 'vitest';
import {mergeLines} from './merge_lines.ts';
import Point from '@mapbox/point-geometry';

function linePoints(...xs: number[]): Point[] {
    return xs.map(x => new Point(x, 0));
}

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
            mergeLines(makeFeatures([['a', 0, 1, 2], ['b', 4, 5, 6], ['a', 8, 9], ['a', 2, 3, 4], ['a', 6, 7, 8], ['a', 5, 6]]))
        ).toEqual(makeFeatures([['a', 0, 1, 2, 3, 4], ['b', 4, 5, 6], ['a', 5, 6, 7, 8, 9]]));
    });

    test('mergeLines handles merge from both ends', () => {
        expect(mergeLines(makeFeatures([['a', 0, 1, 2], ['a', 4, 5, 6], ['a', 2, 3, 4]]))).toEqual(makeFeatures([['a', 0, 1, 2, 3, 4, 5, 6]]));
    });

    test('mergeLines handles circular lines', () => {
        expect(mergeLines(makeFeatures([['a', 0, 1, 2], ['a', 2, 3, 4], ['a', 4, 0]]))).toEqual(makeFeatures([['a', 0, 1, 2, 3, 4, 0]]));
    });

    test('mergeLines merges a chain arriving in order', () => {
        expect(
            mergeLines(makeFeatures([['a', 0, 1], ['a', 1, 2], ['a', 2, 3], ['a', 3, 4], ['a', 4, 5]]))
        ).toEqual(makeFeatures([['a', 0, 1, 2, 3, 4, 5]]));
    });

    test('mergeLines merges a chain arriving in reverse order', () => {
        expect(
            mergeLines(makeFeatures([['a', 4, 5], ['a', 3, 4], ['a', 2, 3], ['a', 1, 2], ['a', 0, 1]]))
        ).toEqual(makeFeatures([['a', 0, 1, 2, 3, 4, 5]]));
    });

    test('mergeLines merges a chain that arrives interleaved', () => {
        expect(
            mergeLines(makeFeatures([['a', 0, 1], ['a', 2, 3], ['a', 4, 5], ['a', 1, 2], ['a', 3, 4]]))
        ).toEqual(makeFeatures([['a', 0, 1, 2, 3, 4, 5]]));
    });

    test('mergeLines leaves a feature with no geometry alone', () => {
        const feature = {text: null, geometry: []};
        expect(mergeLines([feature] as any)).toEqual([feature]);
        expect(feature.geometry).toEqual([]);
    });

    test('mergeLines keeps remaining lines of an appended multipart feature', () => {
        const first = {text: 'a', id: 1, geometry: [linePoints(0, 1), linePoints(10, 11)]};
        const second = {text: 'a', id: 2, geometry: [linePoints(1, 2), linePoints(20, 21)]};
        expect(mergeLines([first, second] as any)).toEqual([
            {text: 'a', id: 1, geometry: [linePoints(0, 1, 2), linePoints(10, 11)]},
            {text: 'a', id: 2, geometry: [linePoints(20, 21)]}
        ]);
    });

    test('mergeLines keeps remaining lines of a prepended multipart feature', () => {
        const first = {text: 'a', id: 1, geometry: [linePoints(1, 2), linePoints(10, 11)]};
        const second = {text: 'a', id: 2, geometry: [linePoints(0, 1), linePoints(20, 21)]};
        expect(mergeLines([first, second] as any)).toEqual([
            {text: 'a', id: 1, geometry: [linePoints(0, 1, 2), linePoints(10, 11)]},
            {text: 'a', id: 2, geometry: [linePoints(20, 21)]}
        ]);
    });

    test('mergeLines keeps remaining lines when merging from both ends', () => {
        const left = {text: 'a', id: 1, geometry: [linePoints(0, 1), linePoints(10, 11)]};
        const right = {text: 'a', id: 2, geometry: [linePoints(2, 3), linePoints(20, 21)]};
        const middle = {text: 'a', id: 3, geometry: [linePoints(1, 2), linePoints(30, 31)]};
        expect(mergeLines([left, right, middle] as any)).toEqual([
            {text: 'a', id: 1, geometry: [linePoints(0, 1, 2, 3), linePoints(10, 11)]},
            {text: 'a', id: 3, geometry: [linePoints(30, 31)]},
            {text: 'a', id: 2, geometry: [linePoints(20, 21)]}
        ]);
    });

    test('mergeLines merges lines other than the first', () => {
        const first = {text: 'a', id: 1, geometry: [linePoints(0, 1), linePoints(10, 11)]};
        const second = {text: 'a', id: 2, geometry: [linePoints(11, 12), linePoints(20, 21)]};
        expect(mergeLines([first, second] as any)).toEqual([
            {text: 'a', id: 1, geometry: [linePoints(0, 1), linePoints(10, 11, 12)]},
            {text: 'a', id: 2, geometry: [linePoints(20, 21)]}
        ]);
    });

    test('mergeLines merges lines within a feature', () => {
        const feature = {text: 'a', id: 1, geometry: [linePoints(0, 1), linePoints(2, 3), linePoints(1, 2)]};
        expect(mergeLines([feature] as any)).toEqual([
            {text: 'a', id: 1, geometry: [linePoints(0, 1, 2, 3)]}
        ]);
    });
});
