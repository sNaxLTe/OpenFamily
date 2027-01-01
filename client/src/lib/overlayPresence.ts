import { useEffect, useState } from 'react';

/**
 * Number of modal overlays currently open in this tab. The layout uses this
 * to get the floating quick-action button out of the way without coupling
 * every page to the navigation shell. Nested overlays are supported: the
 * button comes back only when the LAST overlay closes.
 */
export const OVERLAY_PRESENCE_EVENT = 'openfamily:overlay-presence';

export interface OverlayPresence {
    open: boolean;
    depth: number;
}

let depth = 0;

const emit = (): void => {
    if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
    const detail: OverlayPresence = { open: depth > 0, depth };
    window.dispatchEvent(new CustomEvent<OverlayPresence>(OVERLAY_PRESENCE_EVENT, { detail }));
};

/** Marks one overlay open and returns its idempotent release function. */
export const acquireOverlayPresence = (): (() => void) => {
    depth += 1;
    emit();
    let released = false;
    return () => {
        if (released) return;
        released = true;
        depth = Math.max(0, depth - 1);
        emit();
    };
};

/** Current presence, updated synchronously by overlay mount/unmount effects. */
export const useOverlayPresence = (): OverlayPresence => {
    const [presence, setPresence] = useState<OverlayPresence>({ open: depth > 0, depth });
    useEffect(() => {
        const onChange = (event: Event) => {
            const detail = (event as CustomEvent<OverlayPresence>).detail;
            if (detail && typeof detail.depth === 'number') {
                setPresence({ open: detail.depth > 0, depth: detail.depth });
            }
        };
        setPresence({ open: depth > 0, depth });
        window.addEventListener(OVERLAY_PRESENCE_EVENT, onChange);
        return () => window.removeEventListener(OVERLAY_PRESENCE_EVENT, onChange);
    }, []);
    return presence;
};
