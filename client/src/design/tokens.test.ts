import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compositeOver, contrastRatio, rgbToHex } from '../lib/contrastRatio';

// Guards the PHASE 1 contrast roles of design/tokens.css:
//   --primary        kept for borders/ring/icons (non-text, >= 3:1)
//   --primary-action control fills (label in --primary-foreground, >= 4.5:1)
//   --*-ink          text colours (>= 4.5:1) — primary/warning/success/danger
// The test READS tokens.css and recomputes every WCAG ratio from the parsed
// custom properties, so a token edit that breaks a pair fails here.
// Run from the client directory: npx vitest run src/design/tokens.test.ts
//
// Thresholds: 4.5:1 normal text (WCAG 1.4.3), 3:1 graphical objects and UI
// components (WCAG 1.4.11). Dark action/ink intentionally equal the current
// colours so no dark rendering changes; the tests pin that equality.

const TEXT_AA = 4.5;
const GRAPHICAL = 3;

type Block = Record<string, string>;

// Strip comments first so a leading /* ... */ cannot leak into a selector key.
const css = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

// Parse "selector { --token: value; ... }" blocks. The trailing @media block
// nests a :root rule; it is stored under its own key and never read below.
const blocks = new Map<string, Block>();
for (const match of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const decls: Block = {};
    for (const d of match[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
        decls[d[1]] = d[2].trim();
    }
    blocks.set(match[1].trim(), decls);
}

const block = (selector: string): Block => {
    const b = blocks.get(selector);
    if (!b) throw new Error(`Bloc introuvable dans tokens.css: ${selector}`);
    return b;
};

/** 'rgb triplet' custom property ("216 54 78") -> '#rrggbb'. */
const tokenHex = (b: Block, name: string): string => {
    const raw = b[name];
    if (!raw) throw new Error(`Token ${name} manquant`);
    const parts = raw.split(/\s+/).map(Number);
    if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) {
        throw new Error(`Token ${name} n'est pas un triplet RGB: ${JSON.stringify(raw)}`);
    }
    return rgbToHex([parts[0], parts[1], parts[2]]);
};

const root = block(':root');
const dark = block('.dark');

const ACCENTS = ['blue', 'green', 'violet', 'orange', 'slate'] as const;
const lightAccent = (a: (typeof ACCENTS)[number]) => block(`:root[data-accent='${a}']`);
const darkAccent = (a: (typeof ACCENTS)[number]) => block(`.dark[data-accent='${a}']`);

// Reference backgrounds, derived from the tokens themselves.
const LIGHT_BG = {
    surface: tokenHex(root, '--surface-rgb'),
    background: tokenHex(root, '--background'),
    primarySoft: tokenHex(root, '--primary-soft'),
    surface2: tokenHex(root, '--surface-2-rgb'),
};
const DARK_BG = {
    card: tokenHex(dark, '--card'),
    background: tokenHex(dark, '--background'),
    surface2: tokenHex(dark, '--surface-2-rgb'),
    primarySoft: tokenHex(dark, '--primary-soft'),
};
const lightBackgrounds = Object.values(LIGHT_BG);
const darkBackgrounds = Object.values(DARK_BG);

const INKS = ['--primary-ink', '--warning-ink', '--success-ink', '--danger-ink', '--destructive-ink'] as const;

describe('fonds de référence lus dans tokens.css', () => {
    it('les 4 fonds clairs sont ceux du correctif', () => {
        expect(LIGHT_BG).toEqual({
            surface: '#fcfaf5',
            background: '#f7f2e9',
            primarySoft: '#f7e3de',
            surface2: '#f1e9db',
        });
    });

    it('les fonds sombres correspondent aux tokens dark', () => {
        expect(DARK_BG).toEqual({
            card: '#18181a',
            background: '#0f0f10',
            surface2: '#141415',
            primarySoft: '#2a181b',
        });
    });
});

