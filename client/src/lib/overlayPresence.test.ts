import { beforeAll, describe, expect, it } from 'vitest';

// Unit tests for the overlay-presence counter the Layout shell listens to
// (the FAB / quick-actions get out of the way while ANY overlay is open).
// Dialog and Sheet acquire on open and release on close/unmount; nested
// overlays must each hold one count so the shell reacts only when the LAST
// overlay closes.
//
// The module keeps its depth in a closure and emits window events. The node
// test environment has no `window`, so a minimal stub is installed BEFORE the
// module is imported (dynamic import in beforeAll) — emit() checks `window`
// at call time, and the stub records every event payload.
// Run from the repo root: npx vitest run client/src/lib/overlayPresence.test.ts

interface PresencePayload {
    open: boolean;
    depth: number;
}

const emitted: PresencePayload[] = [];

let acquireOverlayPresence: () => () => void;

beforeAll(async () => {
    (globalThis as { window?: unknown }).window = {
        dispatchEvent: (event: Event) => {
            const detail = (event as CustomEvent<PresencePayload>).detail;
            if (detail && typeof detail.depth === 'number') {
                emitted.push({ open: detail.open, depth: detail.depth });
            }
            return true;
        },
    };
    const mod = await import('./overlayPresence');
    acquireOverlayPresence = mod.acquireOverlayPresence;
});

const last = (): PresencePayload => emitted[emitted.length - 1];

describe('overlayPresence — acquire/release counter', () => {
    it('nested overlays: depth rises 1 → 2, and the shell stays « open » until the LAST release', () => {
        const start = emitted.length;
        const releaseOuter = acquireOverlayPresence();
        const releaseInner = acquireOverlayPresence();
        expect(emitted.slice(start).map((e) => e.depth)).toEqual([1, 2]);
        expect(emitted[start].open).toBe(true);

        // The inner (topmost) sheet closes first: one overlay is still open.
        releaseInner();
        expect(last()).toEqual({ open: true, depth: 1 });

        // The last close is the one that tells the shell « no overlay ».
        releaseOuter();
        expect(last()).toEqual({ open: false, depth: 0 });
    });

    it('release is idempotent: releasing twice never emits twice nor drives depth negative', () => {
        const start = emitted.length;
        const release = acquireOverlayPresence();
        release();
        release();
        release();
        expect(emitted.slice(start).map((e) => e.depth)).toEqual([1, 0]);
        expect(last()).toEqual({ open: false, depth: 0 });
    });

    it('out-of-order closes (outer before inner) still end at depth 0 with open=false', () => {
        const start = emitted.length;
        const releaseOuter = acquireOverlayPresence();
        const releaseInner = acquireOverlayPresence();
        releaseOuter();
        expect(last()).toEqual({ open: true, depth: 1 });
        releaseInner();
        expect(last()).toEqual({ open: false, depth: 0 });
        expect(emitted.slice(start).every((e) => e.depth >= 0 && e.open === (e.depth > 0))).toBe(true);
    });
});
