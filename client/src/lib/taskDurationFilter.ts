export interface DurationFilterTask {
    estimated_minutes?: number | null;
}

/** Null/off shows everything. An active chip keeps only known durations <= X. */
export const taskMatchesDurationFilter = (
    task: DurationFilterTask,
    maximumMinutes: number | null,
): boolean => {
    if (maximumMinutes === null) return true;
    const estimated = task.estimated_minutes;
    return typeof estimated === 'number'
        && Number.isInteger(estimated)
        && estimated >= 1
        && estimated <= maximumMinutes;
};

export const hasEstimatedDuration = (task: DurationFilterTask): boolean =>
    typeof task.estimated_minutes === 'number'
        && Number.isInteger(task.estimated_minutes)
        && task.estimated_minutes >= 1
        && task.estimated_minutes <= 480;

export const countTasksWithoutDuration = (tasks: readonly DurationFilterTask[]): number =>
    tasks.filter((task) => !hasEstimatedDuration(task)).length;