describe('défaut clair — valeurs des rôles (phase 1)', () => {
    it('pins the exact role colours', () => {
        expect(tokenHex(root, '--primary-action')).toBe('#d8364e');
        expect(tokenHex(root, '--primary-ink')).toBe('#b0364a');
        expect(tokenHex(root, '--warning-ink')).toBe('#806329');
        expect(tokenHex(root, '--success-ink')).toBe('#41724b');
        expect(tokenHex(root, '--danger-ink')).toBe('#a32036');
    });

    it('--primary reste #DC4A60 pour bordures/ring/icônes', () => {
        expect(tokenHex(root, '--primary')).toBe('#dc4a60');
        expect(tokenHex(root, '--ring')).toBe('#dc4a60');
    });
});

describe('défaut clair — encres texte >= 4.5:1 sur les 4 fonds', () => {
    for (const ink of INKS) {
        it(`${ink} (${tokenHex(root, ink)})`, () => {
            for (const bg of lightBackgrounds) {
                expect(contrastRatio(tokenHex(root, ink), bg)).toBeGreaterThanOrEqual(TEXT_AA);
            }
        });
    }
});

describe('défaut clair — primary-action (fond de contrôle)', () => {
    it('le label --primary-foreground est lisible >= 4.5:1 sur action', () => {
        const label = tokenHex(root, '--primary-foreground');
        expect(label).toBe('#ffffff');
        expect(contrastRatio(label, tokenHex(root, '--primary-action'))).toBeGreaterThanOrEqual(TEXT_AA);
    });

    it('action reste percevable >= 3:1 comme objet graphique sur chaque fond', () => {
        for (const bg of lightBackgrounds) {
            expect(contrastRatio(tokenHex(root, '--primary-action'), bg)).toBeGreaterThanOrEqual(GRAPHICAL);
        }
    });
});

describe('défaut clair — --primary conservé en non-texte (>= 3:1, pas pour du texte)', () => {
    it('bordures/ring/icônes passent 3:1 sur les 4 fonds', () => {
        for (const bg of lightBackgrounds) {
            expect(contrastRatio(tokenHex(root, '--primary'), bg)).toBeGreaterThanOrEqual(GRAPHICAL);
        }
    });

    it('documente pourquoi le split action/ink existe : primary en texte échoue 4.5:1', () => {
        expect(contrastRatio(tokenHex(root, '--primary'), LIGHT_BG.surface)).toBeLessThan(TEXT_AA);
    });
});

describe('accents clairs — encres et actions', () => {
    const EXPECTED: Record<(typeof ACCENTS)[number], { ink: string; action: string }> = {
        blue: { ink: '#1d4ed8', action: '#2563eb' },
        green: { ink: '#177245', action: '#1c7a4e' },
        violet: { ink: '#6d3fc0', action: '#7c4dc4' },
        orange: { ink: '#a34d16', action: '#b4551a' },
        slate: { ink: '#475569', action: '#475569' },
    };

    for (const accent of ACCENTS) {
        it(`${accent}: valeurs pinnées`, () => {
            const b = lightAccent(accent);
            expect(tokenHex(b, '--primary-ink')).toBe(EXPECTED[accent].ink);
            expect(tokenHex(b, '--primary-action')).toBe(EXPECTED[accent].action);
        });

        it(`${accent}: ink >= 4.5:1 sur les 4 fonds puis sur son propre soft`, () => {
            const b = lightAccent(accent);
            const ink = tokenHex(b, '--primary-ink');
            for (const bg of lightBackgrounds) {
                expect(contrastRatio(ink, bg)).toBeGreaterThanOrEqual(TEXT_AA);
            }
            expect(contrastRatio(ink, tokenHex(b, '--primary-soft'))).toBeGreaterThanOrEqual(TEXT_AA);
        });

        it(`${accent}: label clair >= 4.5:1 sur action, action >= 3:1 sur les fonds`, () => {
            const b = lightAccent(accent);
            const action = tokenHex(b, '--primary-action');
            expect(contrastRatio(tokenHex(b, '--primary-foreground'), action)).toBeGreaterThanOrEqual(TEXT_AA);
            for (const bg of lightBackgrounds) {
                expect(contrastRatio(action, bg)).toBeGreaterThanOrEqual(GRAPHICAL);
            }
        });
    }
});

describe('--accent-foreground suit l’encre partout', () => {
    it('défaut clair et dark', () => {
        expect(root['--accent-foreground']).toBe(root['--primary-ink']);
        expect(dark['--accent-foreground']).toBe(dark['--primary-ink']);
    });

    for (const accent of ACCENTS) {
        it(`${accent} clair et dark`, () => {
            expect(lightAccent(accent)['--accent-foreground']).toBe(lightAccent(accent)['--primary-ink']);
            expect(darkAccent(accent)['--accent-foreground']).toBe(darkAccent(accent)['--primary-ink']);
        });
    }
});

