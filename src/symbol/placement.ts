import {CollisionIndex, viewportPadding} from './collision_index.ts';
import {EXTENT} from '../data/extent.ts';
import * as symbolSize from './symbol_size.ts';
import * as projection from './projection.ts';
import {getAnchorJustification} from './symbol_layout.ts';
import {getAnchorAlignment, WritingMode} from './shaping.ts';
import {pixelsToTileUnits} from '../source/pixels_to_tile_units.ts';
import Point from '@mapbox/point-geometry';
import {getOverlapMode, type OverlapMode} from '../style/style_layer/overlap_mode.ts';
import {TextAnchorEnum, type TextAnchor} from '../style/style_layer/variable_text_anchor.ts';
import {translatePosition, warnOnce} from '../util/util.ts';
import {symbolInstance as symbolInstanceLayout} from '../data/bucket/symbol_attributes.ts';
import {getCameraMath} from '../camera/camera_math_factory.ts';
import {toEvaluationFeature} from '../data/evaluation_feature.ts';
import {getSymbolElevation} from './symbol_elevation.ts';

import type {mat4} from 'gl-matrix';
import type {FeatureKey, PlacedBox, PlacedCircles} from './collision_index.ts';
import type {StyleLayer} from '../style/style_layer.ts';
import type {PossiblyEvaluated} from '../style/properties.ts';
import type {SymbolLayoutProps, SymbolLayoutPropsPossiblyEvaluated} from '../style/style_layer/symbol_style_layer_properties.g.ts';
import type {Tile} from '../tile/tile.ts';
import type {SymbolBucket, CollisionArrays, SingleCollisionBox, SymbolBuffers} from '../data/bucket/symbol_bucket.ts';
import type {CollisionBoxArray, CollisionVertexArray, SymbolInstance, TextAnchorOffset} from '../data/array_types.g.ts';
import type {FeatureIndex} from '../data/feature_index.ts';
import type {OverscaledTileID, UnwrappedTileID} from '../tile/tile_id.ts';
import type {Terrain} from '../render/terrain.ts';
import type {ProjectedCamera} from '../camera/projected_camera.ts';
import type {GetElevation} from '../geo/world_types.ts';
import type {FeatureFilter} from '@maplibre/maplibre-gl-style-spec';

class OpacityState {
    opacity: number;
    placed: boolean;
    constructor(prevState: OpacityState, increment: number, placed: boolean, skipFade?: boolean | null) {
        if (prevState) {
            this.opacity = Math.max(0, Math.min(1, prevState.opacity + (prevState.placed ? increment : -increment)));
        } else {
            this.opacity = (skipFade && placed) ? 1 : 0;
        }
        this.placed = placed;
    }
    isHidden(): boolean {
        return this.opacity === 0 && !this.placed;
    }
}

class JointOpacityState {
    text: OpacityState;
    icon: OpacityState;
    constructor(prevState: JointOpacityState, increment: number, placedText: boolean, placedIcon: boolean, skipFade?: boolean | null) {
        this.text = new OpacityState(prevState ? prevState.text : null, increment, placedText, skipFade);
        this.icon = new OpacityState(prevState ? prevState.icon : null, increment, placedIcon, skipFade);
    }
    isHidden(): boolean {
        return this.text.isHidden() && this.icon.isHidden();
    }
}

class JointPlacement {
    text: boolean;
    icon: boolean;
    // skipFade = outside viewport, but within CollisionIndex::viewportPadding px of the edge
    // Because these symbols aren't onscreen yet, we can skip the "fade in" animation,
    // and if a subsequent viewport change brings them into view, they'll be fully
    // visible right away.
    skipFade: boolean;
    constructor(text: boolean, icon: boolean, skipFade: boolean) {
        this.text = text;
        this.icon = icon;
        this.skipFade = skipFade;
    }
}

export class RetainedQueryData {
    bucketInstanceId: number;
    featureIndex: FeatureIndex;
    sourceLayerIndex: number;
    bucketIndex: number;
    tileID: OverscaledTileID;
    featureSortOrder: number[];
    constructor(bucketInstanceId: number,
        featureIndex: FeatureIndex,
        sourceLayerIndex: number,
        bucketIndex: number,
        tileID: OverscaledTileID) {
        this.bucketInstanceId = bucketInstanceId;
        this.featureIndex = featureIndex;
        this.sourceLayerIndex = sourceLayerIndex;
        this.bucketIndex = bucketIndex;
        this.tileID = tileID;
    }
}

type CollisionGroup = {
    ID: number;
    predicate?: (key: FeatureKey) => boolean;
};

class CollisionGroups {
    collisionGroups: {[groupName: string]: CollisionGroup};
    maxGroupID: number;
    crossSourceCollisions: boolean;

    constructor(crossSourceCollisions: boolean) {
        this.crossSourceCollisions = crossSourceCollisions;
        this.maxGroupID = 0;
        this.collisionGroups = {};
    }

    get(sourceID: string): CollisionGroup {
        // The predicate/groupID mechanism allows for arbitrary grouping,
        // but the current interface defines one source == one group when
        // crossSourceCollisions == true.
        if (!this.crossSourceCollisions) {
            if (!this.collisionGroups[sourceID]) {
                const nextGroupID = ++this.maxGroupID;
                this.collisionGroups[sourceID] = {
                    ID: nextGroupID,
                    predicate: (key) => {
                        return key.collisionGroupID === nextGroupID;
                    }
                };
            }
            return this.collisionGroups[sourceID];
        } else {
            return {ID: 0, predicate: null};
        }
    }
}

function calculateVariableLayoutShift(
    anchor: TextAnchor,
    width: number,
    height: number,
    textOffset: [number, number],
    textBoxScale: number
): Point {
    const {horizontalAlign, verticalAlign} = getAnchorAlignment(anchor);
    const shiftX = -(horizontalAlign - 0.5) * width;
    const shiftY = -(verticalAlign - 0.5) * height;
    return new Point(
        shiftX + textOffset[0] * textBoxScale,
        shiftY + textOffset[1] * textBoxScale
    );
}

export type VariableOffset = {
    textOffset: [number, number];
    width: number;
    height: number;
    anchor: TextAnchor;
    textBoxScale: number;
    prevAnchor?: TextAnchor;
};

type TileLayerParameters = {
    bucket: SymbolBucket;
    layout: PossiblyEvaluated<SymbolLayoutProps, SymbolLayoutPropsPossiblyEvaluated>;
    translationText: [number, number];
    translationIcon: [number, number];
    unwrappedTileID: UnwrappedTileID;
    pitchedLabelPlaneMatrix: mat4;
    scale: number;
    textPixelRatio: number;
    holdingForFade: boolean;
    collisionBoxArray: CollisionBoxArray;
    partiallyEvaluatedTextSize: {
        uSize: number;
        uSizeT: number;
    };
    collisionGroup: CollisionGroup;
};

/**
 * What placing a symbol of a bucket part reads besides the symbol itself: the part's parameters, the layout values
 * worked out from them once per part, and the state shared by every symbol placed in the same pass.
 */
type SymbolPlacementContext = TileLayerParameters & {
    textOptional: boolean;
    iconOptional: boolean;
    textOverlapMode: OverlapMode;
    textAlwaysOverlap: boolean;
    iconOverlapMode: OverlapMode;
    rotateWithMap: boolean;
    pitchWithMap: boolean;
    hasIconTextFit: boolean;
    heightAnchorGround: boolean;
    /** Whether text is shown even where it could not be placed, because its overlap settings always allow it. */
    alwaysShowText: boolean;
    /** Whether an icon is shown even where it could not be placed, because its overlap settings always allow it. */
    alwaysShowIcon: boolean;
    tileID: OverscaledTileID;
    getElevation: GetElevation | undefined;
    simpleProjectionMatrix: mat4;
    /** The symbols already placed in this pass, so that a label in more than one tile is placed only once. */
    seenCrossTileIDs: {[k in string | number]: boolean};
    showCollisionBoxes: boolean;
    /** The layer's filter, which has to run again at placement when it reads the camera's pitch, bearing or distance. */
    filter: FeatureFilter;
};

