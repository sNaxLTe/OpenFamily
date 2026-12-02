/** Couleur par défaut d'un rendez-vous (champ `color` des appointments). */
export const DEFAULT_EVENT_COLOR = '#DC4A60';

export interface ColorableMember {
    id: string;
    color?: string | null;
}

/**
 * Couleur du premier membre assigné trouvé dans `members` (dans l'ordre de
 * `memberIds`), sinon `fallback`. Base de la "couleur qui suit l'assigné".
 */
export const memberColor = (
    memberIds: readonly string[],
    members: readonly ColorableMember[],
    fallback: string = DEFAULT_EVENT_COLOR
): string => {
    for (const id of memberIds) {
        const m = members.find((mm) => mm.id === id);
        if (m?.color) return m.color;
    }
    return fallback;
};

/**
 * Couleur effective d'un rdv (B2) : si l'utilisateur a choisi une couleur
 * manuellement (`colorTouched`), elle gagne ; sinon la couleur suit le
 * premier membre assigné, sinon le défaut.
 */
export const resolveEventColor = (args: {
    color: string;
    colorTouched: boolean;
    memberIds: readonly string[];
    members: readonly ColorableMember[];
    fallback?: string;
}): string =>
    args.colorTouched
        ? args.color
        : memberColor(args.memberIds, args.members, args.fallback ?? DEFAULT_EVENT_COLOR);

// ── H2: étiquettes « soft » (fond à ~30 %, texte lisible) ────────────────────

interface Rgb { r: number; g: number; b: number }

const parseColor = (color: string): Rgb | null => {
    const c = color.trim();
    let m = /^#([0-9a-f]{3})$/i.exec(c);
    if (m) {
        const h = m[1];
        return {
            r: parseInt(h[0] + h[0], 16),
            g: parseInt(h[1] + h[1], 16),
            b: parseInt(h[2] + h[2], 16),
        };
    }
    m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(c);
    if (m) {
        const h = m[1];
        return {
            r: parseInt(h.slice(0, 2), 16),
            g: parseInt(h.slice(2, 4), 16),
            b: parseInt(h.slice(4, 6), 16),
        };
    }
    m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(c);
    if (m) {
        return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
    }
    return null;
};

const toHex2 = (v: number) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0');
const rgbToHex = ({ r, g, b }: Rgb) => `#${toHex2(r)}${toHex2(g)}${toHex2(b)}`;

const rgbToHsl = ({ r, g, b }: Rgb): [number, number, number] => {
    const rn = r / 255; const gn = g / 255; const bn = b / 255;
    const max = Math.max(rn, gn, bn); const min = Math.min(rn, gn, bn);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h: number;
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0));
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    return [h * 60, s, l];
};

const hslToRgb = (h: number, s: number, l: number): Rgb => {
    const hn = ((h % 360) + 360) % 360 / 360;
    if (s === 0) {
        const v = Math.round(l * 255);
        return { r: v, g: v, b: v };
    }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const hue2rgb = (t: number) => {
        let tt = t;
        if (tt < 0) tt += 1;
        if (tt > 1) tt -= 1;
        if (tt < 1 / 6) return p + (q - p) * 6 * tt;
        if (tt < 1 / 2) return q;
        if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
        return p;
    };
    return {
        r: Math.round(hue2rgb(hn + 1 / 3) * 255),
        g: Math.round(hue2rgb(hn) * 255),
        b: Math.round(hue2rgb(hn - 1 / 3) * 255),
    };
};

/** Luminance relative WCAG (0 = noir, 1 = blanc). */
const luminance = ({ r, g, b }: Rgb): number => {
    const f = (v: number) => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};

const contrastRatio = (a: Rgb, b: Rgb): number => {
    const la = luminance(a); const lb = luminance(b);
    const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
    return (hi + 0.05) / (lo + 0.05);
};

// Type alias (not interface) so it stays assignable to React.CSSProperties.
export type SoftLabelStyle = {
    backgroundColor: string;
    color: string;
};

/**
 * Style d'une étiquette « soft » (H2) : fond = la couleur à ~30 % d'opacité,
 * texte = la même couleur assombrie (thème clair) ou éclaircie (thème sombre),
 * calcul en HSL. Si la couleur n'est pas parsable ou si le contraste du texte
 * sur la page resterait insuffisant (< 3:1 contre un fond de page standard),
 * repli : fond couleur pleine + texte noir/blanc selon la luminance.
 */
export const softLabelStyle = (color: string, isDark: boolean): SoftLabelStyle => {
    const rgb = parseColor(color);
    if (!rgb) {
        return { backgroundColor: color, color: isDark ? '#FFFFFF' : '#000000' };
    }
    const hex = rgbToHex(rgb);
    const [h, s, l] = rgbToHsl(rgb);
    // Texte : on pousse la luminosité vers le sombre (light) ou le clair (dark).
    const textL = isDark ? Math.min(1, l + (1 - l) * 0.6) : Math.max(0, l * 0.42);
    const textRgb = hslToRgb(h, s, textL);
    // Fond de page approché pour juger du contraste réel du texte.
    const pageBg = isDark ? { r: 24, g: 24, b: 27 } : { r: 255, g: 255, b: 255 };
    if (contrastRatio(textRgb, pageBg) < 3) {
        // Contraste insuffisant → fond plein, texte opposé lisible.
        const onColor = luminance(rgb) > 0.35 ? { r: 0, g: 0, b: 0 } : { r: 255, g: 255, b: 255 };
        return { backgroundColor: hex, color: rgbToHex(onColor) };
    }
    return {
        backgroundColor: `${hex}4d`, // 0x4D ≈ 30 %
        color: rgbToHex(textRgb),
    };
};

/**
 * Round 1 H2 — une étiquette prénom prend LA COULEUR DU MEMBRE qui la porte
 * (profil Family), pas la couleur du rdv ; repli sur la couleur du rdv quand
 * le membre n'a pas de couleur.
 */
export const memberLabelColor = (memberColor: string | null | undefined, eventColor: string): string =>
    memberColor && memberColor.trim() ? memberColor : eventColor;