describe('dark — action/ink reprennent les couleurs actuelles (aucun rendu changé)', () => {
    it('défaut dark : valeurs pinnées et égalité avec les tokens actuels', () => {
        expect(tokenHex(dark, '--primary-action')).toBe('#ee6277');
        expect(tokenHex(dark, '--primary-ink')).toBe('#ee6277');
        expect(tokenHex(dark, '--warning-ink')).toBe('#d6b460');
        expect(tokenHex(dark, '--success-ink')).toBe('#60a670');
        expect(tokenHex(dark, '--danger-ink')).toBe('#ec6e78');
        expect(dark['--primary-action']).toBe(dark['--primary']);
        expect(dark['--primary-ink']).toBe(dark['--primary']);
        expect(dark['--warning-ink']).toBe(dark['--warning']);
        expect(dark['--success-ink']).toBe(dark['--success']);
        expect(dark['--danger-ink']).toBe(dark['--danger']);
    });

    for (const accent of ACCENTS) {
        it(`${accent} dark : action/ink = primary actuel`, () => {
            const b = darkAccent(accent);
            expect(b['--primary-action']).toBe(b['--primary']);
            expect(b['--primary-ink']).toBe(b['--primary']);
        });
    }
});

describe('dark — encres >= 4.5:1 sur les fonds sombres', () => {
    for (const ink of INKS) {
        it(`${ink} (${tokenHex(dark, ink)})`, () => {
            for (const bg of darkBackgrounds) {
                expect(contrastRatio(tokenHex(dark, ink), bg)).toBeGreaterThanOrEqual(TEXT_AA);
            }
        });
    }

    it('le label dark reste lisible sur primary-action', () => {
        expect(contrastRatio(tokenHex(dark, '--primary-foreground'), tokenHex(dark, '--primary-action'))).toBeGreaterThanOrEqual(TEXT_AA);
    });

    for (const accent of ACCENTS) {
        it(`${accent} dark : ink >= 4.5:1 sur les fonds puis sur son soft, label sur action`, () => {
            const b = darkAccent(accent);
            const ink = tokenHex(b, '--primary-ink');
            for (const bg of darkBackgrounds) {
                expect(contrastRatio(ink, bg)).toBeGreaterThanOrEqual(TEXT_AA);
            }
            expect(contrastRatio(ink, tokenHex(b, '--primary-soft'))).toBeGreaterThanOrEqual(TEXT_AA);
            expect(contrastRatio(tokenHex(b, '--primary-foreground'), tokenHex(b, '--primary-action'))).toBeGreaterThanOrEqual(TEXT_AA);
        });
    }
});

describe('btn-primary — label --primary-foreground sur hover ET pressed (défaut + tous accents, clair + dark)', () => {
    // .btn-primary pose le label sur action (repos), hover et pressed ; les
    // trois paires doivent passer AA, pas seulement action.
    const TARGETS: Array<[string, Block]> = [
        ['défaut clair', root],
        ['défaut dark', dark],
    ];
    for (const a of ACCENTS) {
        TARGETS.push([`${a} clair`, lightAccent(a)]);
        TARGETS.push([`${a} dark`, darkAccent(a)]);
    }

    for (const [name, b] of TARGETS) {
        it(`${name} : label >= 4.5:1 sur --primary-hover et --primary-pressed`, () => {
            const label = tokenHex(b, '--primary-foreground');
            expect(contrastRatio(label, tokenHex(b, '--primary-hover'))).toBeGreaterThanOrEqual(TEXT_AA);
            expect(contrastRatio(label, tokenHex(b, '--primary-pressed'))).toBeGreaterThanOrEqual(TEXT_AA);
        });
    }

    it('dark blue/violet pressed : corrections minimales pinnées (teinte HSL conservée)', () => {
        // +1/+2 par canal : translation uniforme des 3 canaux, max/min/delta
        // invariants donc teinte inchangée ; pressed reste plus sombre que hover.
        expect(tokenHex(darkAccent('blue'), '--primary-pressed')).toBe('#3c77ef');
        expect(tokenHex(darkAccent('violet'), '--primary-pressed')).toBe('#8e67d8');
    });

    it('documente les deux échecs corrigés (pressed dark blue 4.46, violet 4.43)', () => {
        expect(contrastRatio('#0a1224', '#3b76ee')).toBeLessThan(TEXT_AA);
        expect(contrastRatio('#160c28', '#8c65d6')).toBeLessThan(TEXT_AA);
    });
});

