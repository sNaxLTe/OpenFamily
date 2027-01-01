import { useSyncExternalStore } from 'react';

// usePrefersReducedMotion — true when the user asked the OS for reduced
// motion (prefers-reduced-motion: reduce). Drives Recharts'
// isAnimationActive={!reduced} on the Budget charts so vestigial motion is
// never imposed on those users (WCAG 2.3.3 / 2.2 AA "Animation from
// interactions" mindset; design/tokens.css already collapses the CSS motion
// tokens under the same media query).
//
// The hook is a thin useSyncExternalStore wrapper around the pure, exported
// helpers below, so the whole wiring (initial read, change listener,
// unsubscribe, legacy Safari, absent matchMedia) is unit-testable in the
// project's node test environment with a mocked matchMedia — no DOM needed.

export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

/** Structural minimum of window.matchMedia()'s result that this module uses. */
export interface MediaQueryListLike {
    readonly matches: boolean;
    addEventListener?: (type: 'change', listener: (event: { matches: boolean }) => void) => void;
    removeEventListener?: (type: 'change', listener: (event: { matches: boolean }) => void) => void;
    // Safari < 14 legacy API.
    addListener?: (listener: (event: { matches: boolean }) => void) => void;
    removeListener?: (listener: (event: { matches: boolean }) => void) => void;
}

const getMatchMedia = (): MediaQueryListLike | null => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
    return window.matchMedia(REDUCED_MOTION_QUERY);
};

/** Current value read from a matchMedia result; null/undefined -> false. */
export const readPrefersReducedMotion = (mql: MediaQueryListLike | null | undefined): boolean =>
    mql?.matches ?? false;

/**
 * Subscribe to changes of a matchMedia result. Returns the unsubscribe
 * function. Prefers addEventListener, falls back to the legacy addListener,
 * and degrades to a no-op when neither exists (older webviews).
 */
export const watchPrefersReducedMotion = (
    mql: MediaQueryListLike,
    onChange: (reduced: boolean) => void,
): (() => void) => {
    const listener = (event: { matches: boolean }) => onChange(event.matches);
    if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', listener);
        return () => mql.removeEventListener?.('change', listener);
    }
    if (typeof mql.addListener === 'function') {
        mql.addListener(listener);
        return () => mql.removeListener?.(listener);
    }
    return () => {};
};

// ─── useSyncExternalStore wiring (stable module-level identities) ────────────

/** getSnapshot for useSyncExternalStore: the CURRENT preference value. */
export const getReducedMotionSnapshot = (): boolean =>
    readPrefersReducedMotion(getMatchMedia());

/** Server snapshot: no window during SSR, animations stay off-neutral (false). */
export const getReducedMotionServerSnapshot = (): boolean => false;

/** subscribe for useSyncExternalStore: re-render when the preference flips. */
export const subscribeReducedMotion = (onChange: () => void): (() => void) => {
    const mql = getMatchMedia();
    if (!mql) return () => {};
    return watchPrefersReducedMotion(mql, () => onChange());
};

/**
 * React hook: true when reduced motion is requested. Re-renders the component
 * when the user changes the OS setting while the page is open.
 */
export const usePrefersReducedMotion = (): boolean =>
    useSyncExternalStore(
        subscribeReducedMotion,
        getReducedMotionSnapshot,
        getReducedMotionServerSnapshot,
    );
