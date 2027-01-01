// WCAG 2.2 contrast helpers — pure functions, unit-tested in
// contrastRatio.test.ts (node environment, no DOM needed).
//
// They exist so the Budget charts and badges can be checked and corrected
// LOCALLY (chart fills, opacity variants) without touching the global design
// tokens of design/tokens.css. Thresholds used in the app:
//   - normal text:            4.5:1 (WCAG 1.4.3)
//   - large text / UI & chart graphical objects: 3:1 (WCAG 1.4.3 / 1.4.11)

export type Rgb = readonly [number, number, number];

/** '#rrggbb' (leading '#' optional) -> [r, g, b] in 0..255. Throws on garbage. */
export const hexToRgb = (hex: string): Rgb => {
    const match = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
    if (!match) throw new Error(`Invalid hex colour: ${JSON.stringify(hex)}`);
    const n = parseInt(match[1], 16);
    return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
};

export const rgbToHex = (rgb: Rgb): string =>
    `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;

// WCAG sRGB channel linearization.
const linearize = (channel: number): number => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};

/** WCAG relative luminance, 0 (black) .. 1 (white). */
export const relativeLuminance = (hex: string): number => {
    const [r, g, b] = hexToRgb(hex);
    return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
};

/** Symmetric contrast ratio, 1 (identical) .. 21 (black on white). */
export const contrastRatio = (a: string, b: string): number => {
    const la = relativeLuminance(a);
    const lb = relativeLuminance(b);
    const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
    return (hi + 0.05) / (lo + 0.05);
};

/**
 * Source-over compositing of a translucent foreground over an opaque
 * background, in sRGB space like the browser does for `opacity` / rgb(... / α).
 * alpha is clamped to 0..1.
 */
export const compositeOver = (fg: string, bg: string, alpha: number): Rgb => {
    const a = Math.min(1, Math.max(0, alpha));
    const f = hexToRgb(fg);
    const b = hexToRgb(bg);
    return [
        a * f[0] + (1 - a) * b[0],
        a * f[1] + (1 - a) * b[1],
        a * f[2] + (1 - a) * b[2],
    ];
};

/**
 * Contrast of a foreground drawn at `alpha` opacity over `bg` against `bg`
 * itself — exactly what a `fillOpacity={alpha}` chart bar or a `text-danger/60`
 * class produces. Lets a test assert the COMPOSITED pair, not the raw hex.
 */
export const contrastRatioOver = (fg: string, bg: string, alpha: number): number =>
    contrastRatio(rgbToHex(compositeOver(fg, bg, alpha)), bg);
