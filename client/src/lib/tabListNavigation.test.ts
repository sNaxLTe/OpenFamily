import { describe, expect, it } from 'vitest';
import { nextTabIndex } from './tabListNavigation';

// Run from the repo root: npx vitest run client/src/lib/tabListNavigation.test.ts

describe('nextTabIndex (APG tablist keyboard navigation)', () => {
    const COUNT = 4; // Budget / Récurrents / Kakeibo / Explorateur

    it('ArrowRight advances and wraps from the last tab to the first', () => {
        expect(nextTabIndex(0, COUNT, 'ArrowRight')).toBe(1);
        expect(nextTabIndex(2, COUNT, 'ArrowRight')).toBe(3);
        expect(nextTabIndex(3, COUNT, 'ArrowRight')).toBe(0);
    });

    it('ArrowLeft goes back and wraps from the first tab to the last', () => {
        expect(nextTabIndex(2, COUNT, 'ArrowLeft')).toBe(1);
        expect(nextTabIndex(0, COUNT, 'ArrowLeft')).toBe(3);
    });

    it('Home and End jump to the first and last tab', () => {
        expect(nextTabIndex(2, COUNT, 'Home')).toBe(0);
        expect(nextTabIndex(0, COUNT, 'End')).toBe(3);
        expect(nextTabIndex(3, COUNT, 'Home')).toBe(0);
    });

    it('ignores keys that are not tablist navigation keys', () => {
        expect(nextTabIndex(1, COUNT, 'Enter')).toBeNull();
        expect(nextTabIndex(1, COUNT, ' ')).toBeNull();
        expect(nextTabIndex(1, COUNT, 'ArrowUp')).toBeNull();
        expect(nextTabIndex(1, COUNT, 'ArrowDown')).toBeNull();
        expect(nextTabIndex(1, COUNT, 'Tab')).toBeNull();
        expect(nextTabIndex(1, COUNT, 'a')).toBeNull();
    });

    it('returns null for an empty tablist', () => {
        expect(nextTabIndex(0, 0, 'ArrowRight')).toBeNull();
        expect(nextTabIndex(0, 0, 'Home')).toBeNull();
    });

    it('treats an out-of-range current index as 0', () => {
        expect(nextTabIndex(-1, COUNT, 'ArrowRight')).toBe(1);
        expect(nextTabIndex(99, COUNT, 'Home')).toBe(0);
        expect(nextTabIndex(99, COUNT, 'End')).toBe(3);
    });

    it('works with a single tab (always stays on it)', () => {
        expect(nextTabIndex(0, 1, 'ArrowRight')).toBe(0);
        expect(nextTabIndex(0, 1, 'ArrowLeft')).toBe(0);
        expect(nextTabIndex(0, 1, 'End')).toBe(0);
    });
});
