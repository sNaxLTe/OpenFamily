/**
 * K2 — which sections the kiosk wall display shows. Persisted in
 * localStorage, per device AND per account (pattern `openfamily.bottomBar`):
 * key `openfamily.kioskSections.<userId>`.
 */

export type KioskSectionKey = 'appointments' | 'tasks' | 'meals' | 'planning' | 'planningTomorrow' | 'shopping' | 'notes';
export type KioskSections = Record<KioskSectionKey, boolean>;

/** K2 default: the day's appointments and tasks, everything else off —
 *  the point of the wall display is to read it at a glance, without scroll. */
export const DEFAULT_KIOSK_SECTIONS: KioskSections = {
    appointments: true,
    tasks: true,
    meals: false,
    planning: false,
    planningTomorrow: false,
    shopping: false,
    notes: false,
};

export const kioskSectionsKey = (userId: string): string => `openfamily.kioskSections.${userId}`;

export const loadKioskSections = (userId: string | undefined, storage: Pick<Storage, 'getItem'> = localStorage): KioskSections => {
    const fallback = { ...DEFAULT_KIOSK_SECTIONS };
    if (!userId) return fallback;
    try {
        const raw = storage.getItem(kioskSectionsKey(userId));
        if (!raw) return fallback;
        const parsed = JSON.parse(raw) as Partial<Record<KioskSectionKey, unknown>>;
        const out = { ...fallback };
        (Object.keys(fallback) as KioskSectionKey[]).forEach((k) => {
            if (typeof parsed[k] === 'boolean') out[k] = parsed[k] as boolean;
        });
        return out;
    } catch {
        return fallback;
    }
};

export const saveKioskSections = (userId: string, sections: KioskSections, storage: Pick<Storage, 'setItem'> = localStorage): void => {
    try {
        storage.setItem(kioskSectionsKey(userId), JSON.stringify(sections));
    } catch {
        // Storage refused (private window): the choice lasts for this visit.
    }
};

// ── K3: v2 config — section order + per-section scopes ──────────────────────
// Rétro-compatible : l'ancienne clé plate {"appointments":true,...} se lit
// comme sections + ordre par défaut + portées "today".

import type { KioskScope } from './kioskScope';

export const DEFAULT_KIOSK_ORDER: KioskSectionKey[] = [
    'appointments',
    'tasks',
    'meals',
    'planning',
    'planningTomorrow',
    'shopping',
    'notes',
];

export type KioskScopeableSection = 'appointments' | 'tasks';

export interface KioskConfig {
    sections: KioskSections;
    order: KioskSectionKey[];
    scopes: Record<KioskScopeableSection, KioskScope>;
    /** T4: filtre global membres — ids de profils Family ; [] = tous affichés. */
    members: string[];
}

const normalizeOrder = (raw: unknown): KioskSectionKey[] => {
    const all = DEFAULT_KIOSK_ORDER;
    if (!Array.isArray(raw)) return [...all];
    const seen = new Set<KioskSectionKey>();
    const out: KioskSectionKey[] = [];
    for (const v of raw) {
        if (typeof v === 'string' && (all as string[]).includes(v) && !seen.has(v as KioskSectionKey)) {
            seen.add(v as KioskSectionKey);
            out.push(v as KioskSectionKey);
        }
    }
    // Toute section inconnue de l'ordre stocké retombe à sa place par défaut.
    for (const k of all) if (!seen.has(k)) out.push(k);
    return out;
};

const normalizeScope = (v: unknown): KioskScope => (v === 'week' || v === 'month' ? v : 'today');

/** T4: liste d'ids de membres — tableau de chaînes non vides, dédupliqué. */
const normalizeMembers = (raw: unknown): string[] => {
    if (!Array.isArray(raw)) return [];
    const out: string[] = [];
    for (const v of raw) {
        if (typeof v === 'string' && v && !out.includes(v)) out.push(v);
    }
    return out;
};

export const DEFAULT_KIOSK_CONFIG = (): KioskConfig => ({
    sections: { ...DEFAULT_KIOSK_SECTIONS },
    order: [...DEFAULT_KIOSK_ORDER],
    scopes: { appointments: 'today', tasks: 'today' },
    members: [],
});

/**
 * Lit la config kiosque. Ancien format (clés plates booléennes) → v3 avec
 * ordre par défaut, portées "today" et membres []. Format v2 {v:2, sections,
 * order, scopes} → membres [] (rétro-compat T4). Format v3 {v:3, sections,
 * order, scopes, members} → tel quel, complété si besoin.
 */
export const loadKioskConfig = (
    userId: string | undefined,
    storage: Pick<Storage, 'getItem'> = localStorage
): KioskConfig => {
    const fallback = DEFAULT_KIOSK_CONFIG();
    if (!userId) return fallback;
    try {
        const raw = storage.getItem(kioskSectionsKey(userId));
        if (!raw) return fallback;
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object' && (parsed.v === 2 || parsed.v === 3)) {
            const sectionsRaw = (parsed.sections ?? {}) as Record<string, unknown>;
            const sections = { ...DEFAULT_KIOSK_SECTIONS };
            (Object.keys(sections) as KioskSectionKey[]).forEach((k) => {
                if (typeof sectionsRaw[k] === 'boolean') sections[k] = sectionsRaw[k] as boolean;
            });
            const scopesRaw = (parsed.scopes ?? {}) as Record<string, unknown>;
            return {
                sections,
                order: normalizeOrder(parsed.order),
                scopes: {
                    appointments: normalizeScope(scopesRaw.appointments),
                    tasks: normalizeScope(scopesRaw.tasks),
                },
                // v2 ne connaissait pas le filtre membres → [] (tout afficher).
                members: parsed.v === 3 ? normalizeMembers(parsed.members) : [],
            };
        }
        // Ancien format plat : {"appointments":true, ...}
        const sections = { ...DEFAULT_KIOSK_SECTIONS };
        (Object.keys(sections) as KioskSectionKey[]).forEach((k) => {
            if (typeof parsed[k] === 'boolean') sections[k] = parsed[k] as boolean;
        });
        return { sections, order: [...DEFAULT_KIOSK_ORDER], scopes: { appointments: 'today', tasks: 'today' }, members: [] };
    } catch {
        return fallback;
    }
};

export const saveKioskConfig = (
    userId: string,
    config: KioskConfig,
    storage: Pick<Storage, 'setItem'> = localStorage
): void => {
    try {
        // T4: on écrit désormais du v3 (ajoute `members` aux champs v2).
        storage.setItem(kioskSectionsKey(userId), JSON.stringify({ v: 3, ...config }));
    } catch {
        // Storage refused (private window): the choice lasts for this visit.
    }
};

/** Échange deux sections adjacentes dans l'ordre (flèches ↑↓ du panneau). */
export const moveSection = (order: KioskSectionKey[], key: KioskSectionKey, dir: 'up' | 'down'): KioskSectionKey[] => {
    const i = order.indexOf(key);
    if (i < 0) return order;
    const j = dir === 'up' ? i - 1 : i + 1;
    if (j < 0 || j >= order.length) return order;
    const next = [...order];
    [next[i], next[j]] = [next[j], next[i]];
    return next;
};
