import { describe, expect, it } from 'vitest';
import { getScreenOrientationMode } from './screenOrientation';

describe('getScreenOrientationMode', () => {
    it('keeps the existing chrome in portrait and on tall landscape screens', () => {
        expect(getScreenOrientationMode(0, false)).toBe('portrait');
        expect(getScreenOrientationMode(90, false)).toBe('portrait');
        expect(getScreenOrientationMode(270, false)).toBe('portrait');
    });

    it('maps the two phone landscape rotations to mirrored rails', () => {
        expect(getScreenOrientationMode(90, true)).toBe('landscape-90');
        expect(getScreenOrientationMode(270, true)).toBe('landscape-270');
        expect(getScreenOrientationMode(-90, true)).toBe('landscape-270');
        expect(getScreenOrientationMode(450, true)).toBe('landscape-90');
    });

    it('has a usable fallback when the angle is absent or not diagonal', () => {
        expect(getScreenOrientationMode(0, true)).toBe('landscape');
        expect(getScreenOrientationMode(180, true)).toBe('landscape');
        expect(getScreenOrientationMode(Number.NaN, true)).toBe('landscape');
    });
});
