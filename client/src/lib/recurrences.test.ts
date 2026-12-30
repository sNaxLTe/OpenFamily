import { describe, expect, it } from 'vitest';
import {
    buildRecurrenceCells,
    completedTodayCount,
    readRecurrencesCache,
    readRecurrenceView,
    recurrenceCellKey,
    recurrencePeriod,
    shiftRecurrencePeriod,
    ymdInZone,
    writeRecurrencesCache,
    writeRecurrenceView,
    type RecurrencesCache,
    type StorageLike,
} from './recurrences';

const memoryStorage = (): StorageLike & { value: string | null } => ({
    value: null,
    getItem() { return this.value; },
    setItem(_key: string, value: string) { this.value = value; },
});

describe('recurrencePeriod', () => {
    it('builds a regional calendar week across a year boundary', () => {
        const period = recurrencePeriod('week', new Date(2026, 11, 30, 12), 1);
        expect(period).toEqual({
            from: '2026-12-28',
            to: '2027-01-03',
            days: ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'],
        });
        expect(recurrencePeriod('week', new Date(2026, 11, 30, 12), 0).from).toBe('2026-12-27');
    });

    it('builds real calendar months, including leap and 31-day months', () => {
        expect(recurrencePeriod('month', new Date(2027, 1, 10, 12)).days).toHaveLength(28);
        expect(recurrencePeriod('month', new Date(2028, 1, 10, 12)).days).toHaveLength(29);
        const december = recurrencePeriod('month', new Date(2026, 11, 10, 12));
        expect(december.days).toHaveLength(31);
        expect(december.from).toBe('2026-12-01');
        expect(december.to).toBe('2026-12-31');
    });

    it('navigates by whole weeks or months', () => {
        expect(shiftRecurrencePeriod('week', new Date(2026, 11, 30, 12), -1).getDate()).toBe(23);
        expect(shiftRecurrencePeriod('month', new Date(2026, 0, 31, 12), 1).getMonth()).toBe(1);
    });
});

describe('buildRecurrenceCells', () => {
    const args = {
        days: ['2026-12-29', '2026-12-30', '2026-12-31'],
        recurringTaskIds: ['task-1', 'task-2'],
        occurrences: [
            { task_id: 'task-1', due_date: '2026-12-30' },
            { task_id: 'task-1', due_date: '2026-12-31' },
            { task_id: 'not-recurring', due_date: '2026-12-30' },
        ],
        completions: [
            { task_id: 'task-1', user_id: 'user-1', completed_date: '2026-12-29', created_at: '2026-12-29T08:00:00Z' },
            { task_id: 'task-2', user_id: 'user-2', completed_date: '2026-12-30', created_at: '2026-12-30T08:00:00Z' },
            { task_id: 'not-recurring', user_id: 'user-1', completed_date: '2026-12-30', created_at: '2026-12-30T08:00:00Z' },
        ],
        today: '2026-12-30',
    };

    it('shows due days and real-day completions, including a non-due actual day', () => {
        const cells = buildRecurrenceCells(args);
        expect(cells.get(recurrenceCellKey('task-1', '2026-12-29'))).toMatchObject({ due: false, completed: true, future: false });
        expect(cells.get(recurrenceCellKey('task-1', '2026-12-30'))).toMatchObject({ due: true, completed: false, future: false });
        expect(cells.get(recurrenceCellKey('task-1', '2026-12-31'))).toMatchObject({ due: true, completed: false, future: true });
        expect(cells.get(recurrenceCellKey('task-2', '2026-12-30'))).toMatchObject({ due: false, completed: true });
        expect(cells.has(recurrenceCellKey('task-2', '2026-12-29'))).toBe(false);
        expect(cells.has(recurrenceCellKey('not-recurring', '2026-12-30'))).toBe(false);
    });

    it('counts distinct recurring tasks completed today, not raw rows', () => {
        expect(completedTodayCount(args.recurringTaskIds, [
            ...args.completions,
            { task_id: 'task-2', user_id: 'user-1', completed_date: '2026-12-30', created_at: '2026-12-30T09:00:00Z' },
        ], '2026-12-30')).toBe(1);
        expect(completedTodayCount(args.recurringTaskIds, args.completions, '2026-12-29')).toBe(1);
    });
});

describe('recurrence persistence and cache', () => {
    it('defaults to week, persists month per account and tolerates refused storage', () => {
        const storage = memoryStorage();
        expect(readRecurrenceView(storage, 'user-1')).toBe('week');
        writeRecurrenceView(storage, 'user-1', 'month');
        expect(readRecurrenceView(storage, 'user-1')).toBe('month');
        const refused: StorageLike = { getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); } };
        expect(readRecurrenceView(refused, 'user-1')).toBe('week');
        expect(() => writeRecurrenceView(refused, 'user-1', 'month')).not.toThrow();
    });

    it('round-trips the last good cache and rejects corrupted JSON or rows', () => {
        const storage = memoryStorage();
        const cache: RecurrencesCache = {
            from: '2026-12-28', to: '2027-01-03', timezone: 'Europe/Paris', tasks: [], recurringTaskIds: ['task-1'],
            completions: [], occurrences: [], savedAt: 123,
        };
        writeRecurrencesCache(storage, 'user-1', cache);
        expect(readRecurrencesCache(storage, 'user-1')).toEqual(cache);
        storage.value = '{bad json';
        expect(readRecurrencesCache(storage, 'user-1')).toBeNull();
        storage.value = JSON.stringify({ ...cache, occurrences: [{ task_id: 'task-1', due_date: null }] });
        expect(readRecurrencesCache(storage, 'user-1')).toBeNull();
        storage.value = JSON.stringify({ ...cache, completions: [{ task_id: 'task-1', completed_date: 42 }] });
        expect(readRecurrencesCache(storage, 'user-1')).toBeNull();
    });
});

describe('ymdInZone', () => {
    it('uses the family zone at day boundaries and falls back safely', () => {
        const instant = new Date('2026-01-01T23:30:00Z');
        expect(ymdInZone(instant, 'UTC')).toBe('2026-01-01');
        expect(ymdInZone(instant, 'Pacific/Kiritimati')).toBe('2026-01-02');
        expect(ymdInZone(instant, 'America/Los_Angeles')).toBe('2026-01-01');
        expect(ymdInZone(instant, 'Not/A_Zone')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });
});
