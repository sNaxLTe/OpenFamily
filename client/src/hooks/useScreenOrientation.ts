import { useEffect, useLayoutEffect, useState } from 'react';
import {
    PHONE_LANDSCAPE_QUERY,
    readScreenOrientationMode,
    type ScreenOrientationMode,
} from '../lib/screenOrientation';

/**
 * Phone-landscape chrome mode. The media query limits the rails to short
 * phone viewports; orientation events only choose their mirrored sides.
 * The root attribute also reaches toasts and overlays portaled to body.
 */
export const useScreenOrientation = (): ScreenOrientationMode => {
    const [mode, setMode] = useState<ScreenOrientationMode>(readScreenOrientationMode);

    useEffect(() => {
        const media = window.matchMedia(PHONE_LANDSCAPE_QUERY);
        const orientation = window.screen?.orientation;
        const update = () => setMode(readScreenOrientationMode());

        media.addEventListener('change', update);
        orientation?.addEventListener('change', update);
        // orientationchange covers legacy mobile browsers; resize covers the
        // interval where a browser updates the media query before the angle.
        window.addEventListener('orientationchange', update);
        window.addEventListener('resize', update);
        update();
        return () => {
            media.removeEventListener('change', update);
            orientation?.removeEventListener('change', update);
            window.removeEventListener('orientationchange', update);
            window.removeEventListener('resize', update);
        };
    }, []);

    useLayoutEffect(() => {
        const root = document.documentElement;
        root.dataset.screenOrientation = mode;
        return () => {
            if (root.dataset.screenOrientation === mode) delete root.dataset.screenOrientation;
        };
    }, [mode]);

    return mode;
};