export type BucketPart = {
    sortKey?: number | void;
    symbolInstanceStart: number;
    symbolInstanceEnd: number;
    parameters: TileLayerParameters;
};

export type CrossTileID = string | number;

/** Where `crossTileID` sits within one `SymbolInstanceArray` element, counted in uint32s. */
const CROSS_TILE_ID_UINT32_OFFSET: number =
    symbolInstanceLayout.members.find(member => member.name === 'crossTileID').offset / 4;

/** What the last rewrite of a bucket's opacity buffers read, one entry per symbol. */
type OpacityInputs = {
    crossTileIDs: number[];
    /** True for every symbol whose label another bucket is drawing. */
    duplicates: boolean[];
};

export class Placement {
    projectedCamera: ProjectedCamera;
    terrain: Terrain;
    collisionIndex: CollisionIndex;
    placements: {
        [_ in CrossTileID]: JointPlacement;
    };
    opacities: {
        [_ in CrossTileID]: JointOpacityState;
    };
    variableOffsets: {
        [_ in CrossTileID]: VariableOffset;
    };
    placedOrientations: {
        [_ in CrossTileID]: number;
    };
    commitTime: number;
    prevZoomAdjustment: number;
    lastPlacementChangeTime: number;
    stale: boolean;
    fadeDuration: number;
    retainedQueryData: {
        [_: number]: RetainedQueryData;
    };
    collisionGroups: CollisionGroups;
    prevPlacement: Placement;
    zoomAtLastRecencyCheck: number;
    collisionCircleArrays: {
        [k in any]: number[];
    };
    collisionBoxArrays: Map<number, Map<number, {
        text: number[];
        icon: number[];
    }>>;
    lastOpacityInputs: WeakMap<SymbolBucket, OpacityInputs>;

    constructor(projectedCamera: ProjectedCamera, terrain: Terrain, fadeDuration: number, crossSourceCollisions: boolean, prevPlacement?: Placement) {
        this.projectedCamera = projectedCamera;
        this.terrain = terrain;
        this.collisionIndex = new CollisionIndex(this.projectedCamera);
        this.placements = {};
        this.opacities = {};
        this.variableOffsets = {};
        this.stale = false;
        this.commitTime = 0;
        this.fadeDuration = fadeDuration;
        this.retainedQueryData = {};
        this.collisionGroups = new CollisionGroups(crossSourceCollisions);
        this.collisionCircleArrays = {};
        this.collisionBoxArrays = new Map<number, Map<number, {
            text: number[];
            icon: number[];
        }>>();
        this.lastOpacityInputs = new WeakMap();

        this.prevPlacement = prevPlacement;
        if (prevPlacement) {
            prevPlacement.prevPlacement = undefined; // Only hold on to one placement back
        }

        this.placedOrientations = {};
    }

    private _getTerrainElevationFunc(tileID: OverscaledTileID): GetElevation | undefined {
        const terrain = this.terrain;
        if (!terrain) return undefined;
        return (x: number, y: number) => terrain.getElevation(tileID, x, y);
    }

    /**
     * Whether a symbol passes its layer's filter for the current pitch, bearing and distance from the camera.
     *
     * Such a filter can't be applied when the tile is built, since the camera keeps moving, so it runs here on every
     * placement instead. Zoom is still the tile's zoom, as for any other filter.
     *
     * `distance-from-camera` is how far the symbol is from the camera, measured along the camera's view and relative to
     * the center of the map: 1 at the center and everywhere on a map without pitch, 2 twice as far as the center and 0.5
     * half as far. The symbol is measured at the elevation it is drawn at, which takes in the terrain and its
     * `symbol-height-offset`.
     */
    private _passesCameraFilter(context: SymbolPlacementContext, symbolInstance: SymbolInstance): boolean {
        const {filter, bucket, unwrappedTileID, getElevation, heightAnchorGround} = context;
        const {featureIndex, sourceLayerIndex, tileID} = this.retainedQueryData[bucket.bucketInstanceId];
        const vtLayers = featureIndex.loadVTLayers();
        const sourceLayer = vtLayers[featureIndex.sourceLayerCoder.decode(sourceLayerIndex)];
        const feature = toEvaluationFeature(sourceLayer.feature(symbolInstance.featureIndex), filter.needGeometry);
        const {anchorX, anchorY, heightOffset} = symbolInstance;
        const elevation = getSymbolElevation(getElevation, anchorX, anchorY, heightOffset, heightAnchorGround);
        const projected = getCameraMath(this.projectedCamera).projectTileCoordinates(this.projectedCamera, anchorX, anchorY, unwrappedTileID, elevation);
        const globals = {
            zoom: tileID.overscaledZ,
            pitch: this.projectedCamera.pitch,
            bearing: this.projectedCamera.bearing,
            distanceFromCamera: projected.signedDistanceFromCamera / this.projectedCamera.cameraToCenterDistance
        };
        return filter.filter(globals, feature, tileID.canonical);
    }

    getBucketParts(results: BucketPart[], styleLayer: StyleLayer, tile: Tile, sortAcrossTiles: boolean): void {
        const symbolBucket = (tile.getBucket(styleLayer) as SymbolBucket);
        const bucketFeatureIndex = tile.latestFeatureIndex;
        if (!symbolBucket || !bucketFeatureIndex || styleLayer.id !== symbolBucket.layerIds[0])
            return;

        const collisionBoxArray = tile.collisionBoxArray;

        const layout = symbolBucket.layers[0].layout;
        const paint = symbolBucket.layers[0].paint;

        const scale = Math.pow(2, this.projectedCamera.zoom - tile.tileID.overscaledZ);
        const textPixelRatio = tile.tileSize / EXTENT;

        const unwrappedTileID = tile.tileID.toUnwrapped();

        const rotateWithMap = layout.get('text-rotation-alignment') === 'map';
        const pixelsToTiles = pixelsToTileUnits(tile, 1, this.projectedCamera.zoom);

        const translationText = translatePosition(
            this.collisionIndex.projectedCamera,
            tile,
            paint.get('text-translate'),
            paint.get('text-translate-anchor'),);

        const translationIcon = translatePosition(
            this.collisionIndex.projectedCamera,
            tile,
            paint.get('icon-translate'),
            paint.get('icon-translate-anchor'),);

        const pitchedLabelPlaneMatrix = projection.getPitchedLabelPlaneMatrix(rotateWithMap, this.projectedCamera, pixelsToTiles);

        // As long as this placement lives, we have to hold onto this bucket's
        // matching FeatureIndex/data for querying purposes
        this.retainedQueryData[symbolBucket.bucketInstanceId] = new RetainedQueryData(
            symbolBucket.bucketInstanceId,
            bucketFeatureIndex,
            symbolBucket.sourceLayerIndex,
            symbolBucket.index,
            tile.tileID
        );

        const parameters: TileLayerParameters = {
            bucket: symbolBucket,
            layout,
            translationText,
            translationIcon,
            unwrappedTileID,
            pitchedLabelPlaneMatrix,
            scale,
            textPixelRatio,
            holdingForFade: tile.holdingForSymbolFade(),
            collisionBoxArray,
            partiallyEvaluatedTextSize: symbolSize.evaluateSizeForZoom(symbolBucket.textSizeData, this.projectedCamera.zoom),
            collisionGroup: this.collisionGroups.get(symbolBucket.sourceID)
        };

        if (sortAcrossTiles) {
            for (const range of symbolBucket.sortKeyRanges) {
                const {sortKey, symbolInstanceStart, symbolInstanceEnd} = range;
                results.push({sortKey, symbolInstanceStart, symbolInstanceEnd, parameters});
            }
        } else {
            results.push({
                symbolInstanceStart: 0,
                symbolInstanceEnd: symbolBucket.symbolInstances.length,
                parameters
            });
        }
    }

