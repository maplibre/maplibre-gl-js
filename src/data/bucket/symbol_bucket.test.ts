import {describe, test, expect, vi, beforeAll, beforeEach} from 'vitest';
import Point from '@mapbox/point-geometry';
import {CollisionBoxArray} from '../../data/array_types.g.ts';
import {performSymbolLayout} from '../../symbol/symbol_layout.ts';
import {Placement} from '../../symbol/placement.ts';
import {CanonicalTileID, OverscaledTileID} from '../../tile/tile_id.ts';
import {Tile} from '../../tile/tile.ts';
import {CrossTileSymbolIndex} from '../../symbol/cross_tile_symbol_index.ts';
import {FeatureIndex} from '../../data/feature_index.ts';
import {createGlyphMap, createSymbolBucket, createSymbolIconBucket, createSymbolStyleLayer} from '../../../test/unit/lib/create_symbol_layer.ts';
import {RGBAImage} from '../../util/image.ts';
import {ImagePosition} from '../../render/image_atlas.ts';
import {SubdivisionGranularitySetting} from '../../render/subdivision_granularity_settings.ts';
import {createPopulateOptions, loadVectorTile} from '../../../test/unit/lib/tile.ts';
import {createTestCamera} from '../../util/test/util.ts';
import {SymbolBucket} from './symbol_bucket.ts';
import {SymbolBucketBuilder} from './symbol_bucket_builder.ts';
import {SymbolStyleLayer} from '../../style/style_layer/symbol_style_layer.ts';

import type {BucketParameters, IndexedFeature, PopulateParameters} from '../bucket.ts';
import type {StyleImage} from '../../style/style_image.ts';
import type {EvaluationParameters} from '../../style/evaluation_parameters.ts';
import type {SymbolLayerSpecification} from '@maplibre/maplibre-gl-style-spec';

const collisionBoxArray = new CollisionBoxArray();
const {projectedCamera} = createTestCamera({width: 100, height: 100});

const glyphsByCluster = createGlyphMap();

function bucketSetup(text = 'abcde') {
    return createSymbolBucket('test', 'Test', text, collisionBoxArray);
}

function createIndexedFeature(id: number, index: number, iconId: string): IndexedFeature {
    return {
        feature: {
            extent: 8192,
            type: 1,
            id,
            properties: {
                icon: iconId
            },
            loadGeometry() {
                return [[{x: 0, y: 0}]];
            }
        },
        id,
        index,
        sourceLayerIndex: 0
    } as any as IndexedFeature;
}

function glyphsRequestedFor(text: string, point: {x: number; y: number} = {x: 0, y: 0}): string[] {
    const bucket = createSymbolBucket('test', 'Test', text, collisionBoxArray);
    const options = createPopulateOptions([]);
    const feature = {
        extent: 8192,
        type: 1,
        id: 1,
        properties: {},
        loadGeometry: () => [[point]],
    };

    new SymbolBucketBuilder(bucket).populate(
        [{feature, id: 1, index: 0, sourceLayerIndex: 0} as unknown as IndexedFeature],
        options,
        new CanonicalTileID(0, 0, 0),
    );

    return Object.keys(options.glyphDependencies.Test?.default ?? {});
}

/**
 * Labels two lines that touch at (10, 0) with the same text, in a bucket shared by one layer per `textColors` entry.
 * @returns the ids of the features that kept a line to be labeled
 */
