import Point from '@mapbox/point-geometry';
import {classifyRings} from '@maplibre/maplibre-gl-style-spec';
import {EXTENT} from '../data/extent.ts';
import {isClipEdge, isHeldWholeByEveryTile} from '../data/extent_bounds.ts';
import {getFeatureId} from '../data/feature_index.ts';
import {loadGeometry} from '../data/load_geometry.ts';
import {toEvaluationFeature} from '../data/evaluation_feature.ts';
import {evaluateRoofShape, usesOutlineFrame} from '../data/bucket/roof/roof_shapes.ts';
import {sortedFramePoints} from '../data/bucket/roof/roof_frame.ts';
import {getSlicedPolygons} from './vector_tile_overzoomed.ts';
import {EvaluationParameters} from '../style/evaluation_parameters.ts';
import {isFillExtrusionStyleLayer, type FillExtrusionStyleLayer} from '../style/style_layer/fill_extrusion_style_layer.ts';
import {CanonicalTileID} from '../tile/tile_id.ts';
import {throwIfAborted} from '../util/abort_error.ts';

import type {PromoteIdSpecification} from '@maplibre/maplibre-gl-style-spec';
import type {VectorTileLayerLike, VectorTileLike} from '@maplibre/vt-pbf';
import type {StyleLayer} from '../style/style_layer.ts';

/** Sorted frame points per feature ID, or `null` for a building that cannot share a frame. */
export type RoofOutlines = Record<string, Record<string, Point[] | null>>;

export type RoofOutlineRequest = Record<string, Map<string, Pieces>>;

export type TileLoader = (tileID: CanonicalTileID) => Promise<VectorTileLike | null>;

type Pieces = Point[][];

const ORIGIN_CELL = 4;

type Gathering = {
    sourceLayerId: string;
    id: string;
    pieces: Map<number, Pieces>;
};

function cellIndex(dx: number, dy: number): number {
    return (dx + 1) * 3 + dy + 1;
}

function cellDx(cell: number): number {
    return ((cell / 3) | 0) - 1;
}

function cellDy(cell: number): number {
    return (cell % 3) - 1;
}

/** Feature IDs per source layer drawn with pitched roofs and clipped by a tile border. */
export function featuresNeedingOutlines(
    tile: VectorTileLike,
    families: Record<string, StyleLayer[][]>,
    zoom: number,
    canonical: CanonicalTileID,
    promoteId: PromoteIdSpecification | undefined,
    availableImages: string[],
    buffer: number,
    known?: RoofOutlines,
): RoofOutlineRequest {
    const parameters = new EvaluationParameters(zoom);
    const request: RoofOutlineRequest = Object.create(null);

    for (const sourceLayerId in families) {
        const layer = tile.layers[sourceLayerId];
        if (!layer) continue;
        const roofLayers = pitchedRoofLayers(families[sourceLayerId], parameters, availableImages);
        if (roofLayers.length === 0) continue;

        const pieces = new Map<string, Pieces>();
        for (let i = 0; i < layer.length; i++) {
            const feature = layer.feature(i);
            const id = getFeatureId(feature, sourceLayerId, promoteId);
            if (feature.type !== 3 || id === undefined || id === null) continue;
            if (known?.[sourceLayerId]?.[id] !== undefined) continue;
            const sliced = getSlicedPolygons(feature);
            if (sliced && !sliced.pieces.length) continue;
            const evaluation = toEvaluationFeature(feature, true);
            if (!sliced && isStrictlyInsideTile(evaluation.geometry)) continue;
            const drawsRoof = roofLayers.some(layer => {
                if (!layer._featureFilter.filter(parameters, evaluation, canonical)) return false;
                return usesOutlineFrame(evaluateRoofShape({...evaluation, id}, layer, canonical));
            });
            if (!drawsRoof) continue;
            if (sliced) pieces.set(String(id), []);
            else addPieces(pieces, String(id), evaluation.geometry, buffer);
        }
        if (pieces.size > 0) request[sourceLayerId] = pieces;
    }
    return request;
}

/** The layout layer of a family that can draw a pitched roof, if any. */
export function roofLayoutLayer(family: StyleLayer[]): FillExtrusionStyleLayer | undefined {
    const layer = family[0];
    if (!isFillExtrusionStyleLayer(layer)) return;
    const shape = layer.getLayoutProperty('fill-extrusion-roof-shape');
    if (shape === undefined || shape === 'flat') return;
    if (family.some(member => isFillExtrusionStyleLayer(member) && member.roofHeightMode() !== 'zero')) return layer;
}

