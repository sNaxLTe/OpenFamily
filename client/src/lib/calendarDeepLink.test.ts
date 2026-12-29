import { describe, expect, it } from 'vitest';
import { findAppointmentByEditId, resolveAppointmentDeepLink } from './calendarDeepLink';

const master = { id: 'apt-1', title: 'master' };
const occurrence = { id: 'apt-1', occurrence_id: 'apt-1:2026-12-29', title: 'occurrence' };

describe('findAppointmentByEditId', () => {
    it('resolves a recurring occurrence from the expanded lists, not only raw masters', () => {
        expect(findAppointmentByEditId([master, occurrence], 'apt-1:2026-12-29')).toBe(occurrence);
        expect(findAppointmentByEditId([occurrence], 'apt-1:2026-12-29')).toBe(occurrence);
    });

    it('prefers an exact occurrence key over the raw id fallback', () => {
        expect(findAppointmentByEditId([master, occurrence], 'apt-1:2026-12-29')?.title).toBe('occurrence');
    });

    it('resolves a non-recurring master id', () => {
        expect(findAppointmentByEditId([master], 'apt-1')).toBe(master);
    });

    it('leaves an unknown id unresolved while requests may be in flight', () => {
        expect(findAppointmentByEditId([master], 'missing')).toBeUndefined();
        expect(findAppointmentByEditId([], 'apt-1:2026-12-29')).toBeUndefined();
    });
});

describe('resolveAppointmentDeepLink', () => {
    it('does not purge a valid or unresolved link while initial lists are in flight', () => {
        expect(resolveAppointmentDeepLink([occurrence], 'apt-1:2026-12-29', false)).toEqual({
            appointment: occurrence,
            purge: false,
        });
        expect(resolveAppointmentDeepLink([], 'apt-1:2026-12-29', false)).toEqual({
            appointment: undefined,
            purge: false,
        });
    });

    it('purges an unknown id only after every initial list has settled', () => {
        expect(resolveAppointmentDeepLink([master], 'missing', true)).toEqual({
            appointment: undefined,
            purge: true,
        });
    });

    it('never purges a resolved occurrence after the initial lists settle', () => {
        expect(resolveAppointmentDeepLink([master, occurrence], 'apt-1:2026-12-29', true)).toEqual({
            appointment: occurrence,
            purge: false,
        });
    });
});
