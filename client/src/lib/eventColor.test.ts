import { describe, expect, it } from 'vitest';
import { DEFAULT_EVENT_COLOR, memberColor, resolveEventColor } from './eventColor';

const members = [
    { id: 'axel', color: '#3B82F6' },
    { id: 'debo', color: '#EC4899' },
    { id: 'noir', color: '' },
];

describe('memberColor', () => {
    it('returns the color of the first assigned member that has one', () => {
        expect(memberColor(['debo', 'axel'], members)).toBe('#EC4899');
        expect(memberColor(['axel'], members)).toBe('#3B82F6');
    });
    it('skips members without a color and falls back to the default', () => {
        expect(memberColor(['noir'], members)).toBe(DEFAULT_EVENT_COLOR);
        expect(memberColor([], members)).toBe(DEFAULT_EVENT_COLOR);
        expect(memberColor(['inconnu'], members)).toBe(DEFAULT_EVENT_COLOR);
        expect(memberColor(['noir'], members, '#111111')).toBe('#111111');
    });
});

describe('resolveEventColor (B2 — la couleur suit l\'assigné jusqu\'au choix manuel)', () => {
    it('untouched: follows the assignee, and follows assignee changes', () => {
        expect(resolveEventColor({ color: DEFAULT_EVENT_COLOR, colorTouched: false, memberIds: ['axel'], members })).toBe('#3B82F6');
        expect(resolveEventColor({ color: DEFAULT_EVENT_COLOR, colorTouched: false, memberIds: ['debo'], members })).toBe('#EC4899');
        expect(resolveEventColor({ color: DEFAULT_EVENT_COLOR, colorTouched: false, memberIds: [], members })).toBe(DEFAULT_EVENT_COLOR);
    });
    it('touched: the manual pick wins over the assignee', () => {
        expect(resolveEventColor({ color: '#22C55E', colorTouched: true, memberIds: ['axel'], members })).toBe('#22C55E');
    });
    it('choix manuel puis changement d\'assigné (colorTouched remis à false): la couleur suit le nouvel assigné', () => {
        // A manual pick happened earlier (color='#22C55E'), then the assignee
        // changed → the component resets colorTouched=false → the new assignee wins.
        expect(resolveEventColor({ color: '#22C55E', colorTouched: false, memberIds: ['debo'], members })).toBe('#EC4899');
        expect(resolveEventColor({ color: '#22C55E', colorTouched: false, memberIds: [], members })).toBe(DEFAULT_EVENT_COLOR);
    });
});

import { memberLabelColor, softLabelStyle } from './eventColor';

describe('softLabelStyle (H2)', () => {
    it('fond à ~30 % (alpha 4D) et texte dérivé de la même couleur', () => {
        const light = softLabelStyle('#3B82F6', false);
        expect(light.backgroundColor).toBe('#3b82f64d');
        expect(light.color).toMatch(/^#[0-9a-f]{6}$/i);
        // le texte est plus sombre que la couleur d'origine en thème clair
        const lum = (hex: string) => parseInt(hex.slice(5, 7), 16);
        expect(lum(light.color)).toBeLessThan(lum('#3B82F6'));
        const dark = softLabelStyle('#3B82F6', true);
        expect(dark.backgroundColor).toBe('#3b82f64d');
        // ... et plus clair en thème sombre
        expect(lum(dark.color)).toBeGreaterThan(lum('#3B82F6'));
    });

    it('assombrit une couleur claire en light, l\'éclaircit en dark', () => {
        const light = softLabelStyle('#FDE68A', false);
        const dark = softLabelStyle('#FDE68A', true);
        expect(light.color).not.toBe('#fde68a');
        expect(dark.color.toLowerCase() === '#ffffff' || parseInt(dark.color.slice(5, 7), 16) > parseInt('fde68a'.slice(4, 6), 16)).toBe(true); // plus clair que la source
    });

    it('couleur sombre en light → texte très foncé lisible', () => {
        const s = softLabelStyle('#111827', false);
        expect(s.backgroundColor).toBe('#1118274d');
        expect(s.color).toMatch(/^#[0-9a-f]{6}$/i);
    });

    it('repli fond plein + texte contrasté si la couleur n\'est pas parsable', () => {
        expect(softLabelStyle('pas-une-couleur', false)).toEqual({ backgroundColor: 'pas-une-couleur', color: '#000000' });
        expect(softLabelStyle('pas-une-couleur', true)).toEqual({ backgroundColor: 'pas-une-couleur', color: '#FFFFFF' });
    });

    it('accepte les formes #rgb, #rrggbbaa et rgb()', () => {
        expect(softLabelStyle('#fff', false).backgroundColor).toBe('#ffffff4d');
        expect(softLabelStyle('#3B82F6FF', false).backgroundColor).toBe('#3b82f64d');
        expect(softLabelStyle('rgb(59, 130, 246)', false).backgroundColor).toBe('#3b82f64d');
    });

    it('garantit un contraste texte/fond de page >= 3:1 (couleurs extrêmes)', () => {
        // Jaune très pâle en thème clair : le texte dérivé serait illisible → repli fond plein.
        const s = softLabelStyle('#FFFFE0', false);
        const bg = s.backgroundColor.length === 9 ? s.backgroundColor.slice(0, 7) : s.backgroundColor;
        const parse = (hex: string) => ({ r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16) });
        const lum = ({ r, g, b }: { r: number; g: number; b: number }) => {
            const f = (v: number) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
            return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        };
        const lText = lum(parse(s.color));
        const lBg = 1; // page blanche en thème clair
        const ratio = (Math.max(lText, lBg) + 0.05) / (Math.min(lText, lBg) + 0.05);
        expect(ratio).toBeGreaterThanOrEqual(3);
        expect(bg).toBe('#ffffe0'); // fond plein, pas de transparence
    });
});

describe('memberLabelColor (round 1 H2 — l\'étiquette prend la couleur du membre)', () => {
    it('prend la couleur du membre quand elle existe', () => {
        expect(memberLabelColor('#EC4899', '#3B82F6')).toBe('#EC4899');
    });
    it('repli sur la couleur du rdv si le membre n\'a pas de couleur', () => {
        expect(memberLabelColor('', '#3B82F6')).toBe('#3B82F6');
        expect(memberLabelColor('   ', '#3B82F6')).toBe('#3B82F6');
        expect(memberLabelColor(null, '#3B82F6')).toBe('#3B82F6');
        expect(memberLabelColor(undefined, '#3B82F6')).toBe('#3B82F6');
    });
});
