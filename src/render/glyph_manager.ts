import {FontFaceManager, type FontFeature} from './font_face_manager.ts';
import TinySDF, {type TinySDFOptions} from '@mapbox/tiny-sdf';
import {codePointIsInComplexShapingScript, codePointUsesLocalIdeographFontFamily} from '../util/unicode_properties.g.ts';
import {isCluster} from '../util/graphemes.ts';
import {presentationFormSource, type PresentationFormSource} from '../symbol/arabic_shaping.ts';
import {AlphaImage} from '../util/image.ts';
import {ensureError, warnOnce} from '../util/util.ts';
import {getArrayBuffer} from '../util/ajax.ts';
import {parseGlyphPbf} from '../style/parse_glyph_pbf.ts';

import type {GlyphMap, GlyphRequests, StyleGlyph} from '../style/style_glyph.ts';
import type {RequestManager} from '../util/request_manager.ts';
import type {FontFacesSpecification} from '@maplibre/maplibre-gl-style-spec';

type Entry = {
    /**
     * The glyphs requested so far, keyed by variant and grapheme cluster.
     * `null` means the requested glyph is unavailable.
     */
    glyphs: Record<string, Record<string, StyleGlyph | null>>;
    /** The PBF ranges downloaded or being downloaded, keyed by range number. */
    requests: Record<number, Promise<Record<number, StyleGlyph | null>>>;
    tinySDF?: Promise<Rasterizer>;
    ideographTinySDF?: Promise<Rasterizer>;
    /**
     * One TinySDF per `font-faces` file this stack draws with, keyed by the file's CSS family.
     */
    fontFaceTinySDFs?: Record<string, Promise<Rasterizer>>;
    /**
     * One TinySDF per font selection used to draw whole grapheme clusters, which need a wider canvas
     * to fit in than a single codepoint does.
     */
    clusterTinySDFs?: Record<string, Promise<Rasterizer>>;
};

/** A requested glyph with its lookup keys; `null` means unavailable. */
type GlyphResult = {
    stack: string;
    id: string;
    variant: string;
    glyph: StyleGlyph | null;
};

/**
 * The final CSS fallback for locally generated glyphs.
 */
const defaultGenericFontFamily = 'sans-serif';

/**
 * Scale factor for client-generated glyphs.
 *
 * Client-generated glyphs are rendered at 2× because CJK glyphs are more detailed than others.
 */
const textureScale = 2;

/**
 * TinySDF's "top" is the distance from the alphabetic baseline to the top of the glyph.
 * Server-generated fonts specify "top" relative to an origin above the em box (the origin
 * comes from FreeType, but I'm unclear on exactly how it's derived)
 * ref: https://github.com/mapbox/sdf-glyph-foundry
 *
 * Server fonts don't yet include baseline information, so we can't line up exactly with them
 * (and they don't line up with each other)
 * ref: https://github.com/mapbox/node-fontnik/pull/160
 *
 * To approximately align TinySDF glyphs with server-provided glyphs, we use this baseline adjustment
 * factor calibrated to be in between DIN Pro and Arial Unicode (but closer to Arial Unicode)
 */
const topAdjustment = 27.5;

const leftAdjustment = 0.5;

/**
 * The rasterizer, as it really is. TinySDF carries the `buffer` it was built with, which the canvas
 * has to be widened through, and the `ctx` it draws with, which Arabic is drawn right to left on.
 * Its type declaration leaves both out. A test's stand-in may have no `ctx`.
 */
export type Rasterizer = TinySDF & {buffer: number; ctx?: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D};

function drawRightToLeft(tinySDF: Rasterizer, text: string): ReturnType<TinySDF['draw']> {
    const ctx = tinySDF.ctx;
    const direction = ctx?.direction;
    if (ctx) ctx.direction = 'rtl';
    try {
        return tinySDF.draw(text);
    } finally {
        if (ctx) ctx.direction = direction;
    }
}

/**
 * Builds the thing that rasterizes a glyph. Taken as a dependency so that a test can stand in for
 * the canvas it would otherwise need to draw on.
 *
 * @param options - what to draw with, whose `buffer` sizes the canvas
 * @param padding - the room to leave around each glyph in the bitmap, which is not that buffer
 */
export type CreateRasterizer = (options: TinySDFOptions, padding: number) => Rasterizer;

const defaultCreateRasterizer: CreateRasterizer = (options, padding) => {
    const tinySDF = new TinySDF(options) as Rasterizer;
    tinySDF.buffer = padding;
    return tinySDF;
};

