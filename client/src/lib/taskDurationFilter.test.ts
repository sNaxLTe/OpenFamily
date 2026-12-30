import { describe, expect, it } from 'vitest';
import { countTasksWithoutDuration, hasEstimatedDuration, taskMatchesDurationFilter } from './taskDurationFilter';

describe('taskDurationFilter', () => {
    it('keeps the exact current rendering when the filter is off', () => {
        for (const estimated_minutes of [null, undefined, 0, 10, 480, 481]) {
            expect(taskMatchesDurationFilter({ estimated_minutes }, null)).toBe(true);
        }
    });

    it('keeps only known integer durations less than or equal to the active chip', () => {
        expect(taskMatchesDurationFilter({ estimated_minutes: 10 }, 30)).toBe(true);
        expect(taskMatchesDurationFilter({ estimated_minutes: 30 }, 30)).toBe(true);
        expect(taskMatchesDurationFilter({ estimated_minutes: 31 }, 30)).toBe(false);
        expect(taskMatchesDurationFilter({ estimated_minutes: null }, 30)).toBe(false);
        expect(taskMatchesDurationFilter({}, 30)).toBe(false);
        expect(taskMatchesDurationFilter({ estimated_minutes: 1.5 }, 30)).toBe(false);
        expect(taskMatchesDurationFilter({ estimated_minutes: 0 }, 30)).toBe(false);
    });

    it('counts missing or invalid durations without hiding the information', () => {
        const tasks = [
            { estimated_minutes: null },
            {},
            { estimated_minutes: 0 },
            { estimated_minutes: 1.5 },
            { estimated_minutes: 481 },
            { estimated_minutes: 15 },
        ];
        expect(hasEstimatedDuration(tasks[0])).toBe(false);
        expect(hasEstimatedDuration(tasks[5])).toBe(true);
        expect(countTasksWithoutDuration(tasks)).toBe(5);
    });
});
