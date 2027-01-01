import { describe, expect, it } from 'vitest';
import {
    compositeOver,
    contrastRatio,
    contrastRatioOver,
    hexToRgb,
    relativeLuminance,
    rgbToHex,
} from './contrastRatio';

// Run from the repo root: npx vitest run client/src/lib/contrastRatio.test.ts
//
// Guards the LOCAL contrast corrections of the Budget charts and badges
// (pages/Budget.tsx, pages/budget/{AnnualBudgetView,ForecastCard,ReportExplorer}.tsx).
// Backgrounds below mirror client/src/design/tokens.css (--card, --surface-2,
// light and .dark). Thresholds: 4.5:1 normal text (WCAG 1.4.3), 3:1 large text
// and graphical objects such as chart bars (WCAG 1.4.11).

const TEXT_AA = 4.5;
const GRAPHICAL = 3;

const LIGHT_CARD = '#fcfaf5';
const DARK_CARD = '#18181a';
const LIGHT_TRACK = '#f1e9db'; // --surface-2 light (progress-bar track)
const DARK_TRACK = '#141415';  // --surface-2 dark
const LIGHT_PAGE = '#f7f2e9';  // --background light (effective bg of bg-surface-1 rows:
// tailwind.config.js defines surface and surface-2 only, so bg-surface-1 has no rule)
const DARK_PAGE = '#0f0f10';   // --background dark

// Tinted backgrounds exactly as the browser composites bg-<color>/10 over card.
const tint = (fg: string, card: string, alpha: number): string =>
    rgbToHex(compositeOver(fg, card, alpha));

describe('contrastRatio (WCAG reference values)', () => {
    it('black on white is 21, identical colors are 1, and the ratio is symmetric', () => {
        expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 1);
        expect(contrastRatio('#fcfaf5', '#fcfaf5')).toBeCloseTo(1, 5);
        expect(contrastRatio('#059669', LIGHT_CARD)).toBeCloseTo(contrastRatio(LIGHT_CARD, '#059669'), 10);
    });

    it('matches the classic WCAG example (#767676 on white ≈ 4.54)', () => {
        expect(contrastRatio('#767676', '#ffffff')).toBeCloseTo(4.54, 2);
    });

    it('relativeLuminance: black 0, white 1', () => {
        expect(relativeLuminance('#000000')).toBeCloseTo(0, 5);
        expect(relativeLuminance('#ffffff')).toBeCloseTo(1, 5);
    });
});

describe('hexToRgb / rgbToHex / compositeOver', () => {
    it('parses hex with or without #, rejects garbage', () => {
        expect(hexToRgb('#10b981')).toEqual([16, 185, 129]);
        expect(hexToRgb('10b981')).toEqual([16, 185, 129]);
        expect(() => hexToRgb('#12345')).toThrow();
        expect(() => hexToRgb('red')).toThrow();
    });

    it('round-trips rgbToHex', () => {
        expect(rgbToHex([16, 185, 129])).toBe('#10b981');
    });

    it('composites source-over like the browser: 50% black over white = #808080', () => {
        expect(rgbToHex(compositeOver('#000000', '#ffffff', 0.5))).toBe('#808080');
        expect(rgbToHex(compositeOver('#000000', '#ffffff', 0))).toBe('#ffffff');
        expect(rgbToHex(compositeOver('#000000', '#ffffff', 1))).toBe('#000000');
    });

    it('contrastRatioOver measures the COMPOSITED pair (opacity included)', () => {
        // Full black on white passes; the same black at 20% opacity does not.
        expect(contrastRatioOver('#000000', '#ffffff', 1)).toBeGreaterThan(TEXT_AA);
        expect(contrastRatioOver('#000000', '#ffffff', 0.2)).toBeLessThan(GRAPHICAL);
    });
});