/**
 * How wide a grapheme cluster may be drawn, in multiples of the font size.
 *
 * TinySDF sizes its canvas for a single character and cuts off the rest, but a cluster is a whole
 * syllable: Burmese `လား` is nearly twice the font size. Three ems fits the ones that occur.
 */
const clusterEmsWide = 3;

/**
 * The OpenType feature each alternate variant is drawn with. A variant is `null` where the font has
 * no distinct alternate, so that layout can fall back to rotation or a compatibility character.
 */
const variantFeatures: Record<string, FontFeature> = {
    vertical: 'vert'
};

/** Whether two glyphs have identical bitmaps and metrics. */
function glyphsEqual(a: StyleGlyph, b: StyleGlyph): boolean {
    return a.bitmap.width === b.bitmap.width && a.bitmap.height === b.bitmap.height &&
        a.metrics.width === b.metrics.width && a.metrics.height === b.metrics.height &&
        a.metrics.left === b.metrics.left && a.metrics.top === b.metrics.top &&
        a.metrics.advance === b.metrics.advance &&
        a.bitmap.data.every((value, index) => value === b.bitmap.data[index]);
}

export class GlyphManager {
    requestManager: RequestManager;
    localIdeographFontFamily: string | false;
    entries: Record<string, Entry>;
    url: string;
    lang?: string;
    fontFaceManager: FontFaceManager;
    createRasterizer: CreateRasterizer;
    /** Default glyphs shared by requests and alternate comparisons, keyed by rasterizer. */
    rasterizedGlyphs: WeakMap<Rasterizer, Record<string, StyleGlyph>> = new WeakMap();

    constructor(
        requestManager: RequestManager,
        localIdeographFontFamily?: string | false,
        lang?: string,
        createRasterizer: CreateRasterizer = defaultCreateRasterizer
    ) {
        this.requestManager = requestManager;
        this.localIdeographFontFamily = localIdeographFontFamily;
        this.entries = {};
        this.lang = lang;
        this.fontFaceManager = new FontFaceManager(requestManager);
        this.createRasterizer = createRasterizer;
    }

    setURL(url?: string | null): void {
        this.url = url;
    }

    /**
     * Replaces the font files the style declares in its `font-faces` property, dropping every glyph
     * drawn with the previous ones.
     */
    setFontFaces(fontFaces?: FontFacesSpecification | null): void {
        this.fontFaceManager.setFontFaces(fontFaces);
        this.entries = {};
    }

    async getGlyphs(glyphs: GlyphRequests): Promise<GlyphMap> {
        const glyphsPromises: Array<Promise<GlyphResult>> = [];
        const hasFontFaces = this.fontFaceManager.hasFontFaces();

        for (const stack in glyphs) {
            for (const variant in glyphs[stack]) {
                if (variantFeatures[variant] && !hasFontFaces) continue;
                for (const id of glyphs[stack][variant]) {
                    glyphsPromises.push(this._getAndCacheGlyphsPromise(stack, id, variant));
                }
            }
        }

        const updatedGlyphs = await Promise.all(glyphsPromises);

        const result: GlyphMap = {};

        for (const {stack, id, variant, glyph} of updatedGlyphs) {
            result[stack] ||= {};
            result[stack][variant] ||= {};
            // Clone the glyph so that our own copy of its ArrayBuffer doesn't get transferred.
            result[stack][variant][id] = glyph && {
                id: glyph.id,
                bitmap: glyph.bitmap.clone(),
                metrics: glyph.metrics
            };
        }

        return result;
    }

