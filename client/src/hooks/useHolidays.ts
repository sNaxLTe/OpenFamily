import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { useWebSocketUpdates } from './useWebSocketUpdates';
import type { PublicHoliday, SchoolHoliday } from '../lib/holidays';

// Stable empty references keep consumer memo dependencies quiet while a new
// year is loading or after a first-load failure.
const NO_PUBLIC_HOLIDAYS: PublicHoliday[] = [];
const NO_SCHOOL_HOLIDAYS: SchoolHoliday[] = [];

interface HolidayResponse {
    success: boolean;
    data: {
        publicHolidays: PublicHoliday[];
        schoolHolidays: SchoolHoliday[];
        zone: string;
    };
}

export interface HolidayState {
    publicHolidays: PublicHoliday[];
    schoolHolidays: SchoolHoliday[];
    zone: string;
    loading: boolean;
    error: string;
    /** True when the returned data covers the currently requested years. */
    ready: boolean;
    reload: () => Promise<void>;
}

/**
 * Read the deterministic public holidays and the family's school ranges for
 * one or more calendar years. A week/month crossing New Year merges both
 * responses. Previous good data stays visible during reloads and errors.
 */
export function useHolidays(years: readonly number[]): HolidayState {
    const yearKey = [...new Set(years)]
        .filter((year) => Number.isInteger(year) && year >= 1583 && year <= 4099)
        .sort((a, b) => a - b)
        .join(',');
    const generation = useRef(0);
    const [state, setState] = useState<Omit<HolidayState, 'reload' | 'ready'> & { loadedYearKey: string }>({
        publicHolidays: [],
        schoolHolidays: [],
        zone: 'B',
        loading: true,
        error: '',
        loadedYearKey: '',
    });

    const load = useCallback(async () => {
        const seq = ++generation.current;
        const requestedYears = yearKey
            ? yearKey.split(',').map(Number)
            : [new Date().getFullYear()];
        const requestedYearKey = requestedYears.join(',');
        setState((previous) => ({ ...previous, loading: true, error: '' }));
        try {
            const responses = await Promise.all(requestedYears.map((year) =>
                api.get<HolidayResponse>(`/api/holidays?year=${year}`),
            ));
            if (seq !== generation.current) return;
            const publicByDate = new Map<string, PublicHoliday>();
            const schoolByKey = new Map<string, SchoolHoliday>();
            let zone = 'B';
            responses.forEach((response, index) => {
                if (!response.success) return;
                if (index === 0) zone = response.data.zone;
                response.data.publicHolidays.forEach((holiday) => publicByDate.set(holiday.date, holiday));
                response.data.schoolHolidays.forEach((range) => {
                    const key = `${range.id ?? ''}:${range.start_date}:${range.end_date}:${range.label}:${range.zone}`;
                    schoolByKey.set(key, range);
                });
            });
            setState({
                publicHolidays: [...publicByDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
                schoolHolidays: [...schoolByKey.values()].sort((a, b) =>
                    a.start_date.localeCompare(b.start_date) || a.label.localeCompare(b.label)),
                zone,
                loading: false,
                error: '',
                loadedYearKey: requestedYearKey,
            });
        } catch (error) {
            if (seq !== generation.current) return;
            setState((previous) => ({
                ...previous,
                loading: false,
                error: error instanceof Error ? error.message : String(error),
            }));
        }
    }, [yearKey]);

    useEffect(() => {
        void load();
        return () => { generation.current += 1; };
    }, [load]);

    // Import/manual/zone changes use the existing planning broadcast.
    useWebSocketUpdates('planning', () => { void load(); });

    const requestedYearKey = yearKey || String(new Date().getFullYear());
    const ready = state.loadedYearKey === requestedYearKey;
    return {
        // Data from another year is never presented as if it covered the new
        // grid. Same-year reloads keep the last good data, including on error.
        publicHolidays: ready ? state.publicHolidays : NO_PUBLIC_HOLIDAYS,
        schoolHolidays: ready ? state.schoolHolidays : NO_SCHOOL_HOLIDAYS,
        zone: ready ? state.zone : 'B',
        loading: state.loading,
        error: state.error,
        ready,
        reload: load,
    };
}