    attemptAnchorPlacement(
        textAnchorOffset: TextAnchorOffset,
        textBox: SingleCollisionBox,
        width: number,
        height: number,
        textBoxScale: number,
        rotateWithMap: boolean,
        pitchWithMap: boolean,
        textPixelRatio: number,
        tileID: OverscaledTileID,
        unwrappedTileID: UnwrappedTileID,
        collisionGroup: CollisionGroup,
        textOverlapMode: OverlapMode,
        symbolInstance: SymbolInstance,
        bucket: SymbolBucket,
        orientation: number,
        translationText: [number, number],
        translationIcon: [number, number],
        iconBox?: SingleCollisionBox | null,
        getElevation?: GetElevation,
        simpleProjectionMatrix?: mat4,
        heightOffset?: number,
        heightAnchorGround?: boolean,
    ): {
        shift: Point;
        placedGlyphBoxes: PlacedBox;
    } {

        const anchor = TextAnchorEnum[textAnchorOffset.textAnchor] as TextAnchor;
        const textOffset = [textAnchorOffset.textOffset0, textAnchorOffset.textOffset1] as [number, number];
        const shift = calculateVariableLayoutShift(anchor, width, height, textOffset, textBoxScale);

        const placedGlyphBoxes = this.collisionIndex.placeCollisionBox(
            textBox,
            textOverlapMode,
            textPixelRatio,
            tileID,
            unwrappedTileID,
            pitchWithMap,
            rotateWithMap,
            translationText,
            collisionGroup.predicate,
            getElevation,
            shift,
            simpleProjectionMatrix,
            heightOffset,
            heightAnchorGround,
        );

        if (iconBox) {
            const placedIconBoxes = this.collisionIndex.placeCollisionBox(
                iconBox,
                textOverlapMode,
                textPixelRatio,
                tileID,
                unwrappedTileID,
                pitchWithMap,
                rotateWithMap,
                translationIcon,
                collisionGroup.predicate,
                getElevation,
                shift,
                simpleProjectionMatrix,
                heightOffset,
                heightAnchorGround,
            );
            if (!placedIconBoxes.placeable) return;
        }

        if (placedGlyphBoxes.placeable) {
            let prevAnchor;
            // If this label was placed in the previous placement, record the anchor position
            // to allow us to animate the transition
            if (this.prevPlacement?.variableOffsets[symbolInstance.crossTileID] &&
                this.prevPlacement?.placements[symbolInstance.crossTileID]?.text) {
                prevAnchor = this.prevPlacement.variableOffsets[symbolInstance.crossTileID].anchor;
            }
            if (symbolInstance.crossTileID === 0) throw new Error('symbolInstance.crossTileID can\'t be 0');
            this.variableOffsets[symbolInstance.crossTileID] = {
                textOffset,
                width,
                height,
                anchor,
                textBoxScale,
                prevAnchor
            };
            this.markUsedJustification(bucket, anchor, symbolInstance, orientation);

            if (bucket.allowVerticalPlacement) {
                this.markUsedOrientation(bucket, orientation, symbolInstance);
                this.placedOrientations[symbolInstance.crossTileID] = orientation;
            }

            return {shift, placedGlyphBoxes};
        }
    }

    placeLayerBucketPart(bucketPart: BucketPart, seenCrossTileIDs: {
        [k in string | number]: boolean;
    }, showCollisionBoxes: boolean): void {

        const {bucket, layout, collisionBoxArray} = bucketPart.parameters;

        const textOptional = layout.get('text-optional');
        const iconOptional = layout.get('icon-optional');
        const textOverlapMode = getOverlapMode(layout, 'text-overlap', 'text-allow-overlap');
        const textAlwaysOverlap = textOverlapMode === 'always';
        const iconOverlapMode = getOverlapMode(layout, 'icon-overlap', 'icon-allow-overlap');
        const iconAlwaysOverlap = iconOverlapMode === 'always';
        const rotateWithMap = layout.get('text-rotation-alignment') === 'map';
        const pitchWithMap = layout.get('text-pitch-alignment') === 'map';
        const hasIconTextFit = layout.get('icon-text-fit') !== 'none';
        const zOrderByViewportY = layout.get('symbol-z-order') === 'viewport-y';
        const heightAnchorGround = layout.get('symbol-height-anchor') === 'ground';

        // This logic is similar to the "defaultOpacityState" logic below in updateBucketOpacities
        // If we know a symbol is always supposed to show, force it to be marked visible even if
        // it wasn't placed into the collision index (because some or all of it was outside the range
        // of the collision grid).
        // There is a subtle edge case here we're accepting:
        //  Symbol A has text-allow-overlap: true, icon-allow-overlap: true, icon-optional: false
        //  A's icon is outside the grid, so doesn't get placed
        //  A's text would be inside grid, but doesn't get placed because of icon-optional: false
        //  We still show A because of the allow-overlap settings.
        //  Symbol B has allow-overlap: false, and gets placed where A's text would be
        //  On panning in, there is a short period when Symbol B and Symbol A will overlap
        //  This is the reverse of our normal policy of "fade in on pan", but should look like any other
        //  collision and hopefully not be too noticeable.
        // See https://github.com/mapbox/mapbox-gl-js/issues/7172
        const alwaysShowText = textAlwaysOverlap && (iconAlwaysOverlap || !bucket.hasIconData() || iconOptional);
        const alwaysShowIcon = iconAlwaysOverlap && (textAlwaysOverlap || !bucket.hasTextData() || textOptional);

        if (!bucket.collisionArrays && collisionBoxArray) {
            bucket.deserializeCollisionBoxes(collisionBoxArray);
        }

        const tileID = this.retainedQueryData[bucket.bucketInstanceId].tileID;
        const getElevation = this._getTerrainElevationFunc(tileID);
        const simpleProjectionMatrix = getCameraMath(this.projectedCamera).getFastPathSimpleProjectionMatrix(this.projectedCamera, tileID);

        const context: SymbolPlacementContext = {
            ...bucketPart.parameters,
            textOptional,
            iconOptional,
            textOverlapMode,
            textAlwaysOverlap,
            iconOverlapMode,
            rotateWithMap,
            pitchWithMap,
            hasIconTextFit,
            heightAnchorGround,
            alwaysShowText,
            alwaysShowIcon,
            tileID,
            getElevation,
            simpleProjectionMatrix,
            seenCrossTileIDs,
            showCollisionBoxes,
            filter: bucket.layers[0]._featureFilter
        };

        if (zOrderByViewportY) {
            if (bucketPart.symbolInstanceStart !== 0) throw new Error('bucket.bucketInstanceId should be 0');
            const symbolIndexes = bucket.getSortedSymbolIndexes(-this.projectedCamera.bearingInRadians);
            for (let i = symbolIndexes.length - 1; i >= 0; --i) {
                const symbolIndex = symbolIndexes[i];
                this._placeSymbol(context, bucket.symbolInstances.get(symbolIndex), bucket.collisionArrays[symbolIndex], symbolIndex);
            }
        } else {
            for (let i = bucketPart.symbolInstanceStart; i < bucketPart.symbolInstanceEnd; i++) {
                this._placeSymbol(context, bucket.symbolInstances.get(i), bucket.collisionArrays[i], i);
            }
        }

        bucket.justReloaded = false;
    }