    /**
     * Gets one glyph, asked for by grapheme cluster so that a letter and its marks are drawn as the
     * one shape they are written as.
     *
     * A cluster is drawn from a font rather than fetched, because a glyphs URL serves codepoints and
     * has no way to serve the one shape they are written as. A file the style pinned with
     * `font-faces` draws it where one covers it, and the local fonts otherwise. For a single
     * codepoint a declared file still wins over the glyphs URL and the local fallbacks.
     *
     * Lone letters of scripts that form clusters are drawn locally too, so a word isn't split across
     * two fonts.
     *
     * Other variants use only declared font files and variantFeatures; unknown ones return `null`.
     */
    async _getAndCacheGlyphsPromise(stack: string, id: string, variant: string): Promise<GlyphResult> {
        // Create an entry for this fontstack if it doesn’t already exist.
        this.entries[stack] ??= {glyphs: {default: {}}, requests: {}};
        const entry = this.entries[stack];
        const glyphs = (entry.glyphs[variant] ||= {});

        // Try to get the glyph from the cache of client-side glyphs.
        let glyph = glyphs[id];
        if (glyph !== undefined) {
            return {stack, id, variant, glyph};
        }

        if (variant !== 'default') {
            const feature = variantFeatures[variant];
            glyph = feature ? await this._drawAlternateGlyph(entry, stack, id, feature) : null;
            glyphs[id] = glyph;
            return {stack, id, variant, glyph};
        }

        const codePoint = id.codePointAt(0);
        let fontFaceFamily: string | null = null;
        let form: PresentationFormSource | null = null;
        if (this.fontFaceManager.hasFontFaces()) {
            // An Arabic presentation form is drawn from the letters it stands for, in the face
            // declared for them, or else as itself in a face declared for the form.
            form = presentationFormSource(id);
            fontFaceFamily = form ? await this.fontFaceManager.getFontFamily(stack, form.codePoint, 'normal') : null;
            if (!fontFaceFamily) {
                form = null;
                fontFaceFamily = await this.fontFaceManager.getFontFamily(stack, codePoint, 'normal');
            }
        }

        if (fontFaceFamily) {
            glyph = await this._drawGlyph(entry, stack, id, fontFaceFamily, form?.text);
            glyphs[id] = glyph;
            return {stack, id, variant, glyph};
        }

        // If the style hasn’t opted into server-side fonts, this codepoint is CJK or in a script that
        // forms clusters, or this is a cluster that a codepoint-keyed glyphs URL cannot serve, draw the
        // glyph locally and cache it.
        if (!this.url || isCluster(id) || this._charUsesLocalIdeographFontFamily(codePoint) ||
            codePointIsInComplexShapingScript(codePoint)) {
            glyph = await this._drawGlyph(entry, stack, id);
            glyphs[id] = glyph;
            return {stack, id, variant, glyph};
        }

        return {...await this._downloadAndCacheRangePromise(stack, id), variant};
    }

    /**
     * Draws a font's glyph with `feature` enabled and compares it with its default glyph.
     * Returns the alternate, or `null` if it is missing, empty, identical, or its font was replaced.
     */
    async _drawAlternateGlyph(entry: Entry, stack: string, id: string, feature: FontFeature): Promise<StyleGlyph | null> {
        const alternateTinySDF = await this._getFontFaceTinySDF(entry, stack, id, feature);
        if (!alternateTinySDF || this.entries[stack] !== entry) return null;

        const char = alternateTinySDF.draw(id);
        if (!char.glyphWidth || !char.glyphHeight) return null;

        const defaultTinySDF = await this._getFontFaceTinySDF(entry, stack, id, 'normal');
        if (!defaultTinySDF || this.entries[stack] !== entry) return null;

        const glyph = this._createGlyph(id, char);
        const original = this._getRasterizedGlyph(defaultTinySDF, id);
        return glyphsEqual(original, glyph) ? null : glyph;
    }

    /**
     * Gets a glyph from the server-side cache, downloading the PBF range it falls in if need be.
     *
     * Only reached for a single codepoint. What comes back is keyed by codepoint, as the file is,
     * and is cached by cluster -- which for one codepoint is the character itself. Only the
     * requested glyph is cached, because the rest of the range may be covered by a declared font.
     */
    async _downloadAndCacheRangePromise(stack: string, id: string): Promise<{stack: string; id: string; glyph: StyleGlyph}> {
        const codePoint = id.codePointAt(0);
        const entry = this.entries[stack];
        const range = Math.floor(codePoint / 256);

        // Start downloading this range unless we’re currently downloading it.
        entry.requests[range] ||= this._loadGlyphRange(stack, range);

        try {
            const response = await entry.requests[range];
            const glyph = response[codePoint] || null;
            entry.glyphs.default[id] = glyph;
            return {stack, id, glyph};
        } catch (e) {
            // Fall back to drawing the glyph locally and caching it.
            const glyph = await this._drawGlyph(entry, stack, id);
            entry.glyphs.default[id] = glyph;
            this._warnOnMissingGlyphRange(glyph, range, codePoint, ensureError(e));
            return {stack, id, glyph};
        }
    }

    /**
     * Downloads one range of 256 codepoints from the glyphs URL and parses the glyphs out of it.
     */
    async _loadGlyphRange(fontstack: string, range: number): Promise<Record<number, StyleGlyph | null>> {
        const begin = range * 256;
        const end = begin + 255;

        const request = await this.requestManager.transformRequest(
            this.url.replace('{fontstack}', fontstack).replace('{range}', `${begin}-${end}`),
            'Glyphs'
        );

        const response = await getArrayBuffer(request, new AbortController());
        if (!response?.data) {
            throw new Error(`Could not load glyph range. range: ${range}, ${begin}-${end}`);
        }

        let parsedGlyphs: StyleGlyph[];
        try {
            parsedGlyphs = parseGlyphPbf(response.data);
        } catch (ex) {
            throw new Error(`Unable to parse the glyph range at ${request.url}, got error: ${ensureError(ex).message}`);
        }

        const glyphs = {};
        for (const glyph of parsedGlyphs) {
            glyphs[glyph.id] = glyph;
        }
        return glyphs;
    }

