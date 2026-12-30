import { describe, expect, it, vi } from 'vitest';
import { isTaskOverdue, partitionOverdueTasks, postponeTasksToDate } from './taskPostpone';

const task = (id: string, due_date: string | null, is_completed = false) => ({ id, due_date, is_completed });

describe('taskPostpone', () => {
    it('partitions only pending tasks due before today and preserves order', () => {
        const tasks = [
            task('old', '2026-12-20'),
            task('done', '2026-12-20', true),
            task('today', '2026-12-30'),
            task('future', '2026-12-31'),
            task('undated', null),
            task('older', '2026-12-19'),
        ];
        expect(isTaskOverdue(tasks[0], '2026-12-30')).toBe(true);
        expect(isTaskOverdue(tasks[1], '2026-12-30')).toBe(false);
        const result = partitionOverdueTasks(tasks, '2026-12-30');
        expect(result.overdue.map((item) => item.id)).toEqual(['old', 'older']);
        expect(result.remaining.map((item) => item.id)).toEqual(['done', 'today', 'future', 'undated']);
    });

    it('sends only due_date, sequentially, and reports partial failure without stopping', async () => {
        const calls: Array<{ path: string; body: { due_date: string } }> = [];
        let active = 0;
        let maximumActive = 0;
        const put = vi.fn(async (path: string, body: { due_date: string }) => {
            calls.push({ path, body });
            active += 1;
            maximumActive = Math.max(maximumActive, active);
            await Promise.resolve();
            active -= 1;
            if (path.endsWith('/two')) throw new Error('expected test failure');
        });
        const result = await postponeTasksToDate([task('one', '2026-12-01'), task('two', '2026-12-01'), task('three', '2026-12-01')], '2026-12-30', put);
        expect(result).toEqual({ succeeded: ['one', 'three'], failed: ['two'] });
        expect(calls).toEqual([
            { path: '/api/tasks/one', body: { due_date: '2026-12-30' } },
            { path: '/api/tasks/two', body: { due_date: '2026-12-30' } },
            { path: '/api/tasks/three', body: { due_date: '2026-12-30' } },
        ]);
        expect(maximumActive).toBe(1);
    });

    it('repeats the same idempotent payload and rejects an invalid day before writing', async () => {
        const put = vi.fn().mockResolvedValue({ success: true });
        const tasks = [task('one', '2026-12-01')];
        await postponeTasksToDate(tasks, '2026-12-30', put);
        await postponeTasksToDate(tasks, '2026-12-30', put);
        expect(put).toHaveBeenNthCalledWith(1, '/api/tasks/one', { due_date: '2026-12-30' });
        expect(put).toHaveBeenNthCalledWith(2, '/api/tasks/one', { due_date: '2026-12-30' });

        put.mockClear();
        await expect(postponeTasksToDate(tasks, '30/12/2026', put)).rejects.toThrow('Invalid ISO day');
        expect(put).not.toHaveBeenCalled();
    });
});
