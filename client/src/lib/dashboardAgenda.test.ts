import { format } from 'date-fns';
import { describe, expect, it } from 'vitest';
import { dashboardAgendaDays, dashboardAgendaRange } from './dashboardAgenda';

describe('dashboard agenda ranges', () => {
    it('uses the K3 sliding week today..J+6, including on a Sunday', () => {
        const sunday = new Date(2026, 11, 27, 12, 0, 0);
        expect(dashboardAgendaRange('week', sunday)).toEqual({
            start: '2026-12-27T00:00:00',
            end: '2027-01-02T23:59:59',
        });
        const days = dashboardAgendaDays('week', sunday).map((day) => format(day, 'yyyy-MM-dd'));
        expect(days).toHaveLength(7);
        expect(days[0]).toBe('2026-12-27');
        expect(days[6]).toBe('2027-01-02');
        expect(days).toContain('2027-01-02'); // next Saturday remains visible on Sunday
    });

    it('keeps day and month windows unchanged', () => {
        const now = new Date(2026, 11, 29, 15, 45, 0);
        expect(dashboardAgendaRange('day', now)).toEqual({
            start: '2026-12-29T00:00:00',
            end: '2026-12-31T23:59:59',
        });
        expect(dashboardAgendaRange('month', now)).toEqual({
            start: '2026-12-29T00:00:00',
            end: '2027-01-28T23:59:59',
        });
        expect(dashboardAgendaDays('day', now)).toHaveLength(3);
        expect(dashboardAgendaDays('month', now)).toHaveLength(31);
    });
});