function pitchedRoofLayers(families: StyleLayer[][], parameters: EvaluationParameters, availableImages: string[]): FillExtrusionStyleLayer[] {
    const layers: FillExtrusionStyleLayer[] = [];
    for (const family of families) {
        const layer = roofLayoutLayer(family);
        if (!layer || layer.isHidden(parameters.zoom, true)) continue;
        layer.recalculate(parameters, availableImages);
        const shape = layer.layout.get('fill-extrusion-roof-shape');
        if (!shape.isConstant() || usesOutlineFrame(shape.constantOr('flat'))) layers.push(layer);
    }
    return layers;
}

function isStrictlyInsideTile(geometry: Point[][]): boolean {
    for (const ring of geometry) {
        for (const p of ring) {
            if (p.x <= 0 || p.x >= EXTENT || p.y <= 0 || p.y >= EXTENT) return false;
        }
    }
    return true;
}

function addPieces(pieces: Map<string, Pieces>, id: string, geometry: Point[][], buffer: number): void {
    for (const polygon of classifyRings(geometry)) {
        const outer = polygon[0];
        if (!outer || isHeldWholeByEveryTile(outer, buffer)) continue;
        const existing = pieces.get(id);
        if (existing) existing.push(outer);
        else pieces.set(id, [outer]);
    }
}

/**
 * Reconstructs unclipped building outlines across a 2x2 tile neighbourhood via `loadTile`,
 * omitting buildings that span further or have missing neighbour tiles.
 */
export async function gatherRoofOutlines(
    tile: VectorTileLike,
    tileID: CanonicalTileID,
    request: RoofOutlineRequest,
    buffer: number,
    promoteId: PromoteIdSpecification | undefined,
    loadTile: TileLoader,
    signal?: AbortSignal,
): Promise<RoofOutlines> {
    const tiles = new Map<number, VectorTileLike | null>([[ORIGIN_CELL, tile]]);
    const unavailable = new Set<number>();
    const piecesByTile = new Map<string, Map<string, Pieces>>();

    function piecesIn(cell: number, sourceLayerId: string, id: string): Pieces {
        const cacheKey = `${cell}/${sourceLayerId}`;
        let byId = piecesByTile.get(cacheKey);
        if (!byId) {
            byId = piecesByFeature(tiles.get(cell)?.layers[sourceLayerId], sourceLayerId, request[sourceLayerId], buffer, promoteId);
            piecesByTile.set(cacheKey, byId);
        }
        return byId.get(id) ?? [];
    }

    const outlines: RoofOutlines = Object.create(null);
    let pending: Gathering[] = [];
    for (const sourceLayerId in request) {
        for (const [id, origin] of request[sourceLayerId]) {
            const rings = origin.length ? origin : piecesIn(ORIGIN_CELL, sourceLayerId, id);
            pending.push({sourceLayerId, id, pieces: new Map([[ORIGIN_CELL, rings]])});
        }
    }

    const gathered: Gathering[] = [];
    while (pending.length > 0) {
        const missing = new Map<Gathering, number[]>();
        const neededCells = new Set<number>();
        for (const building of pending) {
            const reached = cellsReached(building.pieces);
            if (!reached) {
                (outlines[building.sourceLayerId] ??= Object.create(null))[building.id] = null;
                continue;
            }
            const notYet = reached.filter((cell) => !building.pieces.has(cell));
            if (notYet.length === 0) {
                gathered.push(building);
                continue;
            }
            missing.set(building, notYet);
            for (const cell of notYet) {
                if (!tiles.has(cell) && !unavailable.has(cell)) neededCells.add(cell);
            }
        }

        const toLoad: number[] = [];
        for (const cell of neededCells) {
            if (neighbourID(tileID, cell)) toLoad.push(cell);
            else tiles.set(cell, null);
        }
        const loaded = await Promise.all(toLoad.map((cell) => loadTile(neighbourID(tileID, cell))));
        if (signal) throwIfAborted(signal);
        for (let i = 0; i < loaded.length; i++) {
            const result = loaded[i];
            if (result) tiles.set(toLoad[i], result);
            else unavailable.add(toLoad[i]);
        }

        pending = [];
        for (const [building, cells] of missing) {
            if (cells.some((cell) => unavailable.has(cell))) continue;
            for (const cell of cells) building.pieces.set(cell, piecesIn(cell, building.sourceLayerId, building.id));
            pending.push(building);
        }
    }

    for (const {sourceLayerId, id, pieces} of gathered) {
        const outline = outlineOf(pieces, buffer);
        (outlines[sourceLayerId] ??= Object.create(null))[id] = outline.length < 3 ? null : outline;
    }
    return outlines;
}

