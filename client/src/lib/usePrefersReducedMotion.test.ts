import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    REDUCED_MOTION_QUERY,
    getReducedMotionServerSnapshot,
    getReducedMotionSnapshot,
    readPrefersReducedMotion,
    subscribeReducedMotion,
    watchPrefersReducedMotion,
    type MediaQueryListLike,
} from './usePrefersReducedMotion';

// Run from the repo root: npx vitest run client/src/lib/usePrefersReducedMotion.test.ts
//
// The project's vitest environment is 'node' (pure helper suites, no jsdom),
// so the hook is tested through its exported useSyncExternalStore wiring —
// the exact functions the React hook runs — against a mocked matchMedia.

interface MockMql extends MediaQueryListLike {
    matches: boolean;
    emit: (matches: boolean) => void;
    listenerCount: () => number;
}

const mockMatchMedia = (initial: boolean, legacy = false): MockMql => {
    const listeners = new Set<(event: { matches: boolean }) => void>();
    const mql: MockMql = {
        matches: initial,
        emit: (matches: boolean) => {
            mql.matches = matches;
            listeners.forEach((listener) => listener({ matches }));
        },
        listenerCount: () => listeners.size,
    };
    if (legacy) {
        mql.addListener = vi.fn((listener) => { listeners.add(listener); });
        mql.removeListener = vi.fn((listener) => { listeners.delete(listener); });
    } else {
        mql.addEventListener = vi.fn((_type, listener) => { listeners.add(listener); });
        mql.removeEventListener = vi.fn((_type, listener) => { listeners.delete(listener); });
    }
    return mql;
};

// Install/remove a fake `window.matchMedia` on globalThis (node has no window).
const installMatchMedia = (mql: MockMql | null) => {
    const g = globalThis as { window?: unknown };
    if (mql === null) {
        delete g.window;
        return;
    }
    const matchMedia = vi.fn((query: string) => {
        expect(query).toBe(REDUCED_MOTION_QUERY);
        return mql;
    });
    g.window = { matchMedia };
};

afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
    vi.restoreAllMocks();
});

describe('readPrefersReducedMotion', () => {
    it('reads the matches flag, false when absent', () => {
        expect(readPrefersReducedMotion({ matches: true })).toBe(true);
        expect(readPrefersReducedMotion({ matches: false })).toBe(false);
        expect(readPrefersReducedMotion(null)).toBe(false);
        expect(readPrefersReducedMotion(undefined)).toBe(false);
    });
});

describe('watchPrefersReducedMotion', () => {
    it('notifies on every change event with the new value', () => {
        const mql = mockMatchMedia(false);
        const onChange = vi.fn();
        watchPrefersReducedMotion(mql, onChange);
        expect(mql.addEventListener).toHaveBeenCalledWith('change', expect.any(Function));
        mql.emit(true);
        mql.emit(false);
        expect(onChange).toHaveBeenNthCalledWith(1, true);
        expect(onChange).toHaveBeenNthCalledWith(2, false);
    });

    it('unsubscribe removes the listener: no further notifications', () => {
        const mql = mockMatchMedia(false);
        const onChange = vi.fn();
        const unsubscribe = watchPrefersReducedMotion(mql, onChange);
        expect(mql.listenerCount()).toBe(1);
        unsubscribe();
        expect(mql.removeEventListener).toHaveBeenCalledWith('change', expect.any(Function));
        expect(mql.listenerCount()).toBe(0);
        mql.emit(true);
        expect(onChange).not.toHaveBeenCalled();
    });

    it('falls back to the legacy addListener API (Safari < 14)', () => {
        const mql = mockMatchMedia(true, /* legacy */ true);
        const onChange = vi.fn();
        const unsubscribe = watchPrefersReducedMotion(mql, onChange);
        expect(mql.addListener).toHaveBeenCalledWith(expect.any(Function));
        mql.emit(false);
        expect(onChange).toHaveBeenCalledWith(false);
        unsubscribe();
        expect(mql.removeListener).toHaveBeenCalledWith(expect.any(Function));
        expect(mql.listenerCount()).toBe(0);
    });

    it('degrades to a no-op when the result has no listener API', () => {
        const onChange = vi.fn();
        const unsubscribe = watchPrefersReducedMotion({ matches: true }, onChange);
        expect(() => unsubscribe()).not.toThrow();
        expect(onChange).not.toHaveBeenCalled();
    });
});

describe('useSyncExternalStore wiring (what usePrefersReducedMotion runs)', () => {
    it('snapshot reads the current mocked matchMedia value', () => {
        const mql = mockMatchMedia(true);
        installMatchMedia(mql);
        expect(getReducedMotionSnapshot()).toBe(true);
        mql.emit(false);
        expect(getReducedMotionSnapshot()).toBe(false);
    });

    it('subscribe notifies when the preference flips, unsubscribe stops it', () => {
        const mql = mockMatchMedia(false);
        installMatchMedia(mql);
        const onChange = vi.fn();
        const unsubscribe = subscribeReducedMotion(onChange);
        mql.emit(true);
        expect(onChange).toHaveBeenCalledTimes(1);
        unsubscribe();
        mql.emit(false);
        expect(onChange).toHaveBeenCalledTimes(1);
    });

    it('without window (SSR / old webview): snapshot false, subscribe no-op, server snapshot false', () => {
        installMatchMedia(null);
        expect(getReducedMotionSnapshot()).toBe(false);
        expect(getReducedMotionServerSnapshot()).toBe(false);
        const unsubscribe = subscribeReducedMotion(vi.fn());
        expect(() => unsubscribe()).not.toThrow();
    });

    it('with a window that has no matchMedia: same safe degradation', () => {
        (globalThis as { window?: unknown }).window = {};
        expect(getReducedMotionSnapshot()).toBe(false);
        expect(() => subscribeReducedMotion(vi.fn())()).not.toThrow();
    });
});
