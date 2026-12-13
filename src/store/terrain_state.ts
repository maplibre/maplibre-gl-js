import type {TerrainSpecification} from '@maplibre/maplibre-gl-style-spec';

/**
 * @internal
 * The state of the map's terrain, as plain data, in the `terrain` field of its {@link MapState}.
 */
export type TerrainState = {
    /** Goes up by one each time a DEM tile of the terrain's source loads. */
    readonly demRevision: number;
    /** The terrain the map was last set to, see `Map.setTerrain`, or null while the map has no terrain. */
    readonly options: TerrainSpecification | null;
    /** Goes up by one each time the terrain is set, also when it is set to what it already was. */
    readonly optionsRevision: number;
};