    /**
     * Places one symbol of a bucket part: finds where its text and icon fit, records them in the collision index and
     * stores the outcome in {@link Placement.placements}.
     */
    private _placeSymbol(context: SymbolPlacementContext, symbolInstance: SymbolInstance, collisionArrays: CollisionArrays, symbolIndex: number): void {
        if (context.seenCrossTileIDs[symbolInstance.crossTileID]) return;
        if (context.holdingForFade) {
            // Mark all symbols from this tile as "not placed", but don't add to seenCrossTileIDs, because we don't
            // know yet if we have a duplicate in a parent tile that _should_ be placed.
            this.placements[symbolInstance.crossTileID] = new JointPlacement(false, false, false);
            return;
        }
        if (context.filter.needCamera && !this._passesCameraFilter(context, symbolInstance)) {
            this.placements[symbolInstance.crossTileID] = new JointPlacement(false, false, false);
            context.seenCrossTileIDs[symbolInstance.crossTileID] = true;
            return;
        }

        const symbolHeightOffset = symbolInstance.heightOffset;

        let placeText = false;
        let placeIcon = false;
        let offscreen = true;
        let shift = null;

        let placed: PlacedBox = {box: null, placeable: false, offscreen: null, occluded: false};
        let placedVerticalText = {box: null, placeable: false, offscreen: null};

        let placedGlyphBoxes: PlacedBox = null;
        let placedGlyphCircles: PlacedCircles = null;
        let placedIconBoxes: PlacedBox = null;
        let textFeatureIndex = 0;
        let verticalTextFeatureIndex = 0;
        let iconFeatureIndex = 0;

        if (collisionArrays.textFeatureIndex) {
            textFeatureIndex = collisionArrays.textFeatureIndex;
        } else if (symbolInstance.useRuntimeCollisionCircles) {
            textFeatureIndex = symbolInstance.featureIndex;
        }
        if (collisionArrays.verticalTextFeatureIndex) {
            verticalTextFeatureIndex = collisionArrays.verticalTextFeatureIndex;
        }

        const textBox = collisionArrays.textBox;
        if (textBox) {
            // If start+end indices match, text-variable-anchor is not in play.
            const hasVariableAnchors = symbolInstance.textAnchorOffsetEndIndex !== symbolInstance.textAnchorOffsetStartIndex;
            // If this symbol was in the last placement, prefer placement using same anchor, if it's still available
            let prevAnchor = hasVariableAnchors ? TextAnchorEnum[this.prevPlacement?.variableOffsets[symbolInstance.crossTileID]?.anchor] : null;

            for (const orientation of getTextOrientations(context.bucket, symbolInstance, collisionArrays)) {
                const isVertical = orientation === WritingMode.vertical;
                const collisionTextBox = isVertical ? collisionArrays.verticalTextBox : textBox;
                if (hasVariableAnchors) {
                    const collisionIconBox = isVertical ? collisionArrays.verticalIconBox : collisionArrays.iconBox;
                    const result = this._placeTextAtVariableAnchors(context, symbolInstance, textBox, collisionTextBox, collisionIconBox, orientation, prevAnchor);
                    placed = result.placedBox;
                    shift = result.shift;
                    prevAnchor = result.prevAnchor;
                } else {
                    placed = this._placeTextBox(context, symbolInstance, collisionTextBox, orientation);
                }
                if (isVertical) placedVerticalText = placed;
                if (placed?.placeable) break;
            }

            if (hasVariableAnchors) {
                if (placed) {
                    placeText = placed.placeable;
                    offscreen = placed.offscreen;
                }

                const prevOrientation = this._restorePreviousOrientation(context.bucket, symbolInstance, placed?.placeable);

                // If we didn't get placed, we still need to copy our position from the last placement for
                // fade animations
                if (!placeText && this.prevPlacement) {
                    const prevOffset = this.prevPlacement.variableOffsets[symbolInstance.crossTileID];
                    if (prevOffset) {
                        this.variableOffsets[symbolInstance.crossTileID] = prevOffset;
                        this.markUsedJustification(context.bucket, prevOffset.anchor, symbolInstance, prevOrientation);
                    }
                }
            } else {
                this._restorePreviousOrientation(context.bucket, symbolInstance, placed?.placeable);
            }
        }

        placedGlyphBoxes = placed;
        placeText = placedGlyphBoxes?.placeable;
        offscreen = placedGlyphBoxes?.offscreen;

        if (symbolInstance.useRuntimeCollisionCircles && symbolInstance.centerJustifiedTextSymbolIndex >= 0) {
            const placedSymbol = context.bucket.text.placedSymbolArray.get(symbolInstance.centerJustifiedTextSymbolIndex);
            const fontSize = symbolSize.evaluateSizeForFeature(context.bucket.textSizeData, context.partiallyEvaluatedTextSize, placedSymbol);

            const textPixelPadding = context.layout.get('text-padding');
            const circlePixelDiameter = symbolInstance.collisionCircleDiameter;

            placedGlyphCircles = this.collisionIndex.placeCollisionCircles(
                context.textOverlapMode,
                placedSymbol,
                context.bucket.lineVertexArray,
                context.bucket.glyphOffsetArray,
                fontSize,
                context.unwrappedTileID,
                context.pitchedLabelPlaneMatrix,
                context.showCollisionBoxes,
                context.pitchWithMap,
                context.collisionGroup.predicate,
                circlePixelDiameter,
                textPixelPadding,
                context.translationText,
                context.getElevation
            );

            if (placedGlyphCircles.circles.length && placedGlyphCircles.collisionDetected && !context.showCollisionBoxes) {
                warnOnce('Collisions detected, but collision boxes are not shown');
            }

            // If text-overlap is set to 'always', force "placedCircles" to true
            // In theory there should always be at least one circle placed
            // in this case, but for now quirks in text-anchor
            // and text-offset may prevent that from being true.
            placeText = context.textAlwaysOverlap || (placedGlyphCircles.circles.length > 0 && !placedGlyphCircles.collisionDetected);
            offscreen &&= placedGlyphCircles.offscreen;
        }

        if (collisionArrays.iconFeatureIndex) {
            iconFeatureIndex = collisionArrays.iconFeatureIndex;
        }

        if (collisionArrays.iconBox) {
            const placeIconFeature = iconBox => {
                return this.collisionIndex.placeCollisionBox(
                    iconBox,
                    context.iconOverlapMode,
                    context.textPixelRatio,
                    context.tileID,
                    context.unwrappedTileID,
                    context.pitchWithMap,
                    context.rotateWithMap,
                    context.translationIcon,
                    context.collisionGroup.predicate,
                    context.getElevation,
                    (context.hasIconTextFit && shift) ? shift : undefined,
                    context.simpleProjectionMatrix,
                    symbolHeightOffset,
                    context.heightAnchorGround,
                );
            };

            if (placedVerticalText && placedVerticalText.placeable && collisionArrays.verticalIconBox) {
                placedIconBoxes = placeIconFeature(collisionArrays.verticalIconBox);
                placeIcon = placedIconBoxes.placeable;
            } else {
                placedIconBoxes = placeIconFeature(collisionArrays.iconBox);
                placeIcon = placedIconBoxes.placeable;
            }
            offscreen &&= placedIconBoxes.offscreen;
        }

        const iconWithoutText = context.textOptional ||
            (symbolInstance.numHorizontalGlyphVertices === 0 && symbolInstance.numVerticalGlyphVertices === 0);
        const textWithoutIcon = context.iconOptional || symbolInstance.numIconVertices === 0;

        // Combine the scales for icons and text.
        if (!iconWithoutText && !textWithoutIcon) {
            placeIcon = placeText = placeIcon && placeText;
        } else if (!textWithoutIcon) {
            placeText = placeIcon && placeText;
        } else if (!iconWithoutText) {
            placeIcon &&= placeText;
        }

        const hasTextBox = placeText && placedGlyphBoxes.placeable;
        const hasIconBox = placeIcon && placedIconBoxes.placeable;

        if (hasTextBox) {
            if (placedVerticalText && placedVerticalText.placeable && verticalTextFeatureIndex) {
                this.collisionIndex.insertCollisionBox(
                    placedGlyphBoxes.box,
                    context.textOverlapMode,
                    context.layout.get('text-ignore-placement'),
                    context.bucket.bucketInstanceId,
                    verticalTextFeatureIndex,
                    context.collisionGroup.ID);
            } else {
                this.collisionIndex.insertCollisionBox(
                    placedGlyphBoxes.box,
                    context.textOverlapMode,
                    context.layout.get('text-ignore-placement'),
                    context.bucket.bucketInstanceId,
                    textFeatureIndex,
                    context.collisionGroup.ID);
            }

        }
        if (hasIconBox) {
            this.collisionIndex.insertCollisionBox(
                placedIconBoxes.box,
                context.iconOverlapMode,
                context.layout.get('icon-ignore-placement'),
                context.bucket.bucketInstanceId,
                iconFeatureIndex,
                context.collisionGroup.ID);
        }
        if (placedGlyphCircles) {
            if (placeText) {
                this.collisionIndex.insertCollisionCircles(
                    placedGlyphCircles.circles,
                    context.textOverlapMode,
                    context.layout.get('text-ignore-placement'),
                    context.bucket.bucketInstanceId,
                    textFeatureIndex,
                    context.collisionGroup.ID);
            }
        }

        if (context.showCollisionBoxes) {
            this.storeCollisionData(context.bucket.bucketInstanceId, symbolIndex, collisionArrays, placedGlyphBoxes, placedIconBoxes, placedGlyphCircles);
        }

        if (symbolInstance.crossTileID === 0) throw new Error('symbolInstance.crossTileID can\'t be 0');
        if (context.bucket.bucketInstanceId === 0) throw new Error('context.bucket.bucketInstanceId can\'t be 0');

        // Do not show text or icons that are occluded by the globe, even if overlap mode is 'always'!
        const textVisible: boolean = (placeText || context.alwaysShowText) && !(placedGlyphBoxes?.occluded);
        const iconVisible = (placeIcon || context.alwaysShowIcon) && !(placedIconBoxes?.occluded);
        this.placements[symbolInstance.crossTileID] = new JointPlacement(textVisible, iconVisible, offscreen || context.bucket.justReloaded);
        context.seenCrossTileIDs[symbolInstance.crossTileID] = true;
    }