    _warnOnMissingGlyphRange(glyph: StyleGlyph, range: number, id: number, err: Error): void {
        const begin = range * 256;
        const end = begin + 255;
        const codePoint = id.toString(16).padStart(4, '0').toUpperCase();
        warnOnce(`Unable to load glyph range ${range}, ${begin}-${end}. Rendering codepoint U+${codePoint} locally instead. ${err}`);
    }

    /**
     * Returns whether the given codepoint should be rendered locally.
     */
    _charUsesLocalIdeographFontFamily(id: number): boolean {
        return !!this.localIdeographFontFamily && codePointUsesLocalIdeographFontFamily(id);
    }

    /**
     * Draws a glyph offscreen using TinySDF, created lazily. The whole cluster goes to TinySDF, which
     * is what lets the browser's text engine place a letter's marks on it.
     *
     * @param entry - cached glyphs and rasterizers for this font stack
     * @param stack - font stack used for local font fallback
     * @param id - grapheme cluster to rasterize
     * @param fontFaceFamily - the CSS family of the selected declared font, if any
     * @returns the rasterized glyph with metrics at the atlas's base resolution
     */
    async _drawGlyph(entry: Entry, stack: string, id: string, fontFaceFamily?: string, text: string = id): Promise<StyleGlyph> {
        const tinySDF = await this._getTinySDF(entry, stack, text, fontFaceFamily);
        return this._getRasterizedGlyph(tinySDF, id, text);
    }

    /**
     * Draws each default glyph once per rasterizer, including concurrent requests.
     *
     * @param id - the glyph, which it is cached and named by
     * @param text - what to draw for it, when that is not the glyph itself: the letters an Arabic
     * presentation form stands for, from {@link presentationFormSource}. Many fonts shape Arabic
     * with OpenType and leave the presentation forms out, or empty. Such text is drawn right to
     * left, without which a zero width joiner after a letter is not applied.
     */
    _getRasterizedGlyph(tinySDF: Rasterizer, id: string, text: string = id): StyleGlyph {
        let glyphs = this.rasterizedGlyphs.get(tinySDF);
        if (!glyphs) {
            glyphs = {};
            this.rasterizedGlyphs.set(tinySDF, glyphs);
        }
        glyphs[id] ??= this._createGlyph(id, text === id ? tinySDF.draw(id) : drawRightToLeft(tinySDF, text));
        return glyphs[id];
    }

    /** Converts a TinySDF bitmap and metrics to a style glyph. */
    _createGlyph(id: string, char: ReturnType<TinySDF['draw']>): StyleGlyph {
        // By definition, control characters are invisible and nonspacing.
        const isControl = /^\p{gc=Cf}+$/u.test(id);

        return {
            id: id.codePointAt(0),
            bitmap: new AlphaImage({width: char.width || 30 * textureScale, height: char.height || 30 * textureScale}, char.data),
            metrics: {
                width: isControl ? 0 : (char.glyphWidth / textureScale || 24),
                height: char.glyphHeight / textureScale || 24,
                left: (char.glyphLeft / textureScale + leftAdjustment) || 0,
                top: char.glyphTop / textureScale - topAdjustment || -8,
                advance: isControl ? 0 : (char.glyphAdvance / textureScale || 24),
                isDoubleResolution: true
            }
        };
    }

    /** Resolves a declared font and its rasterizer, skipping obsolete cache entries. */
    async _getFontFaceTinySDF(entry: Entry, stack: string, id: string, feature: FontFeature): Promise<Rasterizer | null> {
        if (this.entries[stack] !== entry) return null;

        const family = await this.fontFaceManager.getFontFamily(stack, id.codePointAt(0), feature);
        if (!family || this.entries[stack] !== entry) return null;

        return this._getTinySDF(entry, stack, id, family);
    }

