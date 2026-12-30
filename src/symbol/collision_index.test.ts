import {vi, describe, test, expect} from 'vitest';
import Point from '@mapbox/point-geometry';
import {CollisionIndex} from './collision_index.ts';
import {CanonicalTileID, OverscaledTileID, UnwrappedTileID} from '../tile/tile_id.ts';
import {getCameraMath} from '../camera/camera_math_factory.ts';
import {createTestCamera} from '../util/test/util.ts';

describe('CollisionIndex', () => {
    test('floating point precision', ({onTestFinished}) => {
        const x = 100000.123456, y = 0;
        const {projectedCamera} = createTestCamera({minZoom: 0, maxZoom: 22, minPitch: 0, maxPitch: 60, renderWorldCopies: true, width: 200, height: 200});
        const tile = new UnwrappedTileID(0, new CanonicalTileID(0, 0, 0));
        const projectTileCoordinates = vi.spyOn(getCameraMath(projectedCamera), 'projectTileCoordinates').mockReturnValue({point: new Point(x, y), signedDistanceFromCamera: 1, isOccluded: false});
        onTestFinished(() => projectTileCoordinates.mockRestore());

        const ci = new CollisionIndex(projectedCamera);
        expect(ci.projectAndGetPerspectiveRatio(x, y, tile, null).x).toBeCloseTo(10000212.3456, 10);
    });

    test('rejects pitchWithMap box when an outline point falls behind the camera plane', ({onTestFinished}) => {
        const {projectedCamera} = createTestCamera({minZoom: 0, maxZoom: 22, minPitch: 0, maxPitch: 60, renderWorldCopies: true, width: 200, height: 200});
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        const unwrappedTileID = tileID.toUnwrapped();
        let callIndex = 0;
        const projectTileCoordinates = vi.spyOn(getCameraMath(projectedCamera), 'projectTileCoordinates').mockImplementation(() => {
            callIndex++;
            // Even when perspective projection still lands inside the grid, an outline point with signedDistanceFromCamera <= 0 must be rejected.
            if (callIndex === 5) {
                return {point: new Point(0, 0), signedDistanceFromCamera: -1, isOccluded: false};
            }
            return {point: new Point(0, 0), signedDistanceFromCamera: projectedCamera.cameraToCenterDistance, isOccluded: false};
        });
        onTestFinished(() => projectTileCoordinates.mockRestore());

        const ci = new CollisionIndex(projectedCamera);
        const placed = ci.placeCollisionBox(
            {anchorPointX: 0, anchorPointY: 0, x1: -10, y1: -10, x2: 10, y2: 10},
            'always',
            1,
            tileID,
            unwrappedTileID,
            true,
            true,
            [0, 0]
        );
        expect(placed.placeable).toBe(false);
    });

    test('places pitchWithMap box when all outline points are in front of the camera', ({onTestFinished}) => {
        const {projectedCamera} = createTestCamera({minZoom: 0, maxZoom: 22, minPitch: 0, maxPitch: 60, renderWorldCopies: true, width: 200, height: 200});
        const tileID = new OverscaledTileID(0, 0, 0, 0, 0);
        const unwrappedTileID = tileID.toUnwrapped();
        const projectTileCoordinates = vi.spyOn(getCameraMath(projectedCamera), 'projectTileCoordinates').mockImplementation((_cam, x, y) => {
            return {
                point: new Point(x * 0.001, y * 0.001),
                signedDistanceFromCamera: projectedCamera.cameraToCenterDistance,
                isOccluded: false
            };
        });
        onTestFinished(() => projectTileCoordinates.mockRestore());

        const ci = new CollisionIndex(projectedCamera);
        const placed = ci.placeCollisionBox(
            {anchorPointX: 0, anchorPointY: 0, x1: -10, y1: -10, x2: 10, y2: 10},
            'always',
            1,
            tileID,
            unwrappedTileID,
            true,
            true,
            [0, 0]
        );
        expect(placed.placeable).toBe(true);
    });
});