    /**
     * Places a symbol's text in one orientation at its single anchor, and records the orientation when it fits.
     */
    private _placeTextBox(context: SymbolPlacementContext, symbolInstance: SymbolInstance, collisionTextBox: SingleCollisionBox, orientation: WritingMode): PlacedBox {
        const placedFeature = this.collisionIndex.placeCollisionBox(
            collisionTextBox,
            context.textOverlapMode,
            context.textPixelRatio,
            context.tileID,
            context.unwrappedTileID,
            context.pitchWithMap,
            context.rotateWithMap,
            context.translationText,
            context.collisionGroup.predicate,
            context.getElevation,
            undefined,
            context.simpleProjectionMatrix,
            symbolInstance.heightOffset,
            context.heightAnchorGround,
        );
        if (placedFeature?.placeable) {
            this.markUsedOrientation(context.bucket, orientation, symbolInstance);
            this.placedOrientations[symbolInstance.crossTileID] = orientation;
        }
        return placedFeature;
    }

    /**
     * Places a symbol's text in one orientation at the first of its `text-variable-anchor` anchors that fits.
     *
     * The anchor the symbol had in the previous placement is tried first, in an extra pass, so that a label does not
     * jump between anchors while the map moves. That preference is used up once it fails: the returned `prevAnchor` is
     * what the next orientation's attempt has to start from. When no anchor fits but the box has to be shown anyway,
     * for the collision debug view or because the text always overlaps, a centred box stands in for it, which still
     * lets the globe hide the text.
     */
    private _placeTextAtVariableAnchors(
        context: SymbolPlacementContext,
        symbolInstance: SymbolInstance,
        textBox: SingleCollisionBox,
        collisionTextBox: SingleCollisionBox,
        collisionIconBox: SingleCollisionBox,
        orientation: WritingMode,
        prevAnchor: TextAnchorEnum | null
    ): {placedBox: PlacedBox; shift: Point | null; prevAnchor: TextAnchorEnum | null} {
        const width = collisionTextBox.x2 - collisionTextBox.x1;
        const height = collisionTextBox.y2 - collisionTextBox.y1;
        const textBoxScale = symbolInstance.textBoxScale;
        const variableIconBox = context.hasIconTextFit && (context.iconOverlapMode === 'never') ? collisionIconBox : null;

        let placedBox: PlacedBox = null;
        let placementPasses = (context.textOverlapMode === 'never') ? 1 : 2;
        let overlapMode: OverlapMode = 'never';

        if (prevAnchor) {
            placementPasses++;
        }

        for (let pass = 0; pass < placementPasses; pass++) {
            for (let i = symbolInstance.textAnchorOffsetStartIndex; i < symbolInstance.textAnchorOffsetEndIndex; i++) {
                const textAnchorOffset = context.bucket.textAnchorOffsets.get(i);

                if (prevAnchor && textAnchorOffset.textAnchor !== prevAnchor) {
                    continue;
                }

                const result = this.attemptAnchorPlacement(
                    textAnchorOffset, collisionTextBox, width, height,
                    textBoxScale, context.rotateWithMap, context.pitchWithMap, context.textPixelRatio, context.tileID, context.unwrappedTileID,
                    context.collisionGroup, overlapMode, symbolInstance, context.bucket, orientation, context.translationText, context.translationIcon, variableIconBox, context.getElevation, context.simpleProjectionMatrix, symbolInstance.heightOffset, context.heightAnchorGround);

                if (result) {
                    placedBox = result.placedGlyphBoxes;
                    if (placedBox?.placeable) {
                        return {placedBox, shift: result.shift, prevAnchor};
                    }
                }
            }

            if (prevAnchor) {
                prevAnchor = null;
            } else {
                overlapMode = context.textOverlapMode;
            }
        }

        if (!placedBox && (context.showCollisionBoxes || context.alwaysShowText)) {
            const placedFakeGlyphBox = this.collisionIndex.placeCollisionBox(
                textBox,
                'always', // Skips expensive collision check with already placed boxes
                context.textPixelRatio,
                context.tileID,
                context.unwrappedTileID,
                context.pitchWithMap,
                context.rotateWithMap,
                context.translationText,
                context.collisionGroup.predicate,
                context.getElevation,
                undefined,
                context.simpleProjectionMatrix,
                symbolInstance.heightOffset,
                context.heightAnchorGround,
            );
            placedBox = {
                box: placedFakeGlyphBox.box,
                offscreen: false,
                placeable: false,
                occluded: placedFakeGlyphBox.occluded,
            };
        }

        return {placedBox, shift: null, prevAnchor};
    }

    /**
     * When a symbol that can be set vertically was not placed, keeps the orientation it had in the previous
     * placement so that it fades out the way it was drawn, and returns that orientation.
     */
    private _restorePreviousOrientation(bucket: SymbolBucket, symbolInstance: SymbolInstance, isPlaced: boolean): WritingMode {
        let previousOrientation = WritingMode.horizontal;
        if (bucket.allowVerticalPlacement && !isPlaced && this.prevPlacement) {
            const prevPlacedOrientation = this.prevPlacement.placedOrientations[symbolInstance.crossTileID];
            if (prevPlacedOrientation) {
                this.placedOrientations[symbolInstance.crossTileID] = prevPlacedOrientation;
                previousOrientation = prevPlacedOrientation;
                this.markUsedOrientation(bucket, previousOrientation, symbolInstance);
            }
        }
        return previousOrientation;
    }

    storeCollisionData(bucketInstanceId: number, symbolIndex: number, collisionArrays: CollisionArrays, placedGlyphBoxes: PlacedBox, placedIconBoxes: PlacedBox, placedGlyphCircles: PlacedCircles): void {
        if (collisionArrays.textBox || collisionArrays.iconBox) {
            // Store the actually used collision box for debug draw
            let boxArray: Map<number, {
                text: number[];
                icon: number[];
            }>;

            if (this.collisionBoxArrays.has(bucketInstanceId)) {
                boxArray = this.collisionBoxArrays.get(bucketInstanceId);
            } else {
                boxArray = new Map<number, {
                    text: number[];
                    icon: number[];
                }>();
                this.collisionBoxArrays.set(bucketInstanceId, boxArray);
            }
            let realCollisionBox: {
                text: number[];
                icon: number[];
            };

            if (boxArray.has(symbolIndex)) {
                realCollisionBox = boxArray.get(symbolIndex);
            } else {
                realCollisionBox = {
                    text: null,
                    icon: null
                };
                boxArray.set(symbolIndex, realCollisionBox);
            }

            if (collisionArrays.textBox) {
                realCollisionBox.text = placedGlyphBoxes.box;
            }
            if (collisionArrays.iconBox) {
                realCollisionBox.icon = placedIconBoxes.box;
            }
        }

        if (placedGlyphCircles) {
            let circleArray = this.collisionCircleArrays[bucketInstanceId];

            // Group collision circles together by bucket. Circles can't be pushed forward for rendering yet as the symbol placement
            // for a bucket is not guaranteed to be complete before the commit-function has been called
            if (circleArray === undefined)
                circleArray = this.collisionCircleArrays[bucketInstanceId] = [];

            for (let i = 0; i < placedGlyphCircles.circles.length; i += 4) {
                circleArray.push(placedGlyphCircles.circles[i + 0] - viewportPadding); // x
                circleArray.push(placedGlyphCircles.circles[i + 1] - viewportPadding); // y
                circleArray.push(placedGlyphCircles.circles[i + 2]);                   // radius
                circleArray.push(placedGlyphCircles.collisionDetected ? 1 : 0);        // collisionDetected-flag
            }
        }
    }