    /**
     * Returns the TinySDF that draws this grapheme, created lazily. A stack keeps one per font
     * selection, so a fallback cannot bleed into the rest of the text, and one more per font file
     * for the clusters drawn from it, which need a wider canvas.
     *
     * A font file carries its own weight and style, so neither is sniffed out of the family name.
     * Without a matching font file, qualifying CJK text tries the layer's fonts, then
     * `localIdeographFontFamily`, then `sans-serif`.
     */
    _getTinySDF(entry: Entry, stack: string, id: string, fontFaceFamily?: string): Promise<Rasterizer> {
        const cluster = isCluster(id);

        if (fontFaceFamily) {
            const cache = cluster ? 'clusterTinySDFs' : 'fontFaceTinySDFs';

            entry[cache] ??= {};
            entry[cache][fontFaceFamily] ||= this._createTinySDF(fontFaceFamily, false, cluster ? clusterEmsWide : 1);
            return entry[cache][fontFaceFamily];
        }

        const usesLocalIdeographFontFamily = this._charUsesLocalIdeographFontFamily(id.codePointAt(0));
        const family = usesLocalIdeographFontFamily ? `${stack},${this.localIdeographFontFamily}` : stack;

        if (cluster) {
            entry.clusterTinySDFs ??= {};
            entry.clusterTinySDFs[family] ||= this._createTinySDF(family, true, clusterEmsWide);
            return entry.clusterTinySDFs[family];
        }

        const cache = usesLocalIdeographFontFamily ? 'ideographTinySDF' : 'tinySDF';
        entry[cache] ||= this._createTinySDF(family);
        return entry[cache];
    }

    /**
     * Builds the TinySDF that draws with a given font selection.
     *
     * TinySDF derives its canvas from `fontSize + buffer * 4`, so the buffer is the only way in to a
     * wider one. It also stands for the padding the atlas expects to be `GLYPH_PBF_BORDER`, so the
     * two are passed separately.
     *
     * @param emsWide - how wide the glyphs may be, in font sizes, before TinySDF cuts them off
     */
    async _createTinySDF(stack: String | false, sniffFontStyles: boolean = true, emsWide: number = 1): Promise<Rasterizer> {
        // Escape and quote the font family list for use in CSS.
        const fontFamilies = stack ? stack.split(',') : [];
        fontFamilies.push(defaultGenericFontFamily);
        const fontFamily = fontFamilies.map(fontName =>
            /[-\w]+/.test(fontName) ? fontName : `'${CSS.escape(fontName)}'`
        ).join(',');

        const fontSize = 24 * textureScale;
        const fontWeight = sniffFontStyles ? this._fontWeight(fontFamilies[0]) : undefined;
        const fontStyle = sniffFontStyles ? this._fontStyle(fontFamilies[0]) : 'normal';

        // Await web font load so TinySDF doesn't cache a fallback bitmap. See #7307.
        if (typeof document !== 'undefined' && document.fonts?.load) {
            try {
                await document.fonts.load(`${fontStyle} ${fontWeight || 'normal'} ${fontSize}px ${fontFamily}`);
            } catch (e) {
                warnOnce(`Failed to load font "${fontFamily}": ${ensureError(e).message}`);
            }
        }

        const padding = 3 * textureScale;
        return this.createRasterizer({
            fontSize,
            buffer: Math.max(padding, Math.ceil(fontSize * (emsWide - 1) / 4)),
            radius: 8 * textureScale,
            cutoff: 0.25,
            fontFamily,
            fontWeight,
            fontStyle,
            lang: this.lang
        }, padding);
    }

    /**
     * Sniffs the font style out of a font family name.
     */
    _fontStyle(fontFamily: string): string {
        if (/italic/i.test(fontFamily)) {
            return 'italic';
        } else if (/oblique/i.test(fontFamily)) {
            return 'oblique';
        }
        return 'normal';
    }

    /**
     * Sniffs the font weight out of a font family name.
     */
    _fontWeight(fontFamily: string): string {
        // Based on the OpenType specification
        // https://learn.microsoft.com/en-us/typography/opentype/spec/os2#usweightclass
        const weightsByName = {
            thin: 100, hairline: 100,
            'extra light': 200, 'ultra light': 200,
            light: 300,
            normal: 400, regular: 400,
            medium: 500,
            semibold: 600, demibold: 600,
            bold: 700,
            'extra bold': 800, 'ultra bold': 800,
            black: 900, heavy: 900,
            'extra black': 950, 'ultra black': 950
        };
        let match;
        for (const [name, weight] of Object.entries(weightsByName)) {
            if (new RegExp(`\\b${name}\\b`, 'i').test(fontFamily)) {
                match = `${weight}`;
            }
        }
        return match;
    }

    destroy(): void {
        for (const stack in this.entries) {
            const entry = this.entries[stack];
            entry.tinySDF = null;
            entry.ideographTinySDF = null;
            entry.fontFaceTinySDFs = {};
            entry.glyphs = {default: {}};
            entry.requests = {};
        }
        this.entries = {};
        this.fontFaceManager.destroy();
    }
}
