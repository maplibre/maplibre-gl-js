import {now} from '../util/time_control.ts';
import {FadingDirections, FadingRoles, type Tile} from './tile.ts';

import type {OverscaledTileID} from './tile_id.ts';
import type {InViewTiles} from './tile_manager_in_view_tiles.ts';

export function isRasterType(type: string): boolean {
    return type === 'raster' || type === 'image' || type === 'video';
}

/**
 * Designate fading bases and parents using a many-to-one relationship where the lower children fade in/out
 * with their parents. Raster shaders are not currently designed for a one-to-many fade relationship.
 *
 * Tiles that are candidates for fading out must be loaded and rendered tiles, as loading a tile to then
 * fade it out would not appear smoothly. The first source of truth for tile fading always starts at the
 * ideal tile, which continually changes on map adjustment. The state of the previously rendered ideal
 * tile plane indicates which direction to fade each part of the newer ideal plane (with varying z).
 *
 * For a pitched map, the back of the map can have decreasing zooms while the front can have increasing zooms.
 * Fade logic must therefore adapt dynamically based on the previously rendered ideal tile set.
 *
 * With a fade duration of 0 every tile is shown in full, as nothing repaints the map to finish a fade.
 */
export function updateFadingTiles(
    inViewTiles: InViewTiles,
    idealTileIDs: OverscaledTileID[], 
    retain: Record<string, OverscaledTileID>,
    maxFadingAncestorLevels: number,
    maxFadingDescendantLevels: number,
    sourceMinZoom: number,
    sourceMaxZoom: number,
    rasterFadeDuration: number): void {
    if (rasterFadeDuration <= 0) {
        for (const tile of inViewTiles.getAllTiles()) {
            if (tile.fadeEndTime) tile.resetFadeLogic();
        }
        return;
    }

    const currentTime: number = now();

    // search only the zooms that hold a loaded tile, so a map with nothing to cross-fade does no tree walks
    let minLoadedZ = Infinity, maxLoadedZ = -Infinity;
    for (const tile of inViewTiles.getAllTiles()) {
        if (!tile.hasData()) continue;
        minLoadedZ = Math.min(minLoadedZ, tile.tileID.overscaledZ);
        maxLoadedZ = Math.max(maxLoadedZ, tile.tileID.overscaledZ);
    }

    for (const idealID of idealTileIDs) {
        const idealTile = inViewTiles.getTileById(idealID.key);
        const ancestorLevels = Math.min(maxFadingAncestorLevels, idealID.overscaledZ - minLoadedZ);
        const descendantLevels = Math.min(maxFadingDescendantLevels, maxLoadedZ - idealID.overscaledZ);

        // reset any previously departing(ed) tiles that are now ideal tiles; a tile fading in starts at opacity 0 too
        if (idealTile.fadingDirection === FadingDirections.Departing ||
            (idealTile.fadeOpacity === 0 && idealTile.fadingDirection !== FadingDirections.Incoming && !idealTile.selfFading)) {
            idealTile.resetFadeLogic();
        }

        const parentIsFader = updateFadingAncestor(inViewTiles, idealTile, retain, currentTime, ancestorLevels, sourceMinZoom, rasterFadeDuration);
        if (parentIsFader) continue;

        const childIsFader = updateFadingDescendents(inViewTiles, idealTile, retain, currentTime, descendantLevels, sourceMaxZoom, rasterFadeDuration);
        if (childIsFader) continue;

        const selfIsFader = updateSelfFading(inViewTiles, idealTile, currentTime, maxFadingDescendantLevels, sourceMaxZoom, rasterFadeDuration);
        if (selfIsFader) continue;

        // for all remaining non-fading ideal tiles reset the fade logic
        idealTile.resetFadeLogic();
    }
}

/**
 * Many-to-one cross-fade. Set 4 ideal tiles as the fading base for a rendered parent tile
 * as the fading parent. Here the parent is fading out and the ideal tile is fading in.
 *
 * Parent tile - fading out                                ■                                -- Fading Parent
 *                                   ┌──────────────┬──────┴───────┬──────────────┐
 * Ideal tiles - fading in           ■              ■              ■              ■         -- Base Role = Incoming
 *                             ┌───┬─┴─┬───┐  ┌───┬─┴─┬───┐  ┌───┬─┴─┬───┐  ┌───┬─┴─┬───┐
 *                             ■   ■   ■   ■  ■   ■   ■   ■  ■   ■   ■   ■  ■   ■   ■   ■
 */