    markUsedJustification(bucket: SymbolBucket, placedAnchor: TextAnchor, symbolInstance: SymbolInstance, orientation: number): void {
        const justifications = {
            'left': symbolInstance.leftJustifiedTextSymbolIndex,
            'center': symbolInstance.centerJustifiedTextSymbolIndex,
            'right': symbolInstance.rightJustifiedTextSymbolIndex
        };

        let autoIndex;
        if (orientation === WritingMode.vertical) {
            autoIndex = symbolInstance.verticalPlacedTextSymbolIndex;
        } else {
            autoIndex = justifications[getAnchorJustification(placedAnchor)];
        }

        const indexes = [
            symbolInstance.leftJustifiedTextSymbolIndex,
            symbolInstance.centerJustifiedTextSymbolIndex,
            symbolInstance.rightJustifiedTextSymbolIndex,
            symbolInstance.verticalPlacedTextSymbolIndex
        ];

        for (const index of indexes) {
            if (index >= 0) {
                if (autoIndex >= 0 && index !== autoIndex) {
                    // There are multiple justifications and this one isn't it: shift offscreen
                    bucket.text.placedSymbolArray.get(index).crossTileID = 0;
                } else {
                    // Either this is the chosen justification or the justification is hardwired: use this one
                    bucket.text.placedSymbolArray.get(index).crossTileID = symbolInstance.crossTileID;
                }
            }
        }
    }

    markUsedOrientation(bucket: SymbolBucket, orientation: number, symbolInstance: SymbolInstance): void {
        const horizontal = (orientation === WritingMode.horizontal || orientation === WritingMode.horizontalOnly) ? orientation : 0;
        const vertical = orientation === WritingMode.vertical ? orientation : 0;

        const horizontalIndexes = [
            symbolInstance.leftJustifiedTextSymbolIndex,
            symbolInstance.centerJustifiedTextSymbolIndex,
            symbolInstance.rightJustifiedTextSymbolIndex
        ];

        for (const index of horizontalIndexes) {
            bucket.text.placedSymbolArray.get(index).placedOrientation = horizontal;
        }

        if (symbolInstance.verticalPlacedTextSymbolIndex) {
            bucket.text.placedSymbolArray.get(symbolInstance.verticalPlacedTextSymbolIndex).placedOrientation = vertical;
        }
    }

    commit(now: number): void {
        this.commitTime = now;
        this.zoomAtLastRecencyCheck = this.projectedCamera.zoom;

        const prevPlacement = this.prevPlacement;
        let placementChanged = false;

        this.prevZoomAdjustment = prevPlacement ? prevPlacement.zoomAdjustment(this.projectedCamera.zoom) : 0;
        const increment = prevPlacement ? prevPlacement.symbolFadeChange(now) : 1;

        const prevOpacities = prevPlacement ? prevPlacement.opacities : {};
        const prevOffsets = prevPlacement ? prevPlacement.variableOffsets : {};
        const prevOrientations = prevPlacement ? prevPlacement.placedOrientations : {};

        // add the opacities from the current placement, and copy their current values from the previous placement
        for (const crossTileID in this.placements) {
            const jointPlacement = this.placements[crossTileID];
            const prevOpacity = prevOpacities[crossTileID];
            if (prevOpacity) {
                this.opacities[crossTileID] = new JointOpacityState(prevOpacity, increment, jointPlacement.text, jointPlacement.icon);
                placementChanged ||= jointPlacement.text !== prevOpacity.text.placed;
                placementChanged ||= jointPlacement.icon !== prevOpacity.icon.placed;
            } else {
                this.opacities[crossTileID] = new JointOpacityState(null, increment, jointPlacement.text, jointPlacement.icon, jointPlacement.skipFade);
                placementChanged ||= jointPlacement.text || jointPlacement.icon;
            }
        }

        // copy and update values from the previous placement that aren't in the current placement but haven't finished fading
        for (const crossTileID in prevOpacities) {
            const prevOpacity = prevOpacities[crossTileID];
            if (!this.opacities[crossTileID]) {
                const jointOpacity = new JointOpacityState(prevOpacity, increment, false, false);
                if (!jointOpacity.isHidden()) {
                    this.opacities[crossTileID] = jointOpacity;
                    placementChanged ||= prevOpacity.text.placed;
                    placementChanged ||= prevOpacity.icon.placed;
                }
            }
        }
        for (const crossTileID in prevOffsets) {
            if (!this.variableOffsets[crossTileID] && this.opacities[crossTileID] && !this.opacities[crossTileID].isHidden()) {
                this.variableOffsets[crossTileID] = prevOffsets[crossTileID];
            }
        }

        for (const crossTileID in prevOrientations) {
            if (!this.placedOrientations[crossTileID] && this.opacities[crossTileID] && !this.opacities[crossTileID].isHidden()) {
                this.placedOrientations[crossTileID] = prevOrientations[crossTileID];
            }
        }

        // this.lastPlacementChangeTime is the time of the last commit() that
        // resulted in a placement change -- in other words, the start time of
        // the last symbol fade animation
        if (prevPlacement && prevPlacement.lastPlacementChangeTime === undefined) {
            throw new Error('Last placement time for previous placement is not defined');
        }
        if (placementChanged) {
            this.lastPlacementChangeTime = now;
        } else if (typeof this.lastPlacementChangeTime !== 'number') {
            this.lastPlacementChangeTime = prevPlacement ? prevPlacement.lastPlacementChangeTime : now;
        }
    }

    /** Writes the opacity buffers of `styleLayer`, skipping buckets a rewrite would leave as they are. */
    updateLayerOpacities(styleLayer: StyleLayer, tiles: Tile[]): void {
        const seenCrossTileIDs = {};
        for (const tile of tiles) {
            const symbolBucket = tile.getBucket(styleLayer) as SymbolBucket;
            if (!symbolBucket || !tile.latestFeatureIndex || styleLayer.id !== symbolBucket.layerIds[0]) continue;

            const {duplicates, changed} = this._markDuplicates(symbolBucket, seenCrossTileIDs);
            // Debug geometry and pending collision circles reach the bucket only through a rewrite.
            const hasDebugOutput = Boolean(symbolBucket.hasDebugData()) || symbolBucket.bucketInstanceId in this.collisionCircleArrays;
            if (changed || hasDebugOutput) {
                this.updateBucketOpacities(symbolBucket, tile.tileID, duplicates, tile.collisionBoxArray);
            }

            symbolBucket.sortFeatures(-this.projectedCamera.bearingInRadians);
            if (this.retainedQueryData[symbolBucket.bucketInstanceId]) {
                this.retainedQueryData[symbolBucket.bucketInstanceId].featureSortOrder = symbolBucket.featureSortOrder;
            }
        }
    }

    /**
     * Marks the bucket's symbols whose label an earlier bucket already draws, and claims the rest in `seenCrossTileIDs`.
     * `changed` is false when the marks match the last call, which means the buffers are already up to date.
     */
    _markDuplicates(bucket: SymbolBucket, seenCrossTileIDs: {[k in string | number]: boolean}): {duplicates: boolean[]; changed: boolean} {
        const length = bucket.symbolInstances.length;
        let inputs = this.lastOpacityInputs.get(bucket);
        let changed = false;
        if (!inputs) {
            inputs = {crossTileIDs: new Array<number>(length).fill(0), duplicates: new Array<boolean>(length).fill(false)};
            this.lastOpacityInputs.set(bucket, inputs);
            changed = true;
        }

        const {crossTileIDs, duplicates} = inputs;
        // Straight out of the buffer: `get` builds a struct per symbol.
        const uint32 = bucket.symbolInstances.uint32;
        const stride = bucket.symbolInstances.bytesPerElement / 4;
        for (let s = 0; s < length; s++) {
            const crossTileID = uint32[s * stride + CROSS_TILE_ID_UINT32_OFFSET];
            const duplicate = Boolean(seenCrossTileIDs[crossTileID]);
            seenCrossTileIDs[crossTileID] = true;
            if (crossTileIDs[s] !== crossTileID || duplicates[s] !== duplicate) {
                crossTileIDs[s] = crossTileID;
                duplicates[s] = duplicate;
                changed = true;
            }
        }
        return {duplicates, changed};
    }

