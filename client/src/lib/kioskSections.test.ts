import { describe, expect, it } from 'vitest';
import { DEFAULT_KIOSK_SECTIONS, kioskSectionsKey, loadKioskSections, saveKioskSections } from './kioskSections';

const memStorage = (initial: Record<string, string> = {}) => {
    const map = new Map(Object.entries(initial));
    return {
        getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
        setItem: (k: string, v: string) => { map.set(k, v); },
    };
};

describe('kioskSections (K2)', () => {
    it('defaults to appointments + tasks only', () => {
        expect(DEFAULT_KIOSK_SECTIONS).toEqual({
            appointments: true,
            tasks: true,
            meals: false,
            planning: false,
            shopping: false,
            notes: false,
        });
        expect(loadKioskSections('u1', memStorage())).toEqual(DEFAULT_KIOSK_SECTIONS);
    });

    it('persists per account (key includes the user id)', () => {
        const storage = memStorage();
        saveKioskSections('u1', { ...DEFAULT_KIOSK_SECTIONS, meals: true }, storage);
        expect(storage.getItem(kioskSectionsKey('u1'))).toContain('"meals":true');
        // another account is untouched
        expect(loadKioskSections('u2', storage)).toEqual(DEFAULT_KIOSK_SECTIONS);
        expect(loadKioskSections('u1', storage).meals).toBe(true);
    });

    it('ignores corrupted JSON and unknown/invalid values', () => {
        expect(loadKioskSections('u1', memStorage({ [kioskSectionsKey('u1')]: 'not json' }))).toEqual(DEFAULT_KIOSK_SECTIONS);
        const partial = memStorage({ [kioskSectionsKey('u1')]: JSON.stringify({ tasks: false, bogus: true, meals: 'yes' }) });
        const loaded = loadKioskSections('u1', partial);
        expect(loaded.tasks).toBe(false);
        expect(loaded.appointments).toBe(true); // untouched → default
        expect('bogus' in loaded).toBe(false);
        expect(loaded.meals).toBe(false); // non-boolean ignored
    });

    it('no user id → defaults, nothing read', () => {
        expect(loadKioskSections(undefined, memStorage({ [kioskSectionsKey('x')]: '{"tasks":false}' }))).toEqual(DEFAULT_KIOSK_SECTIONS);
    });
});