function updateFadingAncestor(
    inViewTiles: InViewTiles,
    idealTile: Tile, 
    retain: Record<string, OverscaledTileID>, 
    now: number,
    maxFadingAncestorLevels: number,
    sourceMinZoom: number,
    rasterFadeDuration: number): boolean {
    if (!idealTile.hasData()) return false;

    const {tileID: idealID, fadingRole, fadingDirection, fadingParentID} = idealTile;
    // ideal tile already has fading parent - retain and return
    if (fadingRole === FadingRoles.Base && fadingDirection === FadingDirections.Incoming && fadingParentID) {
        retain[fadingParentID.key] = fadingParentID;
        return true;
    }

    // ideal tile is fading in over children fading out - leave them to the descendant search, which keeps them
    if (fadingRole === FadingRoles.Parent && fadingDirection === FadingDirections.Incoming) {
        return false;
    }

    // ideal tile has finished fading in on its own - an ancestor turning up later must not blur it again
    if (idealTile.selfFading && runningSelfFadeStart(idealTile, now, rasterFadeDuration) === null) {
        return false;
    }

    // find a loaded parent tile to fade with the ideal tile
    const minAncestorZ = Math.max(idealID.overscaledZ - maxFadingAncestorLevels, sourceMinZoom);
    for (let ancestorZ = idealID.overscaledZ - 1; ancestorZ >= minAncestorZ; ancestorZ--) {
        const ancestorID = idealID.scaledTo(ancestorZ);
        const ancestorTile = inViewTiles.getLoadedTile(ancestorID);
        if (!ancestorTile) continue;

        // ideal tile (base) is fading in, from where its own fade in got to
        const fadeStart = runningSelfFadeStart(idealTile, now, rasterFadeDuration);
        idealTile.setCrossFadeLogic({
            fadingRole: FadingRoles.Base,
            fadingDirection: FadingDirections.Incoming,
            fadingParentID: ancestorTile.tileID,  // fading out
            fadeEndTime: now + rasterFadeDuration
        });
        if (fadeStart !== null) idealTile.timeAdded = fadeStart;
        // ancestor tile (parent) is fading out
        ancestorTile.setCrossFadeLogic({
            fadingRole: FadingRoles.Parent,
            fadingDirection: FadingDirections.Departing,
            fadeEndTime: now + rasterFadeDuration
        });

        retain[ancestorID.key] = ancestorID;
        return true;
    }
    return false;
}

/**
 * Many-to-one cross-fade. Search descendents of ideal tiles as the fading base with the ideal tile
 * as the fading parent. Here the children are fading out and the ideal tile is fading in.
 *
 *                                                         ■
 *                                   ┌──────────────┬──────┴───────┬──────────────┐
 * Ideal tiles - fading in           ■              ■              ■              ■          -- Fading Parent
 *                             ┌───┬─┴─┬───┐  ┌───┬─┴─┬───┐  ┌───┬─┴─┬───┐  ┌───┬─┴─┬───┐
 * Child tiles - fading out    ■   ■   ■   ■  ■   ■   ■   ■  ■   ■   ■   ■  ■   ■   ■   ■    -- Base Role = Departing
 *
 * Searches one generation after another, down to `maxFadingDescendantLevels`, as deep as loaded descendants stand in for a
 * loading tile. Stops at the first generation that provides a fader.
 */
function updateFadingDescendents(
    inViewTiles: InViewTiles,
    idealTile: Tile,
    retain: Record<string, OverscaledTileID>,
    now: number,
    maxFadingDescendantLevels: number,
    sourceMaxZoom: number,
    rasterFadeDuration: number): boolean {
    if (!idealTile.hasData()) return false;

    let descendantIDs = [idealTile.tileID];
    for (let level = 0; level < maxFadingDescendantLevels; level++) {
        descendantIDs = descendantIDs.flatMap(id => id.children(sourceMaxZoom));
        if (updateFadingChildren(inViewTiles, idealTile, descendantIDs, retain, now, sourceMaxZoom, rasterFadeDuration)) return true;
    }
    return false;
}