function piecesByFeature(
    layer: VectorTileLayerLike | undefined,
    sourceLayerId: string,
    ids: Map<string, Pieces>,
    buffer: number,
    promoteId: PromoteIdSpecification | undefined,
): Map<string, Pieces> {
    const pieces = new Map<string, Pieces>();
    if (!layer) return pieces;

    for (let i = 0; i < layer.length; i++) {
        const feature = layer.feature(i);
        const id = getFeatureId(feature, sourceLayerId, promoteId);
        if (feature.type !== 3 || id == null || !ids.has(String(id))) continue;

        const geometry = loadGeometry(feature);
        if (isStrictlyInsideTile(geometry)) continue;
        addPieces(pieces, String(id), geometry, buffer);
    }
    return pieces;
}

function neighbourID(tileID: CanonicalTileID, cell: number): CanonicalTileID | null {
    const tilesAcross = 2 ** tileID.z;
    const y = tileID.y + cellDy(cell);
    if (y < 0 || y >= tilesAcross) return null;
    const x = ((tileID.x + cellDx(cell)) % tilesAcross + tilesAcross) % tilesAcross;
    return new CanonicalTileID(tileID.z, x, y);
}

function cellsReached(pieces: Map<number, Pieces>): number[] | null {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [cell, rings] of pieces) {
        const ox = cellDx(cell) * EXTENT;
        const oy = cellDy(cell) * EXTENT;
        for (const ring of rings) {
            for (const p of ring) {
                const x = p.x + ox;
                const y = p.y + oy;
                if (x < minX) minX = x;
                if (y < minY) minY = y;
                if (x > maxX) maxX = x;
                if (y > maxY) maxY = y;
            }
        }
    }
    if (minX > maxX) return null;

    const minCol = Math.ceil(minX / EXTENT) - 1;
    const maxCol = Math.floor(maxX / EXTENT);
    const minRow = Math.ceil(minY / EXTENT) - 1;
    const maxRow = Math.floor(maxY / EXTENT);
    if (maxCol - minCol > 1 || maxRow - minRow > 1) return null;
    if (minCol > 0 || maxCol < 0 || minRow > 0 || maxRow < 0) return null;

    const cells: number[] = [];
    for (let dx = minCol; dx <= maxCol; dx++) {
        for (let dy = minRow; dy <= maxRow; dy++) cells.push(cellIndex(dx, dy));
    }
    return cells;
}

function outlineOf(pieces: Map<number, Pieces>, buffer: number): Point[] {
    const pts: Point[] = [];
    for (const [cell, rings] of pieces) {
        const ox = cellDx(cell) * EXTENT;
        const oy = cellDy(cell) * EXTENT;
        for (const ring of rings) {
            const count = ring.length > 1 && ring[0].equals(ring[ring.length - 1]) ? ring.length - 1 : ring.length;
            if (count === 0) continue;
            for (let i = 0; i < count; i++) {
                const prev = ring[(i + count - 1) % count];
                const curr = ring[i];
                const next = ring[(i + 1) % count];
                if (isClipEdge(prev, curr, buffer) || isClipEdge(curr, next, buffer)) continue;
                pts.push(new Point(curr.x + ox, curr.y + oy));
            }
        }
    }
    return sortedFramePoints(pts);
}

/** Transforms outlines from `maxZoomTileID` into the overzoomed `tileID` coordinate space. */
export function outlinesInSlice(outlines: RoofOutlines, maxZoomTileID: CanonicalTileID, tileID: CanonicalTileID): RoofOutlines {
    const scale = 2 ** (tileID.z - maxZoomTileID.z);
    const offsetX = (tileID.x - maxZoomTileID.x * scale) * EXTENT;
    const offsetY = (tileID.y - maxZoomTileID.y * scale) * EXTENT;
    return Object.fromEntries(Object.entries(outlines).map(([layer, byId]) => [
        layer,
        Object.fromEntries(Object.entries(byId).map(([id, outline]) => [
            id,
            outline?.map((p) => new Point(p.x * scale - offsetX, p.y * scale - offsetY)) ?? null,
        ])),
    ]));
}
