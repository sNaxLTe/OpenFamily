import { describe, expect, it } from 'vitest';
import { groupByDay, scopeApiRange, scopeDueDates, scopeEndDate, SCOPE_DAYS, taskInScope, ymd } from './kioskScope';

const TODAY = new Date(2026, 11, 2, 15, 30); // mer 2 déc 2026, 15:30 (heure locale)

describe('K3 — bornes des portées', () => {
    it('SCOPE_DAYS : today=1, week=7, month=30', () => {
        expect(SCOPE_DAYS).toEqual({ today: 1, week: 7, month: 30 });
    });

    it('scopeEndDate : aujourd’hui inclus → J+0 / J+6 / J+29 (mois suivant géré)', () => {
        expect(ymd(scopeEndDate('today', TODAY))).toBe('2026-12-02');
        expect(ymd(scopeEndDate('week', TODAY))).toBe('2026-12-08');
        expect(ymd(scopeEndDate('month', TODAY))).toBe('2026-12-31');
        const jan30 = new Date(2026, 0, 30, 10, 0);
        expect(ymd(scopeEndDate('month', jan30))).toBe('2026-02-28'); // 2026 n'est pas bissextile
        expect(ymd(scopeEndDate('week', jan30))).toBe('2026-02-05');
    });

    it('scopeApiRange : bornes horaires locales complètes', () => {
        expect(scopeApiRange('today', TODAY)).toEqual({ start: '2026-12-02T00:00:00', end: '2026-12-02T23:59:59' });
        expect(scopeApiRange('week', TODAY)).toEqual({ start: '2026-12-02T00:00:00', end: '2026-12-08T23:59:59' });
        expect(scopeApiRange('month', TODAY)).toEqual({ start: '2026-12-02T00:00:00', end: '2026-12-31T23:59:59' });
    });

    it('scopeDueDates : 1 / 7 / 30 dates glissantes, ordre croissant, aujourd’hui inclus', () => {
        expect(scopeDueDates('today', TODAY)).toEqual(['2026-12-02']);
        const week = scopeDueDates('week', TODAY);
        expect(week).toHaveLength(7);
        expect(week[0]).toBe('2026-12-02');
        expect(week[6]).toBe('2026-12-08');
        const month = scopeDueDates('month', TODAY);
        expect(month).toHaveLength(30);
        expect(month[29]).toBe('2026-12-31');
    });
});

describe('K3 — taskInScope', () => {
    it('cochée → jamais dans la portée', () => {
        expect(taskInScope({ due_date: '2026-12-02', is_completed: true }, 'today', TODAY)).toBe(false);
    });
    it('en retard → dans TOUTES les portées', () => {
        const late = { due_date: '2026-11-30' };
        expect(taskInScope(late, 'today', TODAY)).toBe(true);
        expect(taskInScope(late, 'week', TODAY)).toBe(true);
        expect(taskInScope(late, 'month', TODAY)).toBe(true);
    });
    it('sans échéance → dans toutes les portées', () => {
        expect(taskInScope({}, 'month', TODAY)).toBe(true);
        expect(taskInScope({ due_date: null }, 'today', TODAY)).toBe(true);
    });
    it('échéance du jour → today/week/month ; J+3 → week/month mais pas today ; J+10 → month seul ; J+40 → aucune', () => {
        expect(taskInScope({ due_date: '2026-12-02' }, 'today', TODAY)).toBe(true);
        expect(taskInScope({ due_date: '2026-12-05' }, 'today', TODAY)).toBe(false);
        expect(taskInScope({ due_date: '2026-12-05' }, 'week', TODAY)).toBe(true);
        expect(taskInScope({ due_date: '2026-12-05' }, 'month', TODAY)).toBe(true);
        expect(taskInScope({ due_date: '2026-12-12' }, 'week', TODAY)).toBe(false);
        expect(taskInScope({ due_date: '2026-12-12' }, 'month', TODAY)).toBe(true);
        expect(taskInScope({ due_date: '2027-01-11' }, 'month', TODAY)).toBe(false);
    });
});

describe('K3 — groupByDay', () => {
    it('regroupe par jour trié croissant', () => {
        const items = [
            { id: '1', d: '2026-12-05T10:00:00' },
            { id: '2', d: '2026-12-02T09:00:00' },
            { id: '3', d: '2026-12-05T08:00:00' },
        ];
        const groups = groupByDay(items, (x) => x.d);
        expect(groups.map((g) => g.date)).toEqual(['2026-12-02', '2026-12-05']);
        expect(groups[1].items.map((x) => x.id)).toEqual(['1', '3']);
    });
});
