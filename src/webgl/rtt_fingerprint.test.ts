import {describe, test, expect} from 'vitest';
import {RTTFingerprint} from './rtt_fingerprint.ts';
import {OverscaledTileID} from '../tile/tile_id.ts';

describe('RTTFingerprint', () => {
    const a = new OverscaledTileID(3, 0, 2, 1, 2);
    const b = new OverscaledTileID(3, 0, 2, 2, 2);
    const layers = 'water,roads';

    test('no difference for the same tiles, revision, zoom and layers, in any tile order', () => {
        const fingerprint = new RTTFingerprint({base: [a, b]}, {base: 0}, 10, layers);

        expect(fingerprint.difference(new RTTFingerprint({base: [b, a]}, {base: 0}, 10, layers))).toBe('none');
    });

    test('a zoom change with the same layers is a zoom difference', () => {
        const fingerprint = new RTTFingerprint({base: [a, b]}, {base: 0}, 10, layers);

        expect(fingerprint.difference(new RTTFingerprint({base: [a, b]}, {base: 0}, 11, layers))).toBe('zoom');
    });

    test('other source tiles are a source tile difference', () => {
        const fingerprint = new RTTFingerprint({base: [a, b]}, {base: 0}, 10, layers);

        expect(fingerprint.difference(new RTTFingerprint({base: [a]}, {base: 0}, 10, layers))).toBe('sourceTiles');
    });

    test('a zoom change that changes the visible layers is a visible layer difference', () => {
        const fingerprint = new RTTFingerprint({base: [a, b]}, {base: 0}, 10, layers);

        expect(fingerprint.difference(new RTTFingerprint({base: [a, b]}, {base: 0}, 11, 'water'))).toBe('visibleLayers');
    });

    test('a revision change outranks every other difference, and a missing fingerprint counts as one', () => {
        const fingerprint = new RTTFingerprint({base: [a, b]}, {base: 0}, 10, layers);

        expect(fingerprint.difference(new RTTFingerprint({base: [a]}, {base: 1}, 11, 'water'))).toBe('revision');
        expect(fingerprint.difference(undefined)).toBe('revision');
    });

    test('compares each source in a multi-source stack', () => {
        const fingerprint = new RTTFingerprint({base: [a], overlay: [b]}, {base: 0, overlay: 0}, 10, layers);

        expect(fingerprint.difference(new RTTFingerprint({overlay: [b], base: [a]}, {overlay: 0, base: 0}, 10, layers))).toBe('none');
        expect(fingerprint.difference(new RTTFingerprint({base: [a], overlay: [a]}, {base: 0, overlay: 0}, 10, layers))).toBe('sourceTiles');
        expect(fingerprint.difference(new RTTFingerprint({base: [a], overlay: [b]}, {base: 0, overlay: 1}, 10, layers))).toBe('revision');
        expect(fingerprint.difference(new RTTFingerprint({base: [a]}, {base: 0}, 10, 'water'))).toBe('visibleLayers');
    });

    test('fromStack builds a fingerprint for one tile from the stack sources', () => {
        const stack = {layerIds: layers.split(','), sources: ['base', 'overlay'], revisions: {base: 0, overlay: 1}};
        const coordsAscending = {
            base: {'tile-1': [a], 'tile-2': [b]},
            overlay: {'tile-2': [b]},
            unused: {'tile-1': [b]}
        };

        const fingerprint = RTTFingerprint.fromStack(stack, 'tile-1', coordsAscending, 10);

        expect(fingerprint.difference(new RTTFingerprint({base: [a]}, {base: 0, overlay: 1}, 10, layers))).toBe('none');
    });
});