describe('chart fills — graphical objects >= 3:1 on BOTH card backgrounds', () => {
    // The corrected palette (was: #10b981 / #f59e0b / light TYPE_COLORS oneOff).
    const fills: Array<[string, string]> = [
        ['income (was #10b981)', '#059669'],
        ['oneOff (was #f59e0b)', '#b45309'],
        ['expenses/recurring (kept)', '#ef4444'],
        ['TYPE expenses recurring (kept)', '#dc2626'],
        ['TYPE income recurring (kept)', '#059669'],
        ['TYPE net recurring (kept)', '#2563eb'],
        ['TYPE oneOff, all types (was #fca5a5/#6ee7b7/#93c5fd)', '#b45309'],
    ];
    for (const [label, color] of fills) {
        it(`${label} ${color}`, () => {
            expect(contrastRatio(color, LIGHT_CARD)).toBeGreaterThanOrEqual(GRAPHICAL);
            expect(contrastRatio(color, DARK_CARD)).toBeGreaterThanOrEqual(GRAPHICAL);
        });
    }

    it('documents why the old colors were replaced (light-theme failures)', () => {
        expect(contrastRatio('#10b981', LIGHT_CARD)).toBeLessThan(GRAPHICAL);
        expect(contrastRatio('#f59e0b', LIGHT_CARD)).toBeLessThan(GRAPHICAL);
        expect(contrastRatio('#fca5a5', LIGHT_CARD)).toBeLessThan(GRAPHICAL);
        expect(contrastRatio('#6ee7b7', LIGHT_CARD)).toBeLessThan(GRAPHICAL);
        expect(contrastRatio('#93c5fd', LIGHT_CARD)).toBeLessThan(GRAPHICAL);
    });

    it('forecast projected bars: the old opacity 0.45 failed; hatch stripes stay perceivable', () => {
        // Old code: fill #10b981/#ef4444/#f59e0b with opacity={0.45}.
        expect(contrastRatioOver('#10b981', LIGHT_CARD, 0.45)).toBeLessThan(GRAPHICAL);
        expect(contrastRatioOver('#f59e0b', LIGHT_CARD, 0.45)).toBeLessThan(GRAPHICAL);
        // New code: full-opacity compliant fill + white diagonal hatch (texture,
        // not color alone, distinguishes projected from realized).
        for (const base of ['#059669', '#ef4444', '#b45309']) {
            expect(contrastRatio('#ffffff', base)).toBeGreaterThanOrEqual(GRAPHICAL);
        }
    });
});