function labelTouchingLines(textColors: Array<SymbolLayerSpecification['paint']['text-color']>, properties: [Record<string, string>, Record<string, string>]): number[] {
    const layers = textColors.map((textColor, index) => {
        const layer = new SymbolStyleLayer({
            id: `layer-${index}`,
            type: 'symbol',
            source: 'source',
            layout: {'symbol-placement': 'line', 'text-font': ['Test'], 'text-field': 'abcde'},
            paint: {'text-color': textColor}
        }, {});
        layer.recalculate({zoom: 0, zoomHistory: {}} as EvaluationParameters, undefined);
        return layer;
    });
    const bucket = new SymbolBucket({overscaling: 1, zoom: 0, collisionBoxArray, layers} as BucketParameters<SymbolStyleLayer>);
    const lines = [[{x: 0, y: 0}, {x: 10, y: 0}], [{x: 10, y: 0}, {x: 20, y: 0}]];
    const features = lines.map((line, index) => ({
        feature: {extent: 8192, type: 2, id: index + 1, properties: properties[index], loadGeometry: () => [line]},
        id: index + 1,
        index,
        sourceLayerIndex: 0
    }) as any as IndexedFeature);

    new SymbolBucketBuilder(bucket).populate(features, createPopulateOptions([]), new CanonicalTileID(0, 0, 0));

    return bucket.features.map(({id}) => id as number);
}

