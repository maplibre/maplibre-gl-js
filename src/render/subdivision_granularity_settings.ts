import {earthRadius} from '../geo/lng_lat.ts';

// Should match actual possible granularity settings from circle_bucket_builder.ts

/**
 * Defines the granularity of subdivision for circles with `circle-pitch-alignment: 'map'` and for heatmap kernels.
 * More subdivision will cause circles to more closely follow the planet's surface.
 *
 * Possible values: 1, 3, 5, 7.
 * Subdivision of 1 results in a simple quad.
 */
export type CircleGranularity = 1 | 3 | 5 | 7;

/**
 * Controls how much subdivision happens for a given type of geometry at different zoom levels.
 */
export class SubdivisionGranularityExpression {
    /**
     * A tile of zoom level 0 will be subdivided to this granularity level.
     * Each subsequent zoom level will have its granularity halved.
     */
    private readonly _baseZoomGranularity: number;

    /**
     * No tile will have granularity level smaller than this.
     */
    private readonly _minGranularity: number;

    constructor(baseZoomGranularity: number, minGranularity: number) {
        if (minGranularity > baseZoomGranularity) {
            throw new Error('Min granularity must not be greater than base granularity.');
        }

        this._baseZoomGranularity = baseZoomGranularity;
        this._minGranularity = minGranularity;
    }

    public getGranularityForZoomLevel(zoomLevel: number): number {
        const divisor = 1 << zoomLevel;
        return Math.max(Math.floor(this._baseZoomGranularity / divisor), this._minGranularity, 1);
    }

    /**
     * Returns how far below the surface of the globe, in meters, a triangle of a tile of this zoom level can reach.
     * Only the vertices of a triangle lie on the surface. The middle of its longest side, the diagonal of a grid cell, is the deepest point.
     */
    public getMaxDepthBelowGlobe(zoomLevel: number): number {
        const cellAngle = 2 * Math.PI / ((1 << zoomLevel) * this.getGranularityForZoomLevel(zoomLevel));
        return earthRadius * (1 - Math.cos(cellAngle * Math.SQRT1_2));
    }
}

/**
 * An object describing how much subdivision should be applied to different types of geometry at different zoom levels.
 */
export class SubdivisionGranularitySetting {
    /**
     * Granularity settings used for fill and fill-extrusion layers (for fill, both polygons and their anti-aliasing outlines).
     */
    public readonly fill: SubdivisionGranularityExpression;

    /**
     * Granularity used for the line layer.
     */
    public readonly line: SubdivisionGranularityExpression;

    /**
     * Granularity used for geometry covering the entire tile: raster tiles, etc.
     */
    public readonly tile: SubdivisionGranularityExpression;

    /**
     * Granularity used for stencil masks for tiles.
     */
    public readonly stencil: SubdivisionGranularityExpression;

    /**
     * Controls the granularity of `pitch-alignment: map` circles and heatmap kernels.
     * More granular circles will more closely follow the map's surface.
     */
    public readonly circle: CircleGranularity;

    constructor(options: {
        /**
         * Granularity settings used for fill and fill-extrusion layers (for fill, both polygons and their anti-aliasing outlines).
         */
        fill: SubdivisionGranularityExpression;
        /**
         * Granularity used for the line layer.
         */
        line: SubdivisionGranularityExpression;
        /**
         * Granularity used for geometry covering the entire tile: stencil masks, raster tiles, etc.
         */
        tile: SubdivisionGranularityExpression;
        /**
         * Granularity used for stencil masks for tiles.
         */
        stencil: SubdivisionGranularityExpression;
        /**
         * Controls the granularity of `pitch-alignment: map` circles and heatmap kernels.
         * More granular circles will more closely follow the map's surface.
         */
        circle: CircleGranularity;
    }) {
        this.fill = options.fill;
        this.line = options.line;
        this.tile = options.tile;
        this.stencil = options.stencil;
        this.circle = options.circle;
    }

    /**
     * Granularity settings that disable subdivision altogether.
     */
    public static readonly noSubdivision: SubdivisionGranularitySetting = new SubdivisionGranularitySetting({
        fill: new SubdivisionGranularityExpression(0, 0),
        line: new SubdivisionGranularityExpression(0, 0),
        tile: new SubdivisionGranularityExpression(0, 0),
        stencil: new SubdivisionGranularityExpression(0, 0),
        circle: 1
    });
}
