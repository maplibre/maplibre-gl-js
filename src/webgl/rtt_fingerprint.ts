import type {OverscaledTileID} from '../tile/tile_id.ts';

/**
 * What a render-to-texture tile's textures differ in from the state this frame would render them from,
 * least to most severe: `zoom` (the same layers and source tiles, evaluated at another zoom), `sourceTiles`
 * (other source tiles under the terrain tile), `visibleLayers` (a layer entered or left its zoom range) and
 * `revision` (the source data changed, or the texture has no fingerprint).
 *
 * @internal
 */
export const RTT_DIFFERENCES = ['none', 'zoom', 'sourceTiles', 'visibleLayers', 'revision'] as const;
export type RTTDifference = typeof RTT_DIFFERENCES[number];

export type RenderStack = {
    layerIds: string;
    sources: string[];
    revisions: Record<string, number>;
};

/**
 * Immutable value describing the state a render-to-texture tile's textures were rendered from: the source
 * tiles drawn into them, the source data revision, the map zoom (zoom-dependent style properties are
 * evaluated then) and the ids of the layers visible at that zoom.
 *
 * @internal
 */
export class RTTFingerprint {
    private readonly _tileKeys: string;
    private readonly _revisions: Record<string, number>;
    private readonly _zoom: number;
    private readonly _layerIds: string;

    constructor(
        coordsBySource: Record<string, OverscaledTileID[]>,
        revisions: Record<string, number>,
        zoom: number,
        layerIds: string
    ) {
        this._tileKeys = Object.keys(coordsBySource)
            .sort()
            .map(source => `${source}:${coordsBySource[source].map(c => c.key).sort().join()}`)
            .join(';');
        this._revisions = revisions;
        this._zoom = zoom;
        this._layerIds = layerIds;
    }

    static fromStack(
        stack: RenderStack,
        tileKey: string,
        coordsAscending: Record<string, Record<string, OverscaledTileID[]>>,
        zoom: number
    ): RTTFingerprint {
        const coordsBySource: Record<string, OverscaledTileID[]> = {};
        for (const source of stack.sources) {
            const coords = coordsAscending[source]?.[tileKey];
            if (coords?.length) coordsBySource[source] = coords;
        }
        return new RTTFingerprint(coordsBySource, stack.revisions, zoom, stack.layerIds);
    }

    /**
     * Whether a layer drawn into the textures uses the source.
     */
    hasSource(sourceId: string): boolean {
        return sourceId in this._revisions;
    }

    /**
     * The most severe difference between this fingerprint and the one the textures were rendered from,
     * `none` when they match. A missing fingerprint counts as a revision difference.
     */
    difference(other: RTTFingerprint | undefined): RTTDifference {
        if (!other) return 'revision';
        for (const key in this._revisions) {
            if (key in other._revisions && this._revisions[key] !== other._revisions[key]) return 'revision';
        }
        if (this._layerIds !== other._layerIds) return 'visibleLayers';
        if (this._tileKeys !== other._tileKeys) return 'sourceTiles';
        return this._zoom === other._zoom ? 'none' : 'zoom';
    }
}
