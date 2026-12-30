export const PHONE_LANDSCAPE_QUERY = '(orientation: landscape) and (max-height: 500px)';

export type ScreenOrientationMode = 'portrait' | 'landscape' | 'landscape-90' | 'landscape-270';

/** Map the browser's rotation angle to the two mirrored phone-rail layouts. */
export const getScreenOrientationMode = (
    angle: number,
    isPhoneLandscape: boolean,
): ScreenOrientationMode => {
    if (!isPhoneLandscape) return 'portrait';
    const normalized = Number.isFinite(angle) ? ((Math.trunc(angle) % 360) + 360) % 360 : 0;
    if (normalized === 90) return 'landscape-90';
    if (normalized === 270) return 'landscape-270';
    // A browser without a usable angle still gets the landscape rails. The
    // default matches the 90° layout and is checked on real phones.
    return 'landscape';
};

export const readScreenOrientationMode = (): ScreenOrientationMode => {
    if (typeof window === 'undefined') return 'portrait';
    const screenAngle = window.screen?.orientation?.angle;
    const legacyAngle = (window as unknown as { orientation?: unknown }).orientation;
    const angle = typeof screenAngle === 'number'
        ? screenAngle
        : typeof legacyAngle === 'number' ? legacyAngle : 0;
    return getScreenOrientationMode(
        angle,
        window.matchMedia(PHONE_LANDSCAPE_QUERY).matches,
    );
};
