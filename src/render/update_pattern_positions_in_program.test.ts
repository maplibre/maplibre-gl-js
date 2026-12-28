import {describe, test, expect, vi} from 'vitest';
import {Tile} from '../tile/tile.ts';
import {OverscaledTileID} from '../tile/tile_id.ts';
import {updatePatternPositionsInProgram} from './update_pattern_positions_in_program.ts';
import {FillStyleLayer} from '../style/style_layer/fill_style_layer.ts';
import {LineStyleLayer} from '../style/style_layer/line_style_layer.ts';

import type {CrossFaded} from '../style/properties.ts';
import type {ResolvedImage} from '@maplibre/maplibre-gl-style-spec';
import type {ProgramConfiguration} from '../data/program_configuration.ts';
import type {ImagePosition} from './image_atlas.ts';
import type {Rect} from './glyph_atlas.ts';

interface MockProgramConfiguration extends ProgramConfiguration {
    patternPositions: {
        posFrom: Rect;
        posTo: Rect;
    };
}

function constructMockProgramConfiguration(): MockProgramConfiguration {
    const mockProgramConfiguration: MockProgramConfiguration = {patternPositions: {}} as any;
    mockProgramConfiguration.updatePaintBuffers = vi.fn();
    mockProgramConfiguration.setConstantPatternPositions = (posTo: ImagePosition, posFrom: ImagePosition) => {
        // this does not exist on ProgramConfiguration but we want to test the resulting output
        mockProgramConfiguration.patternPositions = {posTo: posTo.paddedRect, posFrom: posFrom.paddedRect};
    };

    return mockProgramConfiguration;
}

function imagePosition(x: number, y: number, w: number, h: number): ImagePosition {
    return {paddedRect: {x, y, w, h}, version: 0, needsFirstWebGLRender: false, tl: [0, 0], pixelRatio: 1, br: [0, 0], tlbr: [0, 0, 0, 0], displaySize: [0, 0], stretchX: [], stretchY: [], content: [0, 0, 0, 0], textFitWidth: undefined, textFitHeight: undefined};
}

function constructMockTile(patternPositions: Record<string, ImagePosition>): Tile {
    const tile = new Tile(new OverscaledTileID(3, 0, 2, 1, 2), undefined);
    tile.imageAtlas = {patternPositions} as any;
    return tile;
}

function resolvedImage(name: string): ResolvedImage {
    return {name, available: false, toString: () => name};
}

describe('updatePatternPositionsInProgram', () => {
    test('fill-pattern falls back to to-sprite when from-sprite is absent from atlas', () => {
        const config = constructMockProgramConfiguration();
        const tile = constructMockTile({volcano_11: imagePosition(0, 0, 0, 0)});
        const layer = new FillStyleLayer({
            id: 'mock-layer',
            source: 'empty-source',
            type: 'fill',
            layout: {},
            paint: {'fill-pattern': ['step', ['zoom'], 'zoo_11', 4, 'volcano_11']}
        }, {});
        const crossFade: CrossFaded<ResolvedImage> = {
            from: resolvedImage('zoo_11'),
            to: resolvedImage('volcano_11')
        };

        updatePatternPositionsInProgram(config, 'fill-pattern', crossFade, tile, layer);

        expect(config.patternPositions).toEqual({
            posFrom: {x: 0, y: 0, w: 0, h: 0},
            posTo: {x: 0, y: 0, w: 0, h: 0}
        });
    });

    test('line-pattern falls back to from-sprite when to-sprite is absent, and uses both when present', () => {
        const layer = new LineStyleLayer({
            id: 'mock-line-layer',
            source: 'empty-source',
            type: 'line',
            layout: {},
            paint: {'line-width': 10, 'line-pattern': ['step', ['zoom'], 'patternA', 13, 'patternB']}
        }, {});
        const crossFade: CrossFaded<ResolvedImage> = {
            from: resolvedImage('patternA'),
            to: resolvedImage('patternB')
        };

        const fromOnlyConfig = constructMockProgramConfiguration();
        updatePatternPositionsInProgram(fromOnlyConfig, 'line-pattern', crossFade, constructMockTile({patternA: imagePosition(5, 6, 7, 8)}), layer);
        expect(fromOnlyConfig.patternPositions).toEqual({
            posFrom: {x: 5, y: 6, w: 7, h: 8},
            posTo: {x: 5, y: 6, w: 7, h: 8}
        });

        const bothConfig = constructMockProgramConfiguration();
        updatePatternPositionsInProgram(
            bothConfig,
            'line-pattern',
            crossFade,
            constructMockTile({patternA: imagePosition(1, 1, 1, 1), patternB: imagePosition(2, 2, 2, 2)}),
            layer
        );
        expect(bothConfig.patternPositions).toEqual({
            posFrom: {x: 1, y: 1, w: 1, h: 1},
            posTo: {x: 2, y: 2, w: 2, h: 2}
        });

        const emptyConfig = constructMockProgramConfiguration();
        const setSpy = vi.spyOn(emptyConfig, 'setConstantPatternPositions');
        updatePatternPositionsInProgram(emptyConfig, 'line-pattern', crossFade, constructMockTile({}), layer);
        expect(setSpy).not.toHaveBeenCalled();
    });
});
