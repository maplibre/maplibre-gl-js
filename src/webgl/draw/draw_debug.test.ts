import {describe, test, expect, vi} from 'vitest';
import {Style} from '../../style/style.ts';
import {FillStyleLayer} from '../../style/style_layer/fill_style_layer.ts';
import {RasterStyleLayer} from '../../style/style_layer/raster_style_layer.ts';
import {drawDebug, selectDebugSource} from './draw_debug.ts';
import {createMapStore} from '../../store/map_state.ts';
import {FrameRenderContext} from '../../render/frame_render_context.ts';
import {Tile} from '../../tile/tile.ts';
import {OverscaledTileID} from '../../tile/tile_id.ts';
import {createFrameRenderData, createPainter, createRasterDEMTileManager, createTestCamera} from '../../util/test/util.ts';

import type {RasterSourceSpecification, SourceSpecification, VectorSourceSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {TileManager} from '../../tile/tile_manager.ts';
import type {WebGL2Context} from '../context.ts';

vi.mock(import('../../style/style'));

const zoom = 14;

const defaultSources: { [_: string]: SourceSpecification } = {
    'raster_tiles': {
        type: 'raster',
        maxzoom: 19,
    },
    'vector_tiles': {
        type: 'vector',
        maxzoom: 14,
    }
};

const buildMockStyle = (layers, sources = defaultSources) => {
    const style = new Style(null, createMapStore());
    style.tileManagers = Object.fromEntries(
        Object.entries(sources).map(
            ([id, spec]) => [id, {id, getSource: () => spec} as TileManager]));
    style._layers = layers;
    return style;
};

describe('drawDebug', () => {
    test('draws tile labels with two triangles and uploads each label once to the same texture', () => {
        const painter = createPainter();
        const {gl} = painter.context as WebGL2Context;
        const {projectedCamera, context} = createTestCamera({width: 512, height: 512, zoom: 1});
        const frame = new FrameRenderContext({projectedCamera, worldCoordinateHelper: context.worldCoordinateHelper, terrain: null, data: createFrameRenderData(), context: painter.context, programCache: painter.programCache, currentPass: 'translucent', projection: null});
        const tileManager = createRasterDEMTileManager();
        const first = new OverscaledTileID(1, 0, 1, 0, 0);
        const second = new OverscaledTileID(1, 0, 1, 1, 0);
        const getTile = vi.spyOn(tileManager, 'getTileByID').mockReturnValue(new Tile(first, 512));

        drawDebug(painter, tileManager, [first], frame);

        expect(gl.drawElements).toHaveBeenCalledWith(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
        expect(gl.drawElements).toHaveBeenCalledWith(gl.LINE_STRIP, 5, gl.UNSIGNED_SHORT, 0);
        expect(gl.texSubImage2D).toHaveBeenCalledTimes(1);
        const texture = vi.mocked(gl.bindTexture).mock.lastCall[1];

        getTile.mockReturnValue(new Tile(second, 512));
        drawDebug(painter, tileManager, [second], frame);

        expect(gl.createTexture).toHaveBeenCalledTimes(1);
        expect(gl.texSubImage2D).toHaveBeenCalledTimes(2);
        expect(gl.bindTexture).toHaveBeenLastCalledWith(gl.TEXTURE_2D, texture);
    });
});

describe('selectDebugSource', () => {
    test('Decides on vector source if it exists', () => {
        const layers = {
            '1': new RasterStyleLayer(
                {id: '1', type: 'raster', source: 'raster_tiles'}, {}),
            '2': new FillStyleLayer(
                {id: '2', type: 'fill', source: 'vector_tiles'}, {}),
        };
        const mockStyle = buildMockStyle(layers);
        const source = selectDebugSource(mockStyle, zoom);
        expect(source).toHaveProperty('id', 'vector_tiles');
    });

    test('Decides raster if vector source not shown at this zoom', () => {
        const layers = {
            '1': new RasterStyleLayer(
                {id: '1', type: 'raster', source: 'raster_tiles'}, {}),
            '2': new FillStyleLayer(
                {id: '2', type: 'fill', source: 'vector_tiles', maxzoom: 13}, {}),
        };
        const mockStyle = buildMockStyle(layers);
        const source = selectDebugSource(mockStyle, zoom);
        expect(source).toHaveProperty('id', 'raster_tiles');
    });

    test('Decides raster if vector layer has visibility none', () => {
        const layers = {
            '1': new RasterStyleLayer(
                {id: '1', type: 'raster', source: 'raster_tiles'}, {}),
            '2': new FillStyleLayer(
                {id: '2', type: 'fill', source: 'vector_tiles', layout: {visibility: 'none'}}, {}),
        };
        const style = buildMockStyle(layers);
        const source = selectDebugSource(style, zoom);
        expect(source).toHaveProperty('id', 'raster_tiles');
    });

    test('Decides raster if no vector source exists', () => {
        const layers = {
            '1': new RasterStyleLayer(
                {id: '1', type: 'raster', source: 'raster_tiles'}, {}),
        };
        const mockStyle = buildMockStyle(layers);
        const source = selectDebugSource(mockStyle, zoom);
        expect(source).toHaveProperty('id', 'raster_tiles');
    });

    test('Decides on vector source with highest zoom level', () => {
        const sources: { [_: string]: VectorSourceSpecification } = {
            'vector_11': {
                type: 'vector',
                maxzoom: 11,
            },
            'vector_14': {
                type: 'vector',
                maxzoom: 14,
            }
        };
        const layers = {
            'fill_11': new FillStyleLayer(
                {id: 'fill_11', type: 'fill', source: 'vector_11'}, {}),
            'fill_14': new FillStyleLayer(
                {id: 'fill_14', type: 'fill', source: 'vector_14'}, {}),
        };
        const mockStyle = buildMockStyle(layers, sources);
        const source = selectDebugSource(mockStyle, zoom);
        expect(source).toHaveProperty('id', 'vector_14');
    });

    test('Decides on raster source with highest zoom level', () => {
        const sources: { [_: string]: RasterSourceSpecification } = {
            'raster_11': {
                type: 'raster',
                maxzoom: 11,
            },
            'raster_14': {
                type: 'raster',
                maxzoom: 14,
            }
        };
        const layers = {
            'raster_11': new RasterStyleLayer(
                {id: 'raster_11', type: 'raster', source: 'raster_11'}, {}),
            'raster_14': new RasterStyleLayer(
                {id: 'raster_14', type: 'raster', source: 'raster_14'}, {}),
        };
        const mockStyle = buildMockStyle(layers, sources);
        const source = selectDebugSource(mockStyle, zoom);
        expect(source).toHaveProperty('id', 'raster_14');
    });
});
