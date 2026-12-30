export interface PostponeTask {
    id: string;
    due_date?: string | null;
    is_completed: boolean;
}

export const isTaskOverdue = (task: PostponeTask, today: string): boolean => {
    const due = task.due_date?.slice(0, 10);
    return !task.is_completed && typeof due === 'string' && due.length > 0 && due < today;
};

/** Stable partition: the API's existing order is preserved in both groups. */
export const partitionOverdueTasks = <T extends PostponeTask>(
    tasks: readonly T[],
    today: string,
): { overdue: T[]; remaining: T[] } => ({
    overdue: tasks.filter((task) => isTaskOverdue(task, today)),
    remaining: tasks.filter((task) => !isTaskOverdue(task, today)),
});

export type PostponePut = (path: string, body: { due_date: string }) => Promise<unknown>;

export interface PostponeResult {
    succeeded: string[];
    failed: string[];
}

/**
 * Sequential partial PUTs keep the existing permissions, WS broadcast and
 * recurrence semantics. A failure is reported and never silently stops the
 * remaining independent tasks. Repeating the same ISO day is idempotent.
 */
export const postponeTasksToDate = async (
    tasks: readonly PostponeTask[],
    date: string,
    put: PostponePut,
): Promise<PostponeResult> => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Invalid ISO day');
    const result: PostponeResult = { succeeded: [], failed: [] };
    for (const task of tasks) {
        try {
            await put(`/api/tasks/${task.id}`, { due_date: date });
            result.succeeded.push(task.id);
        } catch {
            result.failed.push(task.id);
        }
    }
    return result;
};