describe('Badge — encre sur teinte <couleur>/10 >= 4.5:1 (composité comme le navigateur)', () => {
    const SEMANTIC = ['success', 'warning', 'danger', 'destructive'] as const;

    for (const name of SEMANTIC) {
        it(`${name} clair : l’encre passe, l’ancien token échouait`, () => {
            const base = tokenHex(root, `--${name}`);
            const ink = tokenHex(root, `--${name}-ink`);
            const tint = rgbToHex(compositeOver(base, LIGHT_BG.surface, 0.1));
            expect(contrastRatio(base, tint)).toBeLessThan(TEXT_AA); // documented failure
            expect(contrastRatio(ink, tint)).toBeGreaterThanOrEqual(TEXT_AA);
        });

        it(`${name} dark : inchangé et conforme`, () => {
            const base = tokenHex(dark, `--${name}`);
            const ink = tokenHex(dark, `--${name}-ink`);
            const tint = rgbToHex(compositeOver(base, DARK_BG.card, 0.1));
            expect(contrastRatio(ink, tint)).toBeGreaterThanOrEqual(TEXT_AA);
        });
    }
});

describe('anciens motifs fautifs remplacés en phase 1 (documentation)', () => {
    it('amber-500/orange-500/amber-600 en texte ou icône échouent sur fond clair', () => {
        expect(contrastRatio('#f59e0b', LIGHT_BG.surface)).toBeLessThan(GRAPHICAL); // amber-500
        expect(contrastRatio('#f97316', LIGHT_BG.surface)).toBeLessThan(TEXT_AA); // orange-500
        expect(contrastRatio('#d97706', LIGHT_BG.surface)).toBeLessThan(TEXT_AA); // amber-600
    });

    it('les tokens sémantiques en texte échouaient sur fond clair (d’où les encres)', () => {
        expect(contrastRatio(tokenHex(root, '--warning'), LIGHT_BG.surface)).toBeLessThan(TEXT_AA);
        expect(contrastRatio(tokenHex(root, '--success'), LIGHT_BG.surface)).toBeLessThan(TEXT_AA);
    });
});

describe('tailwind.config.js expose les rôles sans casser les classes DEFAULT', () => {
    const configSrc = readFileSync(new URL('../../tailwind.config.js', import.meta.url), 'utf8');

    it('primary garde DEFAULT/foreground/hover/pressed/soft et ajoute action/ink', () => {
        for (const fragment of [
            "DEFAULT: 'rgb(var(--primary) / <alpha-value>)'",
            "foreground: 'rgb(var(--primary-foreground) / <alpha-value>)'",
            "hover: 'rgb(var(--primary-hover) / <alpha-value>)'",
            "pressed: 'rgb(var(--primary-pressed) / <alpha-value>)'",
            "soft: 'rgb(var(--primary-soft) / <alpha-value>)'",
            "action: 'rgb(var(--primary-action) / <alpha-value>)'",
            "ink: 'rgb(var(--primary-ink) / <alpha-value>)'",
        ]) {
            expect(configSrc).toContain(fragment);
        }
    });

    it('success/warning/danger gardent leur DEFAULT et ajoutent ink', () => {
        for (const name of ['success', 'warning', 'danger']) {
            expect(configSrc).toContain(`DEFAULT: 'rgb(var(--${name}) / <alpha-value>)'`);
            expect(configSrc).toContain(`ink: 'rgb(var(--${name}-ink) / <alpha-value>)'`);
        }
    });

    it('destructive garde DEFAULT/foreground et ajoute action/ink', () => {
        for (const fragment of [
            "DEFAULT: 'rgb(var(--destructive) / <alpha-value>)'",
            "foreground: 'rgb(var(--destructive-foreground) / <alpha-value>)'",
            "action: 'rgb(var(--destructive-action) / <alpha-value>)'",
            "ink: 'rgb(var(--destructive-ink) / <alpha-value>)'",
        ]) {
            expect(configSrc).toContain(fragment);
        }
    });

    it('surface-1 reste un alias réel de surface (45 contrôles budget sinon transparents)', () => {
        expect(configSrc).toContain("'surface-1': 'rgb(var(--surface-rgb) / <alpha-value>)'");
    });

    it('boxShadow.card (heroes Kakeibo) et fontSize.h3 (16/24 graisse 600) sont exposés', () => {
        expect(configSrc).toContain("card: 'var(--shadow-surface)'");
        expect(configSrc).toContain("h3: ['16px', { lineHeight: '24px', fontWeight: '600' }]");
    });
});

