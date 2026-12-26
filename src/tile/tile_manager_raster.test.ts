import {afterEach, describe, expect, test} from 'vitest';
import {updateFadingTiles} from './tile_manager_raster.ts';
import {FadingDirections, FadingRoles, Tile} from './tile.ts';
import {OverscaledTileID} from './tile_id.ts';
import {InViewTiles} from './tile_manager_in_view_tiles.ts';
import {restoreNow, setNow} from '../util/time_control.ts';

const duration = 300;

function addTile(inViewTiles: InViewTiles, z: number, x: number, y: number, state: Tile['state'], overscaledZ = z): Tile {
    const tile = new Tile(new OverscaledTileID(overscaledZ, 0, z, x, y), 256);
    tile.state = state;
    inViewTiles.setTile(tile.tileID.key, tile);
    return tile;
}

function update(inViewTiles: InViewTiles, ideal: Tile, retain: Record<string, OverscaledTileID> = {}, sourceMaxZoom = 22): void {
    updateFadingTiles(inViewTiles, [ideal.tileID], retain, 10, 3, 0, sourceMaxZoom, duration);
}

describe('updateFadingTiles', () => {
    afterEach(() => restoreNow());

    test('keeps a tile fading in while it is drawn at opacity 0', () => {
        setNow(1000);
        const inViewTiles = new InViewTiles();
        const parent = addTile(inViewTiles, 9, 0, 0, 'loading');
        addTile(inViewTiles, 10, 0, 0, 'loaded');
        update(inViewTiles, parent);
        parent.state = 'loaded';
        update(inViewTiles, parent);

        parent.fadeOpacity = 0;
        update(inViewTiles, parent);

        expect(parent.fadingRole).toBe(FadingRoles.Parent);
        expect(parent.fadingDirection).toBe(FadingDirections.Incoming);
        expect(parent.selfFading).toBe(true);
    });

    test('goes on fading in a tile from where it was when a child finishes loading', () => {
        setNow(1000);
        const inViewTiles = new InViewTiles();
        const parent = addTile(inViewTiles, 9, 0, 0, 'loading');
        update(inViewTiles, parent);
        parent.state = 'loaded';

        setNow(1150);
        addTile(inViewTiles, 10, 0, 0, 'loaded');
        update(inViewTiles, parent);

        expect(parent.fadingRole).toBe(FadingRoles.Parent);
        expect(parent.selfFading).toBe(true);
        expect(parent.timeAdded).toBe(1000);
    });

    test('does not fade in again a tile that faded in long ago', () => {
        setNow(1000);
        const inViewTiles = new InViewTiles();
        const parent = addTile(inViewTiles, 9, 0, 0, 'loading');
        update(inViewTiles, parent);
        parent.state = 'loaded';

        setNow(5000);
        addTile(inViewTiles, 10, 0, 0, 'loaded');
        update(inViewTiles, parent);

        expect(parent.fadingRole).toBe(FadingRoles.Parent);
        expect(parent.selfFading).toBe(false);
    });

    test('cross-fades a loaded tile with an ancestor ten levels up', () => {
        setNow(1000);
        const inViewTiles = new InViewTiles();
        const ancestor = addTile(inViewTiles, 2, 0, 0, 'loaded');
        const tile = addTile(inViewTiles, 12, 0, 0, 'loaded');
        update(inViewTiles, tile);

        expect(tile.fadingRole).toBe(FadingRoles.Base);
        expect(tile.fadingParentID).toEqual(ancestor.tileID);
    });

    test('goes on fading in a tile from where it was when an ancestor turns up', () => {
        setNow(1000);
        const inViewTiles = new InViewTiles();
        const tile = addTile(inViewTiles, 12, 0, 0, 'loading');
        update(inViewTiles, tile);
        tile.state = 'loaded';

        setNow(1150);
        addTile(inViewTiles, 6, 0, 0, 'loaded');
        update(inViewTiles, tile);

        expect(tile.fadingRole).toBe(FadingRoles.Base);
        expect(tile.timeAdded).toBe(1000);
    });

    test('cross-fades with descendants three levels down', () => {
        setNow(1000);
        const inViewTiles = new InViewTiles();
        const parent = addTile(inViewTiles, 7, 0, 0, 'loaded');
        const child = addTile(inViewTiles, 10, 0, 0, 'loaded');
        update(inViewTiles, parent);

        expect(parent.fadingRole).toBe(FadingRoles.Parent);
        expect(child.fadingDirection).toBe(FadingDirections.Departing);
        expect(child.fadingParentID).toEqual(parent.tileID);
    });

    test('keeps the children of a tile fading in over them when an ancestor turns up', () => {
        setNow(1000);
        const inViewTiles = new InViewTiles();
        const parent = addTile(inViewTiles, 9, 0, 0, 'loaded');
        const child = addTile(inViewTiles, 10, 0, 0, 'loaded');
        update(inViewTiles, parent);
        addTile(inViewTiles, 8, 0, 0, 'loaded');
        const retain = {};
        update(inViewTiles, parent, retain);

        expect(parent.fadingRole).toBe(FadingRoles.Parent);
        expect(child.fadingParentID).toEqual(parent.tileID);
        expect(retain[child.tileID.key]).toBeDefined();
    });

    test('does not fade in a loading tile over an overscaled copy of it', () => {
        setNow(1000);
        const inViewTiles = new InViewTiles();
        addTile(inViewTiles, 14, 0, 0, 'loaded', 15);
        const tile = addTile(inViewTiles, 14, 0, 0, 'loading');
        update(inViewTiles, tile, {}, 14);

        expect(tile.selfFading).toBe(false);
    });

    test('does not cross-fade a tile that has faded in with an ancestor turning up later', () => {
        setNow(1000);
        const inViewTiles = new InViewTiles();
        const tile = addTile(inViewTiles, 12, 0, 0, 'loading');
        update(inViewTiles, tile);
        tile.state = 'loaded';

        setNow(5000);
        addTile(inViewTiles, 9, 0, 0, 'loaded');
        update(inViewTiles, tile);

        expect(tile.fadingParentID).toBeFalsy();
        expect(tile.fadingRole).not.toBe(FadingRoles.Base);
    });
});