describe('SymbolBucket', () => {
    let features: IndexedFeature[];
    beforeAll(() => {
        // Load point features from fixture tile.
        const sourceLayer = loadVectorTile().layers.place_label;
        features = [{feature: sourceLayer.feature(10)} as unknown as IndexedFeature];
    });
    test('SymbolBucket', () => {
        const bucketA = bucketSetup();
        const bucketB = bucketSetup();
        const options = createPopulateOptions([]);
        const placement = new Placement(projectedCamera, undefined, 0, true);
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        const crossTileSymbolIndex = new CrossTileSymbolIndex();

        // add feature from bucket A
        new SymbolBucketBuilder(bucketA).populate(features, options, undefined);
        performSymbolLayout(
            {
                bucket: bucketA,
                glyphMap: glyphsByCluster,
                glyphPositions: {},
                subdivisionGranularity: SubdivisionGranularitySetting.noSubdivision
            } as any);
        const tileA = new Tile(tileID, 512);
        tileA.latestFeatureIndex = new FeatureIndex(tileID);
        tileA.buckets = {test: bucketA};
        tileA.collisionBoxArray = collisionBoxArray;

        // add same feature from bucket B
        new SymbolBucketBuilder(bucketB).populate(features, options, undefined);
        performSymbolLayout({
            bucket: bucketB, glyphMap: glyphsByCluster, glyphPositions: {}, subdivisionGranularity: SubdivisionGranularitySetting.noSubdivision
        } as any);
        const tileB = new Tile(tileID, 512);
        tileB.buckets = {test: bucketB};
        tileB.collisionBoxArray = collisionBoxArray;

        crossTileSymbolIndex.addLayer(bucketA.layers[0], [tileA, tileB], undefined);

        const place = (layer, tile) => {
            const parts = [];
            placement.getBucketParts(parts, layer, tile, false);
            for (const part of parts) {
                placement.placeLayerBucketPart(part, {}, false);
            }
        };
        const a = placement.collisionIndex.grid.keysLength();
        place(bucketA.layers[0], tileA);
        const b = placement.collisionIndex.grid.keysLength();
        expect(a).not.toBe(b);

        const a2 = placement.collisionIndex.grid.keysLength();
        place(bucketB.layers[0], tileB);
        const b2 = placement.collisionIndex.grid.keysLength();
        expect(b2).toBe(a2);
    });

    test('SymbolBucket integer overflow', () => {
        const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const bucket = bucketSetup();
        bucket.maxGlyphs = 5;

        const options = {iconDependencies: {}, glyphDependencies: {}} as PopulateParameters;

        new SymbolBucketBuilder(bucket).populate(features, options, undefined);
        const fakeGlyph = {rect: {w: 10, h: 10}, metrics: {left: 10, top: 10, advance: 10}};
        performSymbolLayout({
            bucket,
            glyphMap: glyphsByCluster,
            glyphPositions: {'Test': {default: {a: fakeGlyph, b: fakeGlyph, c: fakeGlyph, d: fakeGlyph, e: fakeGlyph, f: fakeGlyph}} as any},
            subdivisionGranularity: SubdivisionGranularitySetting.noSubdivision
        } as any);

        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][0]).toContain('Too many glyphs being rendered in a tile.');
    });

    test('labels touching lines with the same text separately when their text-color differs', () => {
        expect(labelTouchingLines([['get', 'color']], [{color: 'red'}, {color: 'blue'}])).toEqual([1, 2]);
    });

    test('labels touching lines with the same text as one line when their data-driven text-color is the same', () => {
        expect(labelTouchingLines([['get', 'color']], [{color: 'red'}, {color: '#f00'}])).toEqual([1]);
    });

    test('labels touching lines with the same text as one line when text-color is constant', () => {
        expect(labelTouchingLines(['green'], [{color: 'red'}, {color: 'blue'}])).toEqual([1]);
    });

    test('labels touching lines separately when text-color differs only in a later layer of the bucket', () => {
        expect(labelTouchingLines(['green', ['get', 'color']], [{color: 'red'}, {color: 'blue'}])).toEqual([1, 2]);
    });

    test('labels touching lines separately when text-color differs only at the next zoom level', () => {
        expect(labelTouchingLines(
            [['interpolate', ['linear'], ['zoom'], 0, 'green', 1, ['get', 'color']]],
            [{color: 'red'}, {color: 'blue'}]
        )).toEqual([1, 2]);
    });

    test('SymbolBucket image undefined sdf', () => {
        const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        spy.mockReset();

        const imageMap = {
            a: {
                data: new RGBAImage({width: 0, height: 0})
            },
            b: {
                data: new RGBAImage({width: 0, height: 0}),
                sdf: false
            }
        } as any as { [_: string]: StyleImage };
        const imagePos = {
            a: new ImagePosition({x: 0, y: 0, w: 10, h: 10}, 1 as any as StyleImage),
            b: new ImagePosition({x: 10, y: 0, w: 10, h: 10}, 1 as any as StyleImage)
        };
        const bucket = createSymbolIconBucket('test', 'icon', collisionBoxArray);
        const options = createPopulateOptions([]);

        new SymbolBucketBuilder(bucket).populate(
            [
                createIndexedFeature(0, 0, 'a'),
                createIndexedFeature(1, 1, 'b'),
                createIndexedFeature(2, 2, 'a')
            ],
            options, undefined
        );

        const icons = options.iconDependencies;
        expect(icons.a).toBe(true);
        expect(icons.b).toBe(true);

        performSymbolLayout({
            bucket, imageMap, imagePositions: imagePos,
            subdivisionGranularity: SubdivisionGranularitySetting.noSubdivision
        } as any);

        // undefined SDF should be treated the same as false SDF - no warning raised
        expect(spy).not.toHaveBeenCalledTimes(1);
    });

    test('SymbolBucket draws its icons as SDFs when any of them is one', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

        const imageMap = {
            a: {
                data: new RGBAImage({width: 0, height: 0}),
                sdf: true
            },
            b: {
                data: new RGBAImage({width: 0, height: 0}),
                sdf: false
            }
        } as any as { [_: string]: StyleImage };
        const imagePos = {
            a: new ImagePosition({x: 0, y: 0, w: 10, h: 10}, 1 as any as StyleImage),
            b: new ImagePosition({x: 10, y: 0, w: 10, h: 10}, 1 as any as StyleImage)
        };
        const bucket = createSymbolIconBucket('test', 'icon', collisionBoxArray);
        const options = createPopulateOptions([]);

        new SymbolBucketBuilder(bucket).populate(
            [
                createIndexedFeature(0, 0, 'b'),
                createIndexedFeature(1, 1, 'a'),
                createIndexedFeature(2, 2, 'b')
            ],
            options, undefined
        );

        performSymbolLayout({bucket, imageMap, imagePositions: imagePos, subdivisionGranularity: SubdivisionGranularitySetting.noSubdivision} as any);

        expect(bucket.sdfIcons).toBe(true);
        expect(warn).not.toHaveBeenCalled();
    });

    test('SymbolBucket detects rtl text', () => {
        const rtlBucket = bucketSetup('مرحبا');
        const ltrBucket = bucketSetup('hello');
        const options = createPopulateOptions([]);
        new SymbolBucketBuilder(rtlBucket).populate(features, options, undefined);
        new SymbolBucketBuilder(ltrBucket).populate(features, options, undefined);

        expect(rtlBucket.hasRTLText).toBeTruthy();
        expect(ltrBucket.hasRTLText).toBeFalsy();
    });

    test('SymbolBucket detects cursive text, whose joined letters overlap', () => {
        const persianBucket = bucketSetup('سلام دنیا');
        const hebrewBucket = bucketSetup('שלום');
        const latinBucket = bucketSetup('hello');
        const options = createPopulateOptions([]);
        new SymbolBucketBuilder(persianBucket).populate(features, options, undefined);
        new SymbolBucketBuilder(hebrewBucket).populate(features, options, undefined);
        new SymbolBucketBuilder(latinBucket).populate(features, options, undefined);

        expect(persianBucket.hasCursiveText).toBe(true);
        expect(hebrewBucket.hasCursiveText).toBe(false);
        expect(latinBucket.hasCursiveText).toBe(false);
    });

    test('SymbolBucket shapes rtl text', () => {
        expect(glyphsRequestedFor('مرحبا')).toEqual(['ﻣ', 'ﺮ', 'ﺣ', 'ﺒ', 'ﺎ']);
    });

    test('SymbolBucket detects rtl text mixed with ltr text', () => {
        const mixedBucket = bucketSetup('مرحبا translates to hello');
        const options = createPopulateOptions([]);
        new SymbolBucketBuilder(mixedBucket).populate(features, options, undefined);

        expect(mixedBucket.hasRTLText).toBeTruthy();
    });

    test('SymbolBucket asks for one glyph per character of plain text and nothing besides', () => {
        expect(glyphsRequestedFor('abc').sort()).toEqual(['a', 'b', 'c']);
        expect(glyphsRequestedFor('東京ー').sort()).toEqual(['東', '京', 'ー'].sort());
    });

    describe('vertical glyph requests', () => {
        let options: PopulateParameters;
        const canonical = new CanonicalTileID(0, 0, 0);
        const lineFeature = {
            feature: {
                type: 2,
                properties: {},
                loadGeometry() { return [[{x: 0, y: 0}, {x: 0, y: 1000}]]; }
            },
            id: 1, index: 0, sourceLayerIndex: 0
        } as unknown as IndexedFeature;

        beforeEach(() => {
            options = createPopulateOptions([]);
        });

        test('requests upright point glyphs even when keep-upright is false', () => {
            const bucket = createSymbolBucket('vertical', 'Test', 'か\u3099（ aAب', collisionBoxArray, {
                'symbol-placement': 'point',
                'text-keep-upright': false,
                'text-writing-mode': ['horizontal', 'vertical']
            });

            new SymbolBucketBuilder(bucket).populate([createIndexedFeature(1, 0, '')], options, canonical);

            expect(options.glyphDependencies.Test.vertical).toEqual({
                'か\u3099': true,
                'か': true,
                '\u3099': true,
                '（': true,
                a: true,
                A: true
            });
        });

        test('omits sideways letters and complex scripts from vertical line glyphs', () => {
            const bucket = createSymbolBucket('vertical', 'Test', '小（ aAب', collisionBoxArray, {
                'symbol-placement': 'line',
                'text-keep-upright': true
            });

            new SymbolBucketBuilder(bucket).populate([lineFeature], options, canonical);

            expect(options.glyphDependencies.Test.vertical).toEqual({
                '小': true,
                '（': true,
                A: true
            });
        });

        test('does not request vertical line glyphs when keep-upright is false', () => {
            const bucket = createSymbolBucket('vertical', 'Test', '東京ー', collisionBoxArray, {
                'symbol-placement': 'line',
                'text-keep-upright': false
            });

            new SymbolBucketBuilder(bucket).populate([lineFeature], options, canonical);

            expect(options.glyphDependencies.Test.vertical).toEqual({});
        });
    });

    test('SymbolBucket asks for a cluster as a whole, and for its codepoints to fall back to', () => {
        const hebrew = glyphsRequestedFor('שְׁ');
        expect(hebrew).toContain('שְׁ');
        expect(hebrew).toEqual(expect.arrayContaining(['ש', 'ְ', 'ׁ']));

        const devanagari = glyphsRequestedFor('दि');
        expect(devanagari).toContain('दि');
        expect(devanagari).toEqual(expect.arrayContaining(['द', 'ि']));
    });

    test('SymbolBucket asks for no glyphs for a point outside the tile', () => {
        expect(glyphsRequestedFor('abc', {x: -1, y: 100})).toEqual([]);
        expect(glyphsRequestedFor('abc', {x: 100, y: 8192})).toEqual([]);
    });

    test('SymbolBucket asks for the icons of points on the tile edge but not beyond it', () => {
        const bucket = createSymbolIconBucket('test', 'icon', collisionBoxArray);
        const options = createPopulateOptions([]);
        const inside = createIndexedFeature(0, 0, 'inside');
        inside.feature.loadGeometry = () => [[new Point(8191, 8191)]];
        const outside = createIndexedFeature(1, 1, 'outside');
        outside.feature.loadGeometry = () => [[new Point(8192, 100)]];

        new SymbolBucketBuilder(bucket).populate([inside, outside], options, new CanonicalTileID(0, 0, 0));

        expect(Object.keys(options.iconDependencies)).toEqual(['inside']);
    });

    test('SymbolBucket asks for the glyphs of a polygon that surrounds the tile', () => {
        const bucket = createSymbolBucket('test', 'Test', 'abc', collisionBoxArray);
        const options = createPopulateOptions([]);
        const feature = {
            extent: 8192,
            type: 3,
            id: 1,
            properties: {},
            loadGeometry: () => [[new Point(-100, -100), new Point(9000, -100), new Point(9000, 9000), new Point(-100, 9000), new Point(-100, -100)]],
        };

        new SymbolBucketBuilder(bucket).populate(
            [{feature, id: 1, index: 0, sourceLayerIndex: 0} as unknown as IndexedFeature],
            options,
            new CanonicalTileID(0, 0, 0),
        );

        expect(Object.keys(options.glyphDependencies.Test.default).sort()).toEqual(['a', 'b', 'c']);
    });
});