describe('destructive (phase 3) — rôles action/ink', () => {
    it('valeurs pinnées : ink #A32036 et action #B0364A en clair, --destructive conservé', () => {
        expect(tokenHex(root, '--destructive-ink')).toBe('#a32036');
        expect(tokenHex(root, '--destructive-action')).toBe('#b0364a');
        expect(tokenHex(root, '--destructive')).toBe('#c8434e');
    });

    it('dark : action/ink = destructive actuel (#EC6E78), aucun rendu changé', () => {
        expect(tokenHex(dark, '--destructive-action')).toBe('#ec6e78');
        expect(tokenHex(dark, '--destructive-ink')).toBe('#ec6e78');
        expect(dark['--destructive-action']).toBe(dark['--destructive']);
        expect(dark['--destructive-ink']).toBe(dark['--destructive']);
    });

    it('le label --destructive-foreground est lisible >= 4.5:1 sur --destructive-action (clair ET dark)', () => {
        expect(contrastRatio(tokenHex(root, '--destructive-foreground'), tokenHex(root, '--destructive-action'))).toBeGreaterThanOrEqual(TEXT_AA);
        expect(contrastRatio(tokenHex(dark, '--destructive-foreground'), tokenHex(dark, '--destructive-action'))).toBeGreaterThanOrEqual(TEXT_AA);
    });

    it('action reste percevable >= 3:1 comme objet graphique sur les 4 fonds clairs', () => {
        for (const bg of lightBackgrounds) {
            expect(contrastRatio(tokenHex(root, '--destructive-action'), bg)).toBeGreaterThanOrEqual(GRAPHICAL);
        }
    });

    it('encre sur teinte destructive/10 : le cas MyDay (3.79:1 sur le fond page) est corrigé', () => {
        const base = tokenHex(root, '--destructive');
        const ink = tokenHex(root, '--destructive-ink');
        // Alerte MyDay posée sur le fond page (#F7F2E9), pas sur la carte.
        const tintOnBackground = rgbToHex(compositeOver(base, LIGHT_BG.background, 0.1));
        expect(contrastRatio(base, tintOnBackground)).toBeLessThan(TEXT_AA); // 3.79:1 documenté
        expect(contrastRatio(ink, tintOnBackground)).toBeGreaterThanOrEqual(TEXT_AA);
        const tintOnSurface = rgbToHex(compositeOver(base, LIGHT_BG.surface, 0.1));
        expect(contrastRatio(base, tintOnSurface)).toBeLessThan(TEXT_AA); // 4.03:1 documenté
        expect(contrastRatio(ink, tintOnSurface)).toBeGreaterThanOrEqual(TEXT_AA);
    });
});

describe('heroes Kakeibo — label lisible sur action, sans gradient ni texte atténué', () => {
    for (const file of ['KakeiboView.tsx', 'KakeiboAnnualView.tsx']) {
        it(`${file} utilise primary-action et aucun petit texte en opacity-80/90`, () => {
            const source = readFileSync(new URL(`../pages/budget/${file}`, import.meta.url), 'utf8');
            expect(source).toContain('rounded-card bg-primary-action p-5 text-primary-foreground');
            expect(source).not.toContain('bg-gradient-to-br from-primary/90 to-primary');
            expect(source).not.toMatch(/opacity-(?:80|90)/);
            // The foreground/action ratio itself is pinned above for every
            // light/dark accent; these source guards keep the hero on that pair.
        });
    }
});
