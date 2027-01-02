import {describe, test, expect} from 'vitest';
import {Formatted, FormattedSection} from '@maplibre/maplibre-gl-style-spec';
import {TaggedString, type TextSectionOptions} from './tagged_string.ts';

import type {StyleGlyph} from '../style/style_glyph.ts';

describe('TaggedString', () => {
    const textSection = {
        scale: 1,
        verticalAlign: 'bottom',
        fontStack: 'Test',
    } as TextSectionOptions;

    describe('sectionIndex', () => {
        test('keeps the following section aligned when a letter and its accent are in different sections', () => {
            const formatted = new Formatted([
                new FormattedSection('a', null, 1, null, null, null),
                new FormattedSection('\u0301', null, 0.5, null, null, null),
                new FormattedSection('b', null, 2, null, null, null),
            ]);

            const tagged = TaggedString.fromFeature(formatted, 'Test', false);

            expect(tagged.graphemes()).toEqual(['a\u0301', 'b']);
            expect(tagged.sectionIndex).toEqual([0, 2]);
        });
    });

    describe('sections that split a letter', () => {
        test('joins a vowel sign to the letter before it, which belongs to its first section', () => {
            const formatted = new Formatted([
                new FormattedSection('ஸ்ர', null, null, null, null, null),
                new FormattedSection('ீரங்கம்', null, null, null, null, null),
            ]);
            const tagged = TaggedString.fromFeature(formatted, 'Test', false);
            expect(tagged.graphemes()).toEqual(['ஸ்ரீ', 'ர', 'ங்', 'க', 'ம்']);
            expect(tagged.sectionIndex).toEqual([0, 1, 1, 1, 1]);
        });
    });

    describe('length', () => {
        test('counts a surrogate pair as a single character', () => {
            const tagged = new TaggedString('茹𦨭');
            expect(tagged.length()).toBe(2);
        });
    });

    describe('verticalizePunctuation', () => {
        test('preserves spacing marks and section ownership when later sections need segmentation', () => {
            const formatted = new Formatted([
                new FormattedSection('လား', null, 1, 'Burmese', null, null),
                new FormattedSection('、a\u0301', null, 2, 'Other', null, null)
            ]);
            const tagged = TaggedString.fromFeature(formatted, 'Test', false);
            const glyphMap = {
                Burmese: {default: {}, vertical: {'လ': {id: 0x101C} as StyleGlyph}},
                Other: {default: {}, vertical: {'、': {id: 0x3001} as StyleGlyph}}
            };

            tagged.verticalizePunctuation(glyphMap);

            expect(tagged.text).toBe('လား、a\u0301');
            expect(tagged.graphemes()).toEqual(['လ', 'ာ', 'း', '、', 'a\u0301']);
            expect(tagged.sectionIndex).toEqual([0, 0, 0, 1, 1]);
        });
    });

    describe('hasZeroWidthSpaces', () => {
        test('detects a zero width space', () => {
            const tagged = new TaggedString('三三\u200b三三\u200b三三\u200b三三三三三三\u200b三三');
            expect(tagged.hasZeroWidthSpaces()).toBeTruthy();
        });
    });

    describe('trim', () => {
        test('turns a whitespace-only string into the empty string', () => {
            const tagged = new TaggedString('  \t    \v ', [textSection], Array(9).fill(0));
            tagged.trim();
            expect(tagged.text).toBe('');
            expect(tagged.sectionIndex).toHaveLength(0);
        });

        test('trims whitespace around a surrogate pair', () => {
            const tagged = new TaggedString(' 茹𦨭 ', [textSection], Array(4).fill(0));
            tagged.trim();
            expect(tagged.text).toBe('茹𦨭');
            expect(tagged.sectionIndex).toHaveLength(2);
        });

        test('counts a CRLF as the single grapheme cluster it is, so the sections stay level with the text', () => {
            const tagged = new TaggedString('\r\nabc\r\n', [textSection], Array(5).fill(0));
            tagged.trim();
            expect(tagged.text).toBe('abc');
            expect(tagged.sectionIndex).toHaveLength(tagged.length());
        });
    });

    describe('substring', () => {
        test('avoids splitting a surrogate pair', () => {
            const tagged = new TaggedString('𰻞𰻞麵𪚥𪚥', [textSection], Array(5).fill(0));
            expect(tagged.substring(0, 1).text).toBe('𰻞');
            expect(tagged.substring(0, 1).sectionIndex).toEqual([0]);
            expect(tagged.substring(0, 2).text).toBe('𰻞𰻞');
            expect(tagged.substring(0, 2).sectionIndex).toEqual([0, 0]);
            expect(tagged.substring(1, 2).text).toBe('𰻞');
            expect(tagged.substring(1, 2).sectionIndex).toEqual([0]);
            expect(tagged.substring(1, 3).text).toBe('𰻞麵');
            expect(tagged.substring(1, 3).sectionIndex).toEqual([0, 0]);
            expect(tagged.substring(2, 5).text).toBe('麵𪚥𪚥');
            expect(tagged.substring(2, 5).sectionIndex).toEqual([0, 0, 0]);
        });
    });

    describe('codeUnitIndex', () => {
        test('splits surrogate pairs', () => {
            const tagged = new TaggedString('𰻞𰻞麵𪚥𪚥');
            expect(tagged.toCodeUnitIndex(0)).toBe(0);
            expect(tagged.toCodeUnitIndex(1)).toBe(2);
            expect(tagged.toCodeUnitIndex(2)).toBe(4);
            expect(tagged.toCodeUnitIndex(3)).toBe(5);
            expect(tagged.toCodeUnitIndex(4)).toBe(7);
            expect(tagged.toCodeUnitIndex(5)).toBe(9);
        });
    });

    describe('determineLineBreaks', () => {
        const metrics = {
            width: 22,
            height: 18,
            left: 0,
            top: -8,
            advance: 22,
        };
        const rect = {
            x: 0,
            y: 0,
            w: 32,
            h: 32,
        };
        const glyphs = {
            'Test': {
                default: {
                    'a': {id: 0x61, metrics, rect},
                    'b': {id: 0x62, metrics, rect},
                    'c': {id: 0x63, metrics, rect},
                    ' ': {id: 0x20, metrics: {...metrics, advance: 7}, rect},
                    '\u9EB5': {id: 0x9EB5, metrics, rect},
                    '\u{30EDE}': {id: 0x30EDE, metrics, rect},
                } as unknown as Record<string, StyleGlyph>
            },
        };
        const textSection = {
            scale: 1,
            verticalAlign: 'bottom',
            fontStack: 'Test',
        } as TextSectionOptions;

        test('keeps alphabetic characters together', () => {
            const tagged = new TaggedString('abc', [textSection], Array(3).fill(0));
            expect(tagged.determineLineBreaks(0, 300, glyphs, {}, 30)).toEqual([3]);
        });

        test('keeps ideographic characters together', () => {
            const tagged = new TaggedString('𰻞𰻞麵', [textSection], Array(3).fill(0));
            expect(tagged.determineLineBreaks(0, 300, glyphs, {}, 30)).toEqual([3]);
        });

        test('breaks lines even when negative spacing shrinks the text below the max width', () => {
            const spacingNarrowerThanGlyphs = -14;
            const tagged = new TaggedString('a b', [textSection], Array(3).fill(0));
            expect(tagged.determineLineBreaks(spacingNarrowerThanGlyphs, 300, glyphs, {}, 30)).toEqual([2, 3]);
        });
    });
});
