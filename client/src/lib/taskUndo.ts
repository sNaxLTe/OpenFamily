export interface TaskUndoSnapshot {
    is_completed: boolean;
    pending_approval?: boolean;
    points?: number;
    frequency?: string;
    completed_at?: string | null;
    reminder_offset_days?: number | null;
    reminder_overdue?: boolean;
    recurrence_custom_value?: number | null;
    recurrence_custom_unit?: string | null;
}

/**
 * T2 keeps undo only for a genuinely simple task: pending, one-off, without
 * points/approval/completion history and without a dedicated reminder.
 *
 * More complex tasks keep their confirmation. Re-creating a completed or
 * points chore through the public POST+PUT routes would be a NEW completion
 * transition (and could award points twice); a new id would also break the
 * reminder dedup keyed by task_id. Those are cascade/history deletions, not
 * simple ones, and must not use the client-side undo path.
 */
export function canUndoTaskDeletion(task: TaskUndoSnapshot): boolean {
    const oneOff = !task.frequency || task.frequency === 'Une fois';
    const noReminder = (task.reminder_offset_days ?? null) === null && !task.reminder_overdue;
    const noCustomRecurrence = (task.recurrence_custom_value ?? null) === null
        && (task.recurrence_custom_unit ?? null) === null;
    return !task.is_completed
        && !task.pending_approval
        && (task.points ?? 0) === 0
        && !task.completed_at
        && oneOff
        && noCustomRecurrence
        && noReminder;
}
