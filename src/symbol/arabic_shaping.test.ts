import {describe, expect, test} from 'vitest';
import {applyArabicShaping, presentationFormSource} from './arabic_shaping.ts';
import {LIGATURES, PRESENTATION_FORMS} from '../util/unicode_properties.g.ts';

/** Spells out a result as code points, so a failure says which shape came back rather than showing look-alike glyphs. */
function codePoints(text: string): string[] {
    return [...text].map(character => character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0'));
}

const BEH = 'ب';
const LAM = 'ل';
const ALEF = 'ا';
const HAMZA = 'ء';
const FATHA = 'َ';
const DAMMATAN = 'ٌ';
const ZWNJ = '‌';

describe('applyArabicShaping', () => {
    test('leaves text with no Arabic in it alone', () => {
        expect(applyArabicShaping('hello world')).toBe('hello world');
        expect(applyArabicShaping('שלום')).toBe('שלום');
        expect(applyArabicShaping('')).toBe('');
    });

    test('writes a lone letter in the shape it takes standing by itself', () => {
        expect(codePoints(applyArabicShaping(BEH))).toEqual(['FE8F']);
    });

    test('opens, continues and closes a word as the letters reach each other', () => {
        expect(codePoints(applyArabicShaping(BEH + BEH + BEH))).toEqual(['FE91', 'FE92', 'FE90']);
    });

    test('stops joining at a letter that only reaches backwards', () => {
        expect(codePoints(applyArabicShaping(BEH + ALEF + BEH))).toEqual(['FE91', 'FE8E', 'FE8F']);
    });

    test('leaves a letter that never joins as it was written', () => {
        expect(codePoints(applyArabicShaping(BEH + HAMZA + BEH))).toEqual(['FE8F', '0621', 'FE8F']);
    });

    test('writes lam followed by alef as the single character the pair is written as', () => {
        expect(codePoints(applyArabicShaping(LAM + ALEF))).toEqual(['FEFB']);
        expect(codePoints(applyArabicShaping(BEH + LAM + ALEF))).toEqual(['FE91', 'FEFC']);
    });

    test('joins across a vowel point, and gives the point the shape it takes over the letter', () => {
        expect(codePoints(applyArabicShaping(BEH + FATHA + BEH))).toEqual(['FE91', 'FE77', 'FE90']);
        expect(codePoints(applyArabicShaping(BEH + FATHA))).toEqual(['FE8F', 'FE76']);
    });

    test('falls back to the one shape a vowel point has where it has no other', () => {
        expect(codePoints(applyArabicShaping(BEH + DAMMATAN + BEH))).toEqual(['FE91', 'FE72', 'FE90']);
    });

    test('stops joining at a zero width non-joiner, which is there to say so', () => {
        expect(codePoints(applyArabicShaping(BEH + ZWNJ + BEH))).toEqual(['FE8F', '200C', 'FE8F']);
    });

    test('shapes the Arabic in a sentence and leaves the rest of it alone', () => {
        expect(applyArabicShaping('hello مرحبا 123')).toBe('hello ﻣﺮﺣﺒﺎ 123');
    });
});

describe('presentationFormSource', () => {
    const ZWJ = '\u200d';
    const text = (codePoint: number) => presentationFormSource(String.fromCodePoint(codePoint))?.text;

    test('spells a form as its letter, joined on the sides the form joins', () => {
        expect(text(0xFE8F)).toBe(BEH);
        expect(text(0xFE90)).toBe(ZWJ + BEH);
        expect(text(0xFE91)).toBe(BEH + ZWJ);
        expect(text(0xFE92)).toBe(ZWJ + BEH + ZWJ);
        expect(presentationFormSource('\uFE92').codePoint).toBe(0x0628);
    });

    test('spells a lam-alef ligature as the two letters', () => {
        expect(text(0xFEFB)).toBe(LAM + ALEF);
        expect(text(0xFEFC)).toBe(ZWJ + LAM + ALEF);
        expect(presentationFormSource('\uFEFC').codePoint).toBe(0x0644);
    });

    test('returns null for a code point that is not the presentation form of a letter', () => {
        expect(presentationFormSource(BEH)).toBeNull();
        expect(presentationFormSource('A')).toBeNull();
        expect(presentationFormSource('\uFE76')).toBeNull();
        expect(presentationFormSource('\uFE77')).toBeNull();
    });

    test('keeps the rest of a grapheme with the letter, ahead of a joiner after it', () => {
        expect(presentationFormSource('\uFE91\u0654').text).toBe(`${BEH}\u0654${ZWJ}`);
        expect(presentationFormSource('\uFBFD\u200C').text).toBe(`${ZWJ}\u06CC\u200C`);
        expect(presentationFormSource('\uFEFC\u064B').text).toBe(`${ZWJ}${LAM}${ALEF}\u064B`);
    });

    const isPoint = (codePoint: number) => /\p{M}/u.test(String.fromCodePoint(codePoint));
    const forms = [
        ...Object.entries(PRESENTATION_FORMS).filter(([base]) => !isPoint(Number(base))).flatMap(([, shapes]) => shapes),
        ...Object.values(LIGATURES).flat()
    ].filter(form => form !== 0);

    test('every form is spelled with the characters Unicode decomposes it into', () => {
        for (const form of forms) {
            expect(codePoints(text(form).replaceAll(ZWJ, '').normalize('NFKD'))).toEqual(codePoints(String.fromCodePoint(form).normalize('NFKD')));
        }
    });

    test('shaping the spelling of every form gives back that form', () => {
        for (const form of forms) {
            const source = presentationFormSource(String.fromCodePoint(form));
            const shaped = applyArabicShaping(source.text).replaceAll(ZWJ, '');
            // A letter that never takes another shape, such as hamza, is left as written.
            expect(codePoints(shaped)).toEqual(codePoints(shaped === source.text ? HAMZA : String.fromCodePoint(form)));
        }
    });
});