describe('semantic text colors — >= 4.5:1 where corrected', () => {
    it('warning text: local light-theme #7a5c14 (token #c49a45 was 2.50:1)', () => {
        expect(contrastRatio('#c49a45', LIGHT_CARD)).toBeLessThan(TEXT_AA); // documented failure
        expect(contrastRatio('#7a5c14', LIGHT_CARD)).toBeGreaterThanOrEqual(TEXT_AA);
        expect(contrastRatio('#7a5c14', tint('#c49a45', LIGHT_CARD, 0.10))).toBeGreaterThanOrEqual(TEXT_AA);
        // Dark theme keeps the token, which passes on card and on warning/10.
        expect(contrastRatio('#d6b460', DARK_CARD)).toBeGreaterThanOrEqual(TEXT_AA);
        expect(contrastRatio('#d6b460', tint('#d6b460', DARK_CARD, 0.10))).toBeGreaterThanOrEqual(TEXT_AA);
    });

    it('danger text on danger/10: local light-theme #b03a44 (token was 4.03:1 on the tint)', () => {
        const lightTint = tint('#c8434e', LIGHT_CARD, 0.10);
        expect(contrastRatio('#c8434e', lightTint)).toBeLessThan(TEXT_AA); // documented failure
        expect(contrastRatio('#b03a44', lightTint)).toBeGreaterThanOrEqual(TEXT_AA);
        // On the plain card the token already passes and is kept.
        expect(contrastRatio('#c8434e', LIGHT_CARD)).toBeGreaterThanOrEqual(TEXT_AA);
        // Dark theme keeps the token on its own tint.
        expect(contrastRatio('#ec6e78', tint('#ec6e78', DARK_CARD, 0.10))).toBeGreaterThanOrEqual(TEXT_AA);
    });

    it('success text: local light-theme #3d7049 (token #4e8a5a was 3.94:1)', () => {
        expect(contrastRatio('#4e8a5a', LIGHT_CARD)).toBeLessThan(TEXT_AA); // documented failure
        expect(contrastRatio('#3d7049', LIGHT_CARD)).toBeGreaterThanOrEqual(TEXT_AA);
        expect(contrastRatio('#3d7049', tint('#4e8a5a', LIGHT_CARD, 0.10))).toBeGreaterThanOrEqual(TEXT_AA);
        expect(contrastRatio('#3d7049', LIGHT_TRACK)).toBeGreaterThanOrEqual(TEXT_AA);
        expect(contrastRatio('#60a670', DARK_CARD)).toBeGreaterThanOrEqual(TEXT_AA);
        expect(contrastRatio('#60a670', tint('#60a670', DARK_CARD, 0.10))).toBeGreaterThanOrEqual(TEXT_AA);
    });

    it('peach text (negative forecast): local light-theme #9c5520 (token was 2.60:1)', () => {
        expect(contrastRatio('#db8a4e', LIGHT_CARD)).toBeLessThan(TEXT_AA); // documented failure
        expect(contrastRatio('#9c5520', LIGHT_CARD)).toBeGreaterThanOrEqual(TEXT_AA);
        expect(contrastRatio('#9c5520', tint('#db8a4e', LIGHT_CARD, 0.05))).toBeGreaterThanOrEqual(TEXT_AA);
        expect(contrastRatio('#e8a474', DARK_CARD)).toBeGreaterThanOrEqual(TEXT_AA);
    });

    it('expense/income toggle: white on the active fill stays >= 4.5:1', () => {
        expect(contrastRatio('#ffffff', '#c8434e')).toBeGreaterThanOrEqual(TEXT_AA); // kept
        expect(contrastRatio('#ffffff', '#4e8a5a')).toBeLessThan(TEXT_AA); // documented failure
        expect(contrastRatio('#ffffff', '#3d7049')).toBeGreaterThanOrEqual(TEXT_AA); // corrected
    });

    it('removing text-danger/60 and /80 opacities: full token passes as icon and text', () => {
        expect(contrastRatioOver('#c8434e', LIGHT_CARD, 0.6)).toBeLessThan(GRAPHICAL); // old icon
        expect(contrastRatio('#c8434e', LIGHT_CARD)).toBeGreaterThanOrEqual(TEXT_AA); // new
    });

    it('EntryRow expense amount: danger-ink token on the page background (was 4.31:1)', () => {
        // bg-surface-1 generates no CSS rule → the row is transparent over
        // --background; text-danger (#c8434e) only reaches 4.31:1 there at
        // text-base bold (normal text). --danger-ink passes in both themes.
        expect(contrastRatio('#c8434e', LIGHT_PAGE)).toBeLessThan(TEXT_AA); // documented failure
        expect(contrastRatio('#a32036', LIGHT_PAGE)).toBeGreaterThanOrEqual(TEXT_AA); // --danger-ink light
        expect(contrastRatio('#a32036', LIGHT_CARD)).toBeGreaterThanOrEqual(TEXT_AA); // also on card
        expect(contrastRatio('#ec6e78', DARK_PAGE)).toBeGreaterThanOrEqual(TEXT_AA); // --danger-ink dark
        expect(contrastRatio('#ec6e78', DARK_CARD)).toBeGreaterThanOrEqual(TEXT_AA);
    });
});

describe('progress-bar fills — graphical objects >= 3:1 against their track', () => {
    it('warning fill corrected to #b45309 (token #c49a45 was 2.16:1 on the track)', () => {
        expect(contrastRatio('#c49a45', LIGHT_TRACK)).toBeLessThan(GRAPHICAL); // documented failure
        expect(contrastRatio('#b45309', LIGHT_TRACK)).toBeGreaterThanOrEqual(GRAPHICAL);
        expect(contrastRatio('#b45309', DARK_TRACK)).toBeGreaterThanOrEqual(GRAPHICAL);
    });

    it('success and danger fills already pass and are kept', () => {
        expect(contrastRatio('#4e8a5a', LIGHT_TRACK)).toBeGreaterThanOrEqual(GRAPHICAL);
        expect(contrastRatio('#c8434e', LIGHT_TRACK)).toBeGreaterThanOrEqual(GRAPHICAL);
    });
});