    updateBucketOpacities(bucket: SymbolBucket, tileID: OverscaledTileID, duplicates: boolean[], collisionBoxArray?: CollisionBoxArray | null): void {
        if (bucket.hasTextData()) {
            bucket.text.opacityVertexArray.clear();
            bucket.text.hasVisibleVertices = false;
        }
        if (bucket.hasIconData()) {
            bucket.icon.opacityVertexArray.clear();
            bucket.icon.hasVisibleVertices = false;
        }
        if (bucket.hasIconCollisionBoxData()) bucket.iconCollisionBox.collisionVertexArray.clear();
        if (bucket.hasTextCollisionBoxData()) bucket.textCollisionBox.collisionVertexArray.clear();

        const layer = bucket.layers[0];
        const layout = layer.layout;
        const duplicateOpacityState = new JointOpacityState(null, 0, false, false, true);
        const textAllowOverlap = layout.get('text-allow-overlap');
        const iconAllowOverlap = layout.get('icon-allow-overlap');
        const hasVariablePlacement = layer._unevaluatedLayout.hasValue('text-variable-anchor') || layer._unevaluatedLayout.hasValue('text-variable-anchor-offset');
        const rotateWithMap = layout.get('text-rotation-alignment') === 'map';
        const pitchWithMap = layout.get('text-pitch-alignment') === 'map';
        const hasIconTextFit = layout.get('icon-text-fit') !== 'none';
        // If allow-overlap is true, we can show symbols before placement runs on them
        // But we have to wait for placement if we potentially depend on a paired icon/text
        // with allow-overlap: false.
        // See https://github.com/mapbox/mapbox-gl-js/issues/7032
        const defaultOpacityState = new JointOpacityState(null, 0,
            textAllowOverlap && (iconAllowOverlap || !bucket.hasIconData() || layout.get('icon-optional')),
            iconAllowOverlap && (textAllowOverlap || !bucket.hasTextData() || layout.get('text-optional')),
            true);

        if (!bucket.collisionArrays && collisionBoxArray && ((bucket.hasIconCollisionBoxData() || bucket.hasTextCollisionBoxData()))) {
            bucket.deserializeCollisionBoxes(collisionBoxArray);
        }

        const addOpacities = (iconOrText: SymbolBuffers, numVertices: number, opacity: number) => {
            for (let i = 0; i < numVertices / 4; i++) {
                iconOrText.opacityVertexArray.emplaceBack(opacity);
            }
            iconOrText.hasVisibleVertices ||= (opacity !== PACKED_HIDDEN_OPACITY);
        };

        const boxArrays = this.collisionBoxArrays.get(bucket.bucketInstanceId);

        for (let s = 0; s < bucket.symbolInstances.length; s++) {
            const symbolInstance = bucket.symbolInstances.get(s);
            const {
                numHorizontalGlyphVertices,
                numVerticalGlyphVertices,
                crossTileID
            } = symbolInstance;

            const isDuplicate = duplicates[s];

            let opacityState = this.opacities[crossTileID];
            if (isDuplicate) {
                opacityState = duplicateOpacityState;
            } else if (!opacityState) {
                opacityState = defaultOpacityState;
                // store the state so that future placements use it as a starting point
                this.opacities[crossTileID] = opacityState;
            }

            const hasText = numHorizontalGlyphVertices > 0 || numVerticalGlyphVertices > 0;
            const hasIcon = symbolInstance.numIconVertices > 0;

            const placedOrientation = this.placedOrientations[symbolInstance.crossTileID];
            const horizontalHidden = placedOrientation === WritingMode.vertical;
            const verticalHidden = placedOrientation === WritingMode.horizontal || placedOrientation === WritingMode.horizontalOnly;

            if (hasText) {
                const packedOpacity = packOpacity(opacityState.text);
                // Vertical text fades in/out on collision the same way as corresponding
                // horizontal text. Switch between vertical/horizontal should be instantaneous
                const horizontalOpacity = horizontalHidden ? PACKED_HIDDEN_OPACITY : packedOpacity;
                addOpacities(bucket.text, numHorizontalGlyphVertices, horizontalOpacity);
                const verticalOpacity = verticalHidden ? PACKED_HIDDEN_OPACITY : packedOpacity;
                addOpacities(bucket.text, numVerticalGlyphVertices, verticalOpacity);

                // If this label is completely faded, mark it so that we don't have to calculate
                // its position at render time. If this layer has variable placement, shift the various
                // symbol instances appropriately so that symbols from buckets that have yet to be placed
                // offset appropriately.
                const symbolHidden = opacityState.text.isHidden();
                const textSymbolIndexes = [
                    symbolInstance.rightJustifiedTextSymbolIndex,
                    symbolInstance.centerJustifiedTextSymbolIndex,
                    symbolInstance.leftJustifiedTextSymbolIndex
                ];
                for (const index of textSymbolIndexes) {
                    if (index >= 0) {
                        bucket.text.placedSymbolArray.get(index).hidden = symbolHidden || horizontalHidden ? 1 : 0;
                    }
                }

                if (symbolInstance.verticalPlacedTextSymbolIndex >= 0) {
                    bucket.text.placedSymbolArray.get(symbolInstance.verticalPlacedTextSymbolIndex).hidden = symbolHidden || verticalHidden ? 1 : 0;
                }

                const prevOffset = this.variableOffsets[symbolInstance.crossTileID];
                if (prevOffset) {
                    this.markUsedJustification(bucket, prevOffset.anchor, symbolInstance, placedOrientation);
                }

                const prevOrientation = this.placedOrientations[symbolInstance.crossTileID];
                if (prevOrientation) {
                    this.markUsedJustification(bucket, 'left', symbolInstance, prevOrientation);
                    this.markUsedOrientation(bucket, prevOrientation, symbolInstance);
                }
            }

            if (hasIcon) {
                const packedOpacity = packOpacity(opacityState.icon);

                const useHorizontal = !(hasIconTextFit && symbolInstance.verticalPlacedIconSymbolIndex && horizontalHidden);

                if (symbolInstance.placedIconSymbolIndex >= 0) {
                    const horizontalOpacity = useHorizontal ? packedOpacity : PACKED_HIDDEN_OPACITY;
                    addOpacities(bucket.icon, symbolInstance.numIconVertices, horizontalOpacity);
                    bucket.icon.placedSymbolArray.get(symbolInstance.placedIconSymbolIndex).hidden =
                        (opacityState.icon.isHidden() as any);
                }

                if (symbolInstance.verticalPlacedIconSymbolIndex >= 0) {
                    const verticalOpacity = !useHorizontal ? packedOpacity : PACKED_HIDDEN_OPACITY;
                    addOpacities(bucket.icon, symbolInstance.numVerticalIconVertices, verticalOpacity);
                    bucket.icon.placedSymbolArray.get(symbolInstance.verticalPlacedIconSymbolIndex).hidden =
                        (opacityState.icon.isHidden() as any);
                }
            }

            const realBoxes = (boxArrays?.has(s)) ? boxArrays.get(s) : {
                text: null,
                icon: null
            };

            if (bucket.hasIconCollisionBoxData() || bucket.hasTextCollisionBoxData()) {
                const collisionArrays = bucket.collisionArrays[s];
                if (collisionArrays) {
                    let shift = new Point(0, 0);
                    if (collisionArrays.textBox || collisionArrays.verticalTextBox) {
                        let used = true;
                        if (hasVariablePlacement) {
                            const variableOffset = this.variableOffsets[crossTileID];
                            if (variableOffset) {
                                // This will show either the currently placed position or the last
                                // successfully placed position (so you can visualize what collision
                                // just made the symbol disappear, and the most likely place for the
                                // symbol to come back)
                                shift = calculateVariableLayoutShift(variableOffset.anchor,
                                    variableOffset.width,
                                    variableOffset.height,
                                    variableOffset.textOffset,
                                    variableOffset.textBoxScale);
                                if (rotateWithMap) {
                                    shift._rotate(pitchWithMap ? -this.projectedCamera.bearingInRadians : this.projectedCamera.bearingInRadians);
                                }
                            } else {
                                // No offset -> this symbol hasn't been placed since coming on-screen
                                // No single box is particularly meaningful and all of them would be too noisy
                                // Use the center box just to show something's there, but mark it "not used"
                                used = false;
                            }
                        }

                        if (collisionArrays.textBox || collisionArrays.verticalTextBox) {
                            let hidden: boolean;
                            if (collisionArrays.textBox) {
                                hidden = horizontalHidden;
                            }
                            if (collisionArrays.verticalTextBox) {
                                hidden = verticalHidden;
                            }
                            updateCollisionVertices(bucket.textCollisionBox.collisionVertexArray, opacityState.text.placed, !used || hidden, realBoxes.text, shift.x, shift.y);
                        }
                    }

                    if (collisionArrays.iconBox || collisionArrays.verticalIconBox) {
                        const verticalIconUsed = Boolean(!verticalHidden && collisionArrays.verticalIconBox);
                        let hidden: boolean;
                        if (collisionArrays.iconBox) {
                            hidden = verticalIconUsed;
                        }
                        if (collisionArrays.verticalIconBox) {
                            hidden = !verticalIconUsed;
                        }
                        updateCollisionVertices(bucket.iconCollisionBox.collisionVertexArray, opacityState.icon.placed, hidden, realBoxes.icon,
                            hasIconTextFit ? shift.x : 0,
                            hasIconTextFit ? shift.y : 0);
                    }
                }
            }
        }

        if (bucket.hasTextData() && bucket.text.opacityVertexBuffer) {
            bucket.text.opacityVertexBuffer.updateData(bucket.text.opacityVertexArray);
        }
        if (bucket.hasIconData() && bucket.icon.opacityVertexBuffer) {
            bucket.icon.opacityVertexBuffer.updateData(bucket.icon.opacityVertexArray);
        }
        if (bucket.hasIconCollisionBoxData() && bucket.iconCollisionBox.collisionVertexBuffer) {
            bucket.iconCollisionBox.collisionVertexBuffer.updateData(bucket.iconCollisionBox.collisionVertexArray);
        }
        if (bucket.hasTextCollisionBoxData() && bucket.textCollisionBox.collisionVertexBuffer) {
            bucket.textCollisionBox.collisionVertexBuffer.updateData(bucket.textCollisionBox.collisionVertexArray);
        }

        if (bucket.text.opacityVertexArray.length !== bucket.text.layoutVertexArray.length / 4) throw new Error(`bucket.text.opacityVertexArray.length (= ${bucket.text.opacityVertexArray.length}) !== bucket.text.layoutVertexArray.length (= ${bucket.text.layoutVertexArray.length}) / 4`);
        if (bucket.icon.opacityVertexArray.length !== bucket.icon.layoutVertexArray.length / 4) throw new Error(`bucket.icon.opacityVertexArray.length (= ${bucket.icon.opacityVertexArray.length}) !== bucket.icon.layoutVertexArray.length (= ${bucket.icon.layoutVertexArray.length}) / 4`);

        // Push generated collision circles to the bucket for debug rendering
        if (bucket.bucketInstanceId in this.collisionCircleArrays) {
            bucket.collisionCircleArray = this.collisionCircleArrays[bucket.bucketInstanceId];
            delete this.collisionCircleArrays[bucket.bucketInstanceId];
        }
    }

