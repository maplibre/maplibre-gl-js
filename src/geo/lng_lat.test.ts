import {describe, test, expect} from 'vitest';
import {earthRadius, LngLat} from '../geo/lng_lat.ts';

describe('LngLat', () => {
    test('constructor', () => {
        expect(new LngLat(0, 0)).toBeInstanceOf(LngLat);

        expect(() => {
            new LngLat(0, -91);
        }).toThrow('Invalid LngLat latitude value: must be between -90 and 90');

        expect(() => {
            new LngLat(0, 91);
        }).toThrow('Invalid LngLat latitude value: must be between -90 and 90');
    });

    test('convert', () => {
        expect(LngLat.convert([0, 10])).toBeInstanceOf(LngLat);
        expect(LngLat.convert({lng: 0, lat: 10})).toBeInstanceOf(LngLat);
        expect(LngLat.convert({lng: 0, lat: 0})).toBeInstanceOf(LngLat);
        expect(LngLat.convert({lon: 0, lat: 10})).toBeInstanceOf(LngLat);
        expect(LngLat.convert({lon: 0, lat: 0})).toBeInstanceOf(LngLat);
        expect(LngLat.convert(new LngLat(0, 0))).toBeInstanceOf(LngLat);
    });

    test('wrap', () => {
        expect(new LngLat(0, 0).wrap()).toEqual({lng: 0, lat: 0});
        expect(new LngLat(10, 20).wrap()).toEqual({lng: 10, lat: 20});
        expect(new LngLat(360, 0).wrap()).toEqual({lng: 0, lat: 0});
        expect(new LngLat(190, 0).wrap()).toEqual({lng: -170, lat: 0});
    });

    test('toArray', () => {
        expect(new LngLat(10, 20).toArray()).toEqual([10, 20]);
    });

    test('toString', () => {
        expect(new LngLat(10, 20).toString()).toBe('LngLat(10, 20)');
    });

    test('distanceTo', () => {
        const newYork = new LngLat(-74.0060, 40.7128);
        const losAngeles = new LngLat(-118.2437, 34.0522);
        const d = newYork.distanceTo(losAngeles); // 3935751.690893987, "true distance" is 3966km
        expect(d > 3935750).toBeTruthy();
        expect(d < 3935752).toBeTruthy();
    });

    test('distanceTo returns nearly zero for the same point on the antimeridian', () => {
        const d = new LngLat(180, 3).distanceTo(new LngLat(-180, 3));
        expect(d).toBeCloseTo(0, 6);
    });

    test('distanceTo ignores longitude at a pole', () => {
        const d = new LngLat(0, 90).distanceTo(new LngLat(180, 90));
        expect(d).toBeCloseTo(0, 6);
    });

    test('distanceTo resolves centimetres along the equator', () => {
        const d = new LngLat(0, 0).distanceTo(new LngLat(1e-7, 0));
        expect(d).toBeCloseTo(earthRadius * Math.PI / 180 * 1e-7, 8);
    });

    test('distanceTo to pole', () => {
        const newYork = new LngLat(-74.0060, 40.7128);
        const northPole = new LngLat(-135, 90);
        const d = newYork.distanceTo(northPole); // 5480494.158486183 , "true distance" is 5499km
        expect(d > 5480493).toBeTruthy();
        expect(d < 5480495).toBeTruthy();
    });

    test('distanceTo to Null Island', () => {
        const newYork = new LngLat(-74.0060, 40.7128);
        const nullIsland = new LngLat(0, 0);
        const d = newYork.distanceTo(nullIsland); // 8667080.125666846 , "true distance" is 8661km
        expect(d > 8667079).toBeTruthy();
        expect(d < 8667081).toBeTruthy();
    });

    test('distanceTo resolves a small latitude offset from the antipode', () => {
        const d = new LngLat(0, 8).distanceTo(new LngLat(180, -8 + 1e-7));
        expect(d).toBeCloseTo(earthRadius * Math.PI / 180 * (180 - 1e-7), 6);
    });

    test('distanceTo antipodal point', () => {
        const antipode = new LngLat(180, -8);
        const d = new LngLat(0, 8).distanceTo(antipode);
        expect(Number.isNaN(d)).toBe(false);
        expect(d > 20015114).toBeTruthy();
        expect(d < 20015115).toBeTruthy();
    });
});
