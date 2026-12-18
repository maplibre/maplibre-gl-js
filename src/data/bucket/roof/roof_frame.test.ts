import {describe, test, expect} from 'vitest';
import Point from '@mapbox/point-geometry';
import {buildOutlineFrame, buildRoofFrame, convexHull} from './roof_frame.ts';

function rotatedCorner(u: number, v: number): Point {
    const angle = Math.PI / 6;
    return new Point(u * Math.cos(angle) - v * Math.sin(angle), u * Math.sin(angle) + v * Math.cos(angle));
}

describe('convexHull', () => {
    test('drops the reflex corner of an L-shaped ring', () => {
        const ring = [
            new Point(0, 0), new Point(20, 0), new Point(20, 10), new Point(10, 10),
            new Point(10, 20), new Point(0, 20), new Point(0, 0),
        ];

        expect(convexHull(ring).map(({x, y}) => [x, y])).not.toContainEqual([10, 10]);
        expect(convexHull(ring)).toHaveLength(5);
    });
});

describe('buildRoofFrame', () => {
    test('a direction turns the slope axis to face that bearing', () => {
        const footprint = [[new Point(0, 0), new Point(40, 0), new Point(40, 20), new Point(0, 20), new Point(0, 0)]];

        const east = buildRoofFrame(footprint, 90);

        expect(east.axisY[0]).toBeCloseTo(1, 9);
        expect(east.axisY[1]).toBeCloseTo(0, 9);
        expect(east.halfWidth).toBeCloseTo(20, 9);
        expect(east.halfLength).toBeCloseTo(10, 9);
    });

    test('without a direction the ridge follows the long side of a rotated footprint', () => {
        const angle = Math.PI / 6;
        const footprint = [[rotatedCorner(0, 0), rotatedCorner(40, 0), rotatedCorner(40, 10), rotatedCorner(0, 10), rotatedCorner(0, 0)]];

        const frame = buildRoofFrame(footprint, undefined);

        expect(Math.abs(frame.axisX[0] * Math.cos(angle) + frame.axisX[1] * Math.sin(angle))).toBeCloseTo(1, 9);
        expect(frame.halfLength).toBeCloseTo(20, 9);
        expect(frame.halfWidth).toBeCloseTo(5, 9);
        const center = rotatedCorner(20, 5);
        expect(frame.center).toEqual([expect.closeTo(center.x, 9), expect.closeTo(center.y, 9)]);
    });

    test('rotating calipers find the minimum across all edge directions on a large uneven hull', () => {
        const ring = Array.from({length: 157}, (_, i) => {
            const angle = 2 * Math.PI * (i / 157) ** 1.4;
            return rotatedCorner(400 * Math.cos(angle), 90 * Math.sin(angle));
        });
        const candidates = ring.map((a, i) => {
            const b = ring[(i + 1) % ring.length];
            const angle = Math.atan2(b.y - a.y, b.x - a.x);
            const frame = buildRoofFrame([ring], angle * 180 / Math.PI);
            return frame.halfLength * frame.halfWidth;
        });
        const frame = buildRoofFrame([ring], undefined);
        expect(frame.halfLength * frame.halfWidth).toBeCloseTo(Math.min(...candidates), 7);
        expect(frame.halfLength).toBeGreaterThan(frame.halfWidth);
    });

    test('an empty footprint gets a zero-sized frame at the origin', () => {
        expect(buildRoofFrame([], undefined)).toEqual({
            center: [0, 0], axisX: [1, 0], axisY: [expect.closeTo(0, 9), 1], halfLength: 0, halfWidth: 0,
        });

        const facingEast = buildRoofFrame([[]], 90);
        expect(facingEast.center).toEqual([0, 0]);
        expect(facingEast.halfLength).toBe(0);
        expect(facingEast.halfWidth).toBe(0);
        expect(facingEast.axisY[0]).toBeCloseTo(1, 9);
    });
});

describe('buildOutlineFrame', () => {
    test('a shifted outline, in any vertex order, gets the frame of the outline at the origin, shifted', () => {
        const atOrigin = buildRoofFrame([[new Point(0, 0), new Point(20, 0), new Point(20, 20), new Point(0, 20), new Point(0, 0)]], undefined);

        const shuffled = [new Point(4020, 3020), new Point(4000, 3000), new Point(4000, 3020), new Point(4020, 3000)];
        const frame = buildOutlineFrame(shuffled, undefined);

        expect(frame).toEqual({...atOrigin, center: [atOrigin.center[0] + 4000, atOrigin.center[1] + 3000]});
        expect(frame.axisX).toEqual([1, 0]);
    });

    test('direction reaches the frame', () => {
        const outline = [new Point(1000, 500), new Point(1040, 500), new Point(1040, 520), new Point(1000, 520)];

        const facingEast = buildOutlineFrame(outline, 90);
        expect(facingEast.axisY).toEqual([expect.closeTo(1, 9), expect.closeTo(0, 9)]);
        expect(facingEast.halfLength).toBeCloseTo(10, 9);
        expect(facingEast.halfWidth).toBeCloseTo(20, 9);
        expect(facingEast.center).toEqual([expect.closeTo(1020, 9), expect.closeTo(510, 9)]);
    });
});
