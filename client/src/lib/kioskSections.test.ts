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
            planningTomorrow: false,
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

import { DEFAULT_KIOSK_ORDER, loadKioskConfig, moveSection, saveKioskConfig } from './kioskSections';

describe('K3/T4 — config v3 (ordre + portées + membres), rétro-compatible', () => {
    it('ancienne clé plate {"meals":true,...} → ordre par défaut + portées today + members []', () => {
        const storage = memStorage({ [kioskSectionsKey('u1')]: JSON.stringify({ appointments: true, tasks: true, meals: true }) });
        const cfg = loadKioskConfig('u1', storage);
        expect(cfg.sections.meals).toBe(true);
        expect(cfg.sections.planning).toBe(false);
        expect(cfg.order).toEqual(DEFAULT_KIOSK_ORDER);
        expect(cfg.scopes).toEqual({ appointments: 'today', tasks: 'today' });
        expect(cfg.members).toEqual([]);
    });

    it('v2 stocké → relu avec members [] (rétro-compat T4)', () => {
        const storage = memStorage({
            [kioskSectionsKey('u1')]: JSON.stringify({
                v: 2,
                sections: { appointments: true, tasks: false },
                order: ['tasks', 'appointments'],
                scopes: { appointments: 'week', tasks: 'today' },
            }),
        });
        const cfg = loadKioskConfig('u1', storage);
        expect(cfg.sections.tasks).toBe(false);
        expect(cfg.order[0]).toBe('tasks');
        expect(cfg.scopes.appointments).toBe('week');
        expect(cfg.members).toEqual([]); // v2 ne connaissait pas le filtre
    });

    it('v3 roundtrip : ordre, portées et membres persistés et relus ; sauvegarde en v:3', () => {
        const storage = memStorage();
        const cfg = loadKioskConfig('u1', storage);
        const next = {
            ...cfg,
            order: ['tasks', 'appointments', ...DEFAULT_KIOSK_ORDER.slice(2)] as typeof DEFAULT_KIOSK_ORDER,
            scopes: { appointments: 'week' as const, tasks: 'month' as const },
            members: ['m1', 'm2'],
        };
        saveKioskConfig('u1', next, storage);
        const raw = storage.getItem(kioskSectionsKey('u1'))!;
        expect(JSON.parse(raw).v).toBe(3);
        const back = loadKioskConfig('u1', storage);
        expect(back.order[0]).toBe('tasks');
        expect(back.order[1]).toBe('appointments');
        expect(back.scopes).toEqual({ appointments: 'week', tasks: 'month' });
        expect(back.members).toEqual(['m1', 'm2']);
    });

    it('v3 incomplet ou invalide → complété et assaini (membres non tableau, doublons, non-chaînes)', () => {
        const storage = memStorage({
            [kioskSectionsKey('u1')]: JSON.stringify({
                v: 3,
                sections: { tasks: false },
                order: ['shopping'],
                scopes: { appointments: 'year' },
                members: ['m1', 'm1', 42, '', 'm2'],
            }),
        });
        const cfg = loadKioskConfig('u1', storage);
        expect(cfg.sections.tasks).toBe(false);
        expect(cfg.sections.appointments).toBe(true); // défaut
        expect(cfg.order[0]).toBe('shopping');
        expect(cfg.order).toHaveLength(7); // complété (planningTomorrow inclus)
        expect(cfg.scopes.appointments).toBe('today');
        expect(cfg.members).toEqual(['m1', 'm2']); // dédupliqué, filtré
        const noMembers = memStorage({ [kioskSectionsKey('u1')]: JSON.stringify({ v: 3, members: 'pas-un-tableau' }) });
        expect(loadKioskConfig('u1', noMembers).members).toEqual([]);
    });

    it('JSON corrompu → défaut complet (members [] inclus)', () => {
        const cfg = loadKioskConfig('u1', memStorage({ [kioskSectionsKey('u1')]: '{oops' }));
        expect(cfg.order).toEqual(DEFAULT_KIOSK_ORDER);
        expect(cfg.scopes.tasks).toBe('today');
        expect(cfg.members).toEqual([]);
    });

    it('moveSection : échange adjacent, bords ignorés', () => {
        const order = [...DEFAULT_KIOSK_ORDER];
        expect(moveSection(order, 'appointments', 'up')).toEqual(order); // déjà en haut
        expect(moveSection(order, 'appointments', 'down')).toEqual(['tasks', 'appointments', 'meals', 'planning', 'planningTomorrow', 'shopping', 'notes']);
        expect(moveSection(order, 'notes', 'down')).toEqual(order); // déjà en bas
        expect(moveSection(order, 'tasks', 'up')[0]).toBe('tasks');
        expect(moveSection(order, 'inconnue' as never, 'up')).toEqual(order);
    });
});
