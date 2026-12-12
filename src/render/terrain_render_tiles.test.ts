import {describe, beforeEach, test, expect, vi} from 'vitest';
import {TerrainRenderTiles} from './terrain_render_tiles.ts';
import {OverscaledTileID} from '../tile/tile_id.ts';
import {Tile} from '../tile/tile.ts';
import {createCameraContext} from '../camera/camera_context.ts';
import {createCameraViewState} from '../store/camera_view_state.ts';
import {projectCamera} from '../camera/project_camera.ts';
import {resize, setCenter, setZoom} from '../camera/camera_updates.ts';
import {LngLat} from '../geo/lng_lat.ts';

import type {Painter, RTTObject} from './painter.ts';

describe('TerrainRenderTiles', () => {
    let tsc: TerrainRenderTiles;

    beforeEach(() => {
        tsc = new TerrainRenderTiles(null, 1024);
    });

    describe('update', () => {
        test('reports whether the renderable tiles changed', () => {
            const manager = new TerrainRenderTiles(null, 1024);
            const context = createCameraContext();
            let view = createCameraViewState();
            view = resize(view, context, 512, 512);
            view = setCenter(view, context, new LngLat(-46, -6));
            view = setZoom(view, context, 8);
            const renderableKeys = () => manager.getRenderableTiles().map(tile => tile.tileID.key);

            expect(manager.update(projectCamera(view, context), context.worldCoordinateHelper, null)).toBe(true);
            const keys = renderableKeys();
            expect(keys.length).toBeGreaterThan(0);

            expect(manager.update(projectCamera(view, context), context.worldCoordinateHelper, null)).toBe(false);
            expect(renderableKeys()).toEqual(keys);

            view = setZoom(view, context, 9);
            expect(manager.update(projectCamera(view, context), context.worldCoordinateHelper, null)).toBe(true);
            expect(renderableKeys()).not.toEqual(keys);
        });
    });

    describe('getTerrainCoords', () => {
        describe('tile without custom range', () => {
            test('includes only overlapping tiles', () => {
                const testTile = new OverscaledTileID(2, 0, 2, 1, 1);
                const terrainChildTile = new OverscaledTileID(3, 0, 3, 3, 2);
                const terrainParentTile = new OverscaledTileID(1, 0, 1, 0, 0);
                const terrainSameTile = new OverscaledTileID(2, 0, 2, 1, 1);
                const terrainNonOverlappingTile = new OverscaledTileID(3, 0, 3, 0, 0);

                tsc._tiles = {
                    [terrainChildTile.key]: new Tile(terrainChildTile, 256),
                    [terrainParentTile.key]: new Tile(terrainParentTile, 256),
                    [terrainSameTile.key]: new Tile(terrainSameTile, 256),
                    [terrainNonOverlappingTile.key]: new Tile(terrainNonOverlappingTile, 256),
                };
                tsc._renderableTilesKeys = [
                    terrainChildTile.key,
                    terrainParentTile.key,
                    terrainSameTile.key,
                    terrainNonOverlappingTile.key
                ];

                const result = tsc.getTerrainCoords(testTile);
                expect(result[terrainChildTile.key]).toBeTruthy();
                expect(result[terrainParentTile.key]).toBeTruthy();
                expect(result[terrainSameTile.key]).toBeTruthy();
                expect(result[terrainNonOverlappingTile.key]).toBeFalsy();
            });

            test('includes only renderable tiles', () => {
                const testTile = new OverscaledTileID(2, 0, 2, 1, 1);
                const terrainRenderableTile = new OverscaledTileID(3, 0, 3, 3, 2);
                const terrainNonRenderableTile = new OverscaledTileID(3, 0, 3, 2, 2);

                tsc._tiles = {
                    [terrainRenderableTile.key]: new Tile(terrainRenderableTile, 256),
                    [terrainNonRenderableTile.key]: new Tile(terrainNonRenderableTile, 256)
                };
                tsc._renderableTilesKeys = [terrainRenderableTile.key];

                const result = tsc.getTerrainCoords(testTile);
                expect(result[terrainRenderableTile.key]).toBeTruthy();
                expect(result[terrainNonRenderableTile.key]).toBeFalsy();
            });
        });

        describe('tile with custom range', () => {
            test('includes overlapping terrain tiles', () => {
                const testTileOverlapping = new OverscaledTileID(2, 0, 2, 0, 0);
                const terrainTileRenderable = new OverscaledTileID(3, 0, 3, 3, 2);
                tsc._tiles = {
                    [terrainTileRenderable.key]: new Tile(terrainTileRenderable, 256)
                };
                tsc._renderableTilesKeys = [terrainTileRenderable.key];

                const terrainTileRanges = {
                    3: {
                        minTileX: 2,
                        maxTileX: 4,
                        minTileY: 1,
                        maxTileY: 3,
                        minTileXWrapped: 2,
                        maxTileXWrapped: 4,
                        minWrap: 0,
                        maxWrap: 0
                    }
                };
                const resultOverlapping = tsc.getTerrainCoords(testTileOverlapping, terrainTileRanges);
                expect(resultOverlapping[terrainTileRenderable.key]).toBeTruthy();
            });

            test('ignores non-overlapping terrain tiles', () => {
                const testTileOverlapping = new OverscaledTileID(2, 0, 2, 0, 0);
                const terrainTileRenderable = new OverscaledTileID(3, 0, 3, 3, 2);
                tsc._tiles = {
                    [terrainTileRenderable.key]: new Tile(terrainTileRenderable, 256)
                };
                tsc._renderableTilesKeys = [terrainTileRenderable.key];

                const terrainTileRanges = {
                    3: {
                        minTileX: 4,
                        maxTileX: 6,
                        minTileY: 1,
                        maxTileY: 3,
                        minTileXWrapped: 4,
                        maxTileXWrapped: 6,
                        minWrap: 0,
                        maxWrap: 0
                    }
                };
                const resultOverlapping = tsc.getTerrainCoords(testTileOverlapping, terrainTileRanges);
                expect(resultOverlapping[terrainTileRenderable.key]).toBeFalsy();
            });

            test('includes only renderable tiles', () => {
                const testTile = new OverscaledTileID(2, 0, 2, 1, 1);
                const terrainRenderableTile = new OverscaledTileID(3, 0, 3, 3, 2);
                const terrainNonRenderableTile = new OverscaledTileID(3, 0, 3, 2, 2);

                tsc._tiles = {
                    [terrainRenderableTile.key]: new Tile(terrainRenderableTile, 256),
                    [terrainNonRenderableTile.key]: new Tile(terrainNonRenderableTile, 256)
                };
                tsc._renderableTilesKeys = [terrainRenderableTile.key];

                const terrainTileRanges = {
                    3: {
                        minTileX: 2,
                        maxTileX: 4,
                        minTileY: 1,
                        maxTileY: 3,
                        minTileXWrapped: 2,
                        maxTileXWrapped: 4,
                        minWrap: 0,
                        maxWrap: 0
                    }
                };
                const result = tsc.getTerrainCoords(testTile, terrainTileRanges);
                expect(result[terrainRenderableTile.key]).toBeTruthy();
                expect(result[terrainNonRenderableTile.key]).toBeFalsy();
            });
        });
    });

    describe('releaseRTT', () => {
        function setupTilesWithRttObjects() {
            const parent = new OverscaledTileID(1, 0, 1, 0, 0);
            const same = new OverscaledTileID(2, 0, 2, 1, 1);
            const child = new OverscaledTileID(3, 0, 3, 3, 2);
            const sibling = new OverscaledTileID(2, 0, 2, 0, 0);

            const tiles = {
                [parent.key]: new Tile(parent, 256),
                [same.key]: new Tile(same, 256),
                [child.key]: new Tile(child, 256),
                [sibling.key]: new Tile(sibling, 256),
            };

            const rttObjects: Record<string, RTTObject> = {};
            for (const key in tiles) {
                rttObjects[key] = {texture: {}, size: 512, _key: key} as unknown as RTTObject;
                tiles[key].rttObjects[0] = rttObjects[key];
            }

            const painter = {releaseRTT: vi.fn()} as unknown as Painter;
            tsc = new TerrainRenderTiles(painter, 1024);
            tsc._tiles = tiles;

            return {parent, same, child, sibling, tiles, rttObjects, painter};
        }

        test('with no tileID releases every cached tile', () => {
            const {tiles, rttObjects, painter} = setupTilesWithRttObjects();

            tsc.releaseAllRTT();

            expect((vi.mocked(painter.releaseRTT))).toHaveBeenCalledTimes(Object.keys(tiles).length);
            for (const key in rttObjects) {
                expect(painter.releaseRTT).toHaveBeenCalledWith(rttObjects[key]);
                expect(tiles[key].getRTT(0)).toBeUndefined();
            }
        });

        test('with a tileID releases the matching tile, its ancestors, and its descendants', () => {
            const {parent, same, child, sibling, tiles, rttObjects, painter} = setupTilesWithRttObjects();

            tsc.releaseRTT(same);

            expect(tiles[parent.key].getRTT(0)).toBeUndefined();
            expect(tiles[same.key].getRTT(0)).toBeUndefined();
            expect(tiles[child.key].getRTT(0)).toBeUndefined();
            expect(tiles[sibling.key].getRTT(0)).toBeTruthy();

            expect(painter.releaseRTT).toHaveBeenCalledWith(rttObjects[parent.key]);
            expect(painter.releaseRTT).toHaveBeenCalledWith(rttObjects[same.key]);
            expect(painter.releaseRTT).toHaveBeenCalledWith(rttObjects[child.key]);
            expect(painter.releaseRTT).not.toHaveBeenCalledWith(rttObjects[sibling.key]);
        });
    });
});
