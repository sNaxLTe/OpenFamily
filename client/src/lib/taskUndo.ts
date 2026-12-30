export interface TaskUndoSnapshot {
    is_completed: boolean;
    pending_approval?: boolean;
    points?: number;
    frequency?: string;
    completed_at?: string | null;
    reminder_offset_days?: number | null;
    reminder_time?: string | null;
    reminder_overdue?: boolean;
    recurrence_custom_value?: number | null;
    recurrence_custom_unit?: string | null;
}

/**
 * T2 keeps undo for a genuinely simple task: pending, one-off, without
 * points/approval/completion history or custom recurrence.
 *
 * Custom dedicated reminders keep their confirmation: deleting the task
 * cascades their idempotence log, so re-creating one could send a second push.
 * The default day-J 08:00 reminder is different: it is covered by the morning
 * recap, whose claim is keyed by member/day and survives the task deletion.
 * Restoring that default configuration therefore cannot duplicate a dedicated
 * reminder. Completed/points chores still must not use POST+PUT restore: it
 * would be a NEW completion transition and could award points twice.
 */
export function canUndoTaskDeletion(task: TaskUndoSnapshot): boolean {
    const oneOff = !task.frequency || task.frequency === 'Une fois';
    const reminderOffset = task.reminder_offset_days ?? null;
    const reminderIsUndoSafe = !task.reminder_overdue && (
        reminderOffset === null
        || (reminderOffset === 0 && (task.reminder_time ?? '08:00') === '08:00')
    );
    const noCustomRecurrence = (task.recurrence_custom_value ?? null) === null
        && (task.recurrence_custom_unit ?? null) === null;
    return !task.is_completed
        && !task.pending_approval
        && (task.points ?? 0) === 0
        && !task.completed_at
        && oneOff
        && noCustomRecurrence
        && reminderIsUndoSafe;
}