/**
 * Fades loaded child tiles out with the ideal tile. A visible child that was fading out with another tile starts over
 * with this one, as the other may be gone, which would leave the child on top for good.
 */
function updateFadingChildren(
    inViewTiles: InViewTiles,
    idealTile: Tile, 
    childIDs: OverscaledTileID[], 
    retain: Record<string, OverscaledTileID>, 
    now: number, 
    sourceMaxZoom: number,
    rasterFadeDuration: number): boolean {
    if (childIDs[0].overscaledZ > sourceMaxZoom) return false;
    let foundFader = false;

    // find loaded child tiles to fade with the ideal tile
    for (const childID of childIDs) {
        const childTile = inViewTiles.getLoadedTile(childID);
        if (!childTile) continue;

        const {fadingRole, fadingDirection, fadingParentID, fadeOpacity} = childTile;
        const isDeparting = fadingRole === FadingRoles.Base && fadingDirection === FadingDirections.Departing;
        if (!isDeparting || (fadingParentID?.key !== idealTile.tileID.key && fadeOpacity > 0)) {
            // child tile (base) is fading out
            childTile.setCrossFadeLogic({
                fadingRole: FadingRoles.Base,
                fadingDirection: FadingDirections.Departing,
                fadingParentID: idealTile.tileID,
                fadeEndTime: now + rasterFadeDuration
            });
            // ideal tile (parent) is fading in; one still fading in on its own goes on where the children don't cover it
            const fadeStart = runningSelfFadeStart(idealTile, now, rasterFadeDuration);
            idealTile.setCrossFadeLogic({
                fadingRole: FadingRoles.Parent,
                fadingDirection: FadingDirections.Incoming,
                fadeEndTime: now + rasterFadeDuration
            });
            if (fadeStart !== null) {
                idealTile.selfFading = true;
                idealTile.timeAdded = fadeStart;
            }
        }

        retain[childID.key] = childID;
        foundFader = true;
    }

    return foundFader;
}

/**
 * One-to-one self fading for loading tiles, so they fade in when they arrive. Tiles that are already loaded or cached
 * appear at once, so panning back over them does not fade them again. Note that draw_raster determines fade priority,
 * as many-to-one fade supersedes self fading.
 */
function updateSelfFading(
    inViewTiles: InViewTiles,
    idealTile: Tile,
    now: number,
    maxFadingDescendantLevels: number,
    sourceMaxZoom: number,
    rasterFadeDuration: number): boolean {
    // tile is already self fading
    if (idealTile.selfFading) {
        return true;
    }

    // fading not needed for tiles that are already loaded
    if (idealTile.hasData()) {
        return false;
    }

    // an overscaled descendant shows the same image and is not cross-faded with, so the tile replaces it at once
    let descendantID = idealTile.tileID;
    for (let level = 0; level < maxFadingDescendantLevels && descendantID.overscaledZ >= sourceMaxZoom; level++) {
        descendantID = descendantID.children(sourceMaxZoom)[0];
        if (inViewTiles.getLoadedTile(descendantID)) return false;
    }

    idealTile.setSelfFadeLogic(now + rasterFadeDuration);
    return true;
}

/**
 * When a tile's own fade in started, if that fade is still running.
 */
function runningSelfFadeStart(tile: Tile, now: number, rasterFadeDuration: number): number | null {
    return tile.selfFading && now - tile.timeAdded < rasterFadeDuration ? tile.timeAdded : null;
}

/**
 * Whether any tile is still fading, judged by the current duration as drawing does, since it can change during a fade.
 */
export function hasRasterTransition(inViewTiles: InViewTiles, rasterFadeDuration: number): boolean {
    if (rasterFadeDuration <= 0) {
        return false;
    }
    const currentTime = now();
    for (const tile of inViewTiles.getAllTiles()) {
        if (tile.fadeEndTime && tile.timeAdded + rasterFadeDuration >= currentTime) {
            return true;
        }
    }
    return false;
}