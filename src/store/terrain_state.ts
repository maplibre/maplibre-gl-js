/**
 * @internal
 * The state of the map's terrain, as plain data, in the `terrain` field of its {@link MapState}.
 */
export type TerrainState = {
    /**
     * Goes up by one each time a DEM tile of the terrain's source loads. The terrain's tile manager raises it, see
     * {@link TerrainTileManager}.
     */
    readonly demRevision: number;
};