describe('SymbolBucketBuilder.build cross-tile key', () => {
    const symbolLayer = createSymbolStyleLayer('test', 'Test', 'abcde');
    const promoteId = 'name';
    const parentTileID = new OverscaledTileID(6, 0, 6, 8, 8);
    const northWestChildTileID = new OverscaledTileID(7, 0, 7, 16, 16);
    const anchorInParentTile = {x: 1000, y: 1000};
    const sameSpotInNorthWestChildTile = {x: anchorInParentTile.x * 2, y: anchorInParentTile.y * 2};

    type Label = {id: number | string; anchor: {x: number; y: number}; properties: Record<string, unknown>};

    /**
     * Lays out one point label per entry, in order, with the feature id the worker would have resolved through
     * `featureIndex`.
     */
    function createTileWithLabels(featureIndex: FeatureIndex, labels: Label[]): Tile {
        const features = labels.map(({id, anchor, properties}, index) => ({
            feature: {extent: 8192, type: 1, id, properties, loadGeometry: () => [[anchor]]},
            id,
            index,
            sourceLayerIndex: 0
        }) as any as IndexedFeature);
        const builder = new SymbolBucketBuilder(new SymbolBucket({overscaling: 1, zoom: 0, collisionBoxArray, layers: [symbolLayer]} as BucketParameters<SymbolStyleLayer>));
        const options = {...createPopulateOptions([]), featureIndex};
        builder.populate(features, options, featureIndex.tileID.canonical);
        const bucket = builder.build({
            options,
            canonical: featureIndex.tileID.canonical,
            glyphMap: glyphsByCluster,
            glyphPositions: {},
            iconMap: {},
            iconPositions: {},
            patternMap: {},
            patternPositions: {},
            dashPositions: {},
            showCollisionBoxes: false
        });
        const tile = new Tile(featureIndex.tileID, 512);
        tile.buckets = {[symbolLayer.id]: bucket};
        return tile;
    }

    function crossTileIDOfLabel(tile: Tile, featureId: number | string): number {
        const bucket = tile.getBucket(symbolLayer) as SymbolBucket;
        for (let i = 0; i < bucket.symbolInstances.length; i++) {
            const symbolInstance = bucket.symbolInstances.get(i);
            if (bucket.features[symbolInstance.featureIndex].id === featureId) {
                return symbolInstance.crossTileID;
            }
        }
        throw new Error(`No label for feature ${featureId}`);
    }

    test('with promoteId, a label matches the same feature\'s label in the parent tile, not another feature\'s label laid out first at the same spot', () => {
        const parentTile = createTileWithLabels(new FeatureIndex(parentTileID, promoteId), [
            {id: 'a', anchor: anchorInParentTile, properties: {}}
        ]);
        const childTile = createTileWithLabels(new FeatureIndex(northWestChildTileID, promoteId), [
            {id: 'b', anchor: sameSpotInNorthWestChildTile, properties: {}},
            {id: 'a', anchor: sameSpotInNorthWestChildTile, properties: {}}
        ]);

        new CrossTileSymbolIndex().addLayer(symbolLayer, [parentTile, childTile], 0);

        expect(crossTileIDOfLabel(childTile, 'a')).toBe(crossTileIDOfLabel(parentTile, 'a'));
        expect(crossTileIDOfLabel(childTile, 'b')).not.toBe(crossTileIDOfLabel(parentTile, 'a'));
    });

    test('without promoteId, a label matches the label at the same spot in the parent tile whatever the two feature ids are', () => {
        const parentTile = createTileWithLabels(new FeatureIndex(parentTileID), [
            {id: 1, anchor: anchorInParentTile, properties: {}}
        ]);
        const childTile = createTileWithLabels(new FeatureIndex(northWestChildTileID), [
            {id: 2, anchor: sameSpotInNorthWestChildTile, properties: {}}
        ]);

        new CrossTileSymbolIndex().addLayer(symbolLayer, [parentTile, childTile], 0);

        expect(crossTileIDOfLabel(childTile, 2)).toBe(crossTileIDOfLabel(parentTile, 1));
    });

    test('with promoteId, a cluster label matches the cluster label at the same spot in the parent tile although a cluster has a different id at every zoom', () => {
        const parentTile = createTileWithLabels(new FeatureIndex(parentTileID, promoteId), [
            {id: 100, anchor: anchorInParentTile, properties: {cluster: true, cluster_id: 100}}
        ]);
        const childTile = createTileWithLabels(new FeatureIndex(northWestChildTileID, promoteId), [
            {id: 200, anchor: sameSpotInNorthWestChildTile, properties: {cluster: true, cluster_id: 200}}
        ]);

        new CrossTileSymbolIndex().addLayer(symbolLayer, [parentTile, childTile], 0);

        expect(crossTileIDOfLabel(childTile, 200)).toBe(crossTileIDOfLabel(parentTile, 100));
    });
});
