/**
 * K2 — which sections the kiosk wall display shows. Persisted in
 * localStorage, per device AND per account (pattern `openfamily.bottomBar`):
 * key `openfamily.kioskSections.<userId>`.
 */

export type KioskSectionKey = 'appointments' | 'tasks' | 'meals' | 'planning' | 'shopping' | 'notes';
export type KioskSections = Record<KioskSectionKey, boolean>;

/** K2 default: the day's appointments and tasks, everything else off —
 *  the point of the wall display is to read it at a glance, without scroll. */
export const DEFAULT_KIOSK_SECTIONS: KioskSections = {
    appointments: true,
    tasks: true,
    meals: false,
    planning: false,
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