    symbolFadeChange(now: number): number {
        return this.fadeDuration === 0 ?
            1 :
            ((now - this.commitTime) / this.fadeDuration + this.prevZoomAdjustment);
    }

    zoomAdjustment(zoom: number): number {
        // When zooming out quickly, labels can overlap each other. This
        // adjustment is used to reduce the interval between placement calculations
        // and to reduce the fade duration when zooming out quickly. Discovering the
        // collisions more quickly and fading them more quickly reduces the unwanted effect.
        return Math.max(0, (this.projectedCamera.zoom - zoom) / 1.5);
    }

    hasTransitions(now: number): boolean {
        return this.stale ||
            now - this.lastPlacementChangeTime < this.fadeDuration;
    }

    stillRecent(now: number, zoom: number): boolean {
        // The adjustment makes placement more frequent when zooming.
        // This condition applies the adjustment only after the map has
        // stopped zooming. This avoids adding extra jank while zooming.
        const durationAdjustment = this.zoomAtLastRecencyCheck === zoom ?
            (1 - this.zoomAdjustment(zoom)) :
            1;
        this.zoomAtLastRecencyCheck = zoom;

        return this.commitTime + this.fadeDuration * durationAdjustment > now;
    }

    setStale(): void {
        this.stale = true;
    }
}

function updateCollisionVertices(collisionVertexArray: CollisionVertexArray, placed: boolean, notUsed: boolean | number, realBox: number[], shiftX?: number, shiftY?: number) {
    if (!realBox || realBox.length === 0) {
        realBox = [0, 0, 0, 0];
    }

    const tlX = realBox[0] - viewportPadding;
    const tlY = realBox[1] - viewportPadding;
    const brX = realBox[2] - viewportPadding;
    const brY = realBox[3] - viewportPadding;

    collisionVertexArray.emplaceBack(placed ? 1 : 0, notUsed ? 1 : 0, shiftX || 0, shiftY || 0, tlX, tlY);
    collisionVertexArray.emplaceBack(placed ? 1 : 0, notUsed ? 1 : 0, shiftX || 0, shiftY || 0, brX, tlY);
    collisionVertexArray.emplaceBack(placed ? 1 : 0, notUsed ? 1 : 0, shiftX || 0, shiftY || 0, brX, brY);
    collisionVertexArray.emplaceBack(placed ? 1 : 0, notUsed ? 1 : 0, shiftX || 0, shiftY || 0, tlX, brY);
}

// All four vertices for a glyph will have the same opacity state
// So we pack the opacity into a uint8, and then repeat it four times
// to make a single uint32 that we can upload for each glyph in the
// label.
const shift25 = Math.pow(2, 25);
const shift24 = Math.pow(2, 24);
const shift17 = Math.pow(2, 17);
const shift16 = Math.pow(2, 16);
const shift9 = Math.pow(2, 9);
const shift8 = Math.pow(2, 8);
const shift1 = Math.pow(2, 1);
function packOpacity(opacityState: OpacityState): number {
    if (opacityState.opacity === 0 && !opacityState.placed) {
        return PACKED_HIDDEN_OPACITY;
    } else if (opacityState.opacity === 1 && opacityState.placed) {
        return PACKED_VISIBLE_OPACITY;
    }
    const targetBit = opacityState.placed ? 1 : 0;
    const opacityBits = Math.floor(opacityState.opacity * 127);
    return opacityBits * shift25 + targetBit * shift24 +
        opacityBits * shift17 + targetBit * shift16 +
        opacityBits * shift9 + targetBit * shift8 +
        opacityBits * shift1 + targetBit;
}

export const PACKED_HIDDEN_OPACITY = 0;
export const PACKED_VISIBLE_OPACITY = 4294967295;

/**
 * The orientations to try a symbol's text in, in order of preference. Text can be set vertically only when the bucket
 * allows it and the symbol has vertical glyphs and a vertical collision box; every writing mode other than vertical
 * sets it horizontally.
 */
function getTextOrientations(bucket: SymbolBucket, symbolInstance: SymbolInstance, collisionArrays: CollisionArrays): readonly WritingMode[] {
    const canPlaceVertically = bucket.allowVerticalPlacement && symbolInstance.numVerticalGlyphVertices > 0 && collisionArrays.verticalTextBox;
    if (!canPlaceVertically) return HORIZONTAL_ONLY;
    return bucket.writingModes.map(mode => mode === WritingMode.vertical ? WritingMode.vertical : WritingMode.horizontal);
}

/** The orientations of text that cannot be set vertically, shared so that placing a symbol allocates nothing for them. */
const HORIZONTAL_ONLY: readonly WritingMode[] = [WritingMode.horizontal];
