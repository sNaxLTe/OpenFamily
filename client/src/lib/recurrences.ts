import {
    addDays,
    addMonths,
    addWeeks,
    eachDayOfInterval,
    endOfMonth,
    startOfMonth,
    startOfWeek,
} from 'date-fns';
import type { Day } from 'date-fns';
import { ymd } from './kioskScope';

export type RecurrenceView = 'week' | 'month';

export interface RecurrenceMember {
    id: string;
    name: string;
    color: string;
}

export interface RecurrenceTask {
    id: string;
    title: string;
    due_date?: string | null;
    is_completed?: boolean;
    assigned_to_members?: RecurrenceMember[];
}

export interface TaskCompletion {
    task_id: string;
    user_id: string;
    completed_date: string;
    created_at: string;
}

export interface TaskOccurrence {
    task_id: string;
    due_date: string;
}

export interface RecurrencesBundle {
    from: string;
    to: string;
    /** Family zone returned by the server; optional only for old cached payloads. */
    timezone?: string;
    recurringTaskIds: string[];
    completions: TaskCompletion[];
    occurrences: TaskOccurrence[];
}

export interface RecurrencePeriod {
    from: string;
    to: string;
    days: string[];
}

/** Calendar week (regional first day) or calendar month, as naive local days. */
export const recurrencePeriod = (
    view: RecurrenceView,
    anchor: Date,
    weekStartsOn: Day = 1,
): RecurrencePeriod => {
    const start = view === 'week'
        ? startOfWeek(anchor, { weekStartsOn })
        : startOfMonth(anchor);
    const end = view === 'week' ? addDays(start, 6) : endOfMonth(anchor);
    return {
        from: ymd(start),
        to: ymd(end),
        days: eachDayOfInterval({ start, end }).map(ymd),
    };
};

export const shiftRecurrencePeriod = (
    view: RecurrenceView,
    anchor: Date,
    amount: number,
): Date => (view === 'week' ? addWeeks(anchor, amount) : addMonths(anchor, amount));

/** Current calendar day on the family's clock, not the device's clock. */
export const ymdInZone = (instant: Date, zone: string | undefined): string => {
    if (!zone) return ymd(instant);
    try {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: zone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        }).formatToParts(instant);
        const value = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
        const result = `${value('year')}-${value('month')}-${value('day')}`;
        return /^\d{4}-\d{2}-\d{2}$/.test(result) ? result : ymd(instant);
    } catch {
        return ymd(instant);
    }
};

export const recurrenceCellKey = (taskId: string, date: string): string => `${taskId}:${date}`;

export interface RecurrenceCell {
    key: string;
    taskId: string;
    date: string;
    /** Theoretically due according to the server's shared recurrence primitive. */
    due: boolean;
    /** A real-day completion exists (Axel's arbitration: it may be non-due). */
    completed: boolean;
    future: boolean;
}

/**
 * Index only visible cells: a theoretical due day OR a real-day completion.
 * The second case is intentional and explicit: late/early completions remain
 * visible on the day actually checked, even when the projection says non-due.
 */
export const buildRecurrenceCells = (args: {
    days: readonly string[];
    recurringTaskIds: readonly string[];
    occurrences: readonly TaskOccurrence[];
    completions: readonly TaskCompletion[];
    today: string;
}): Map<string, RecurrenceCell> => {
    const recurring = new Set(args.recurringTaskIds);
    const due = new Set(
        args.occurrences
            .filter((item) => recurring.has(item.task_id))
            .map((item) => recurrenceCellKey(item.task_id, item.due_date.slice(0, 10))),
    );
    const completed = new Set(
        args.completions
            .filter((item) => recurring.has(item.task_id))
            .map((item) => recurrenceCellKey(item.task_id, item.completed_date.slice(0, 10))),
    );
    const cells = new Map<string, RecurrenceCell>();
    for (const taskId of args.recurringTaskIds) {
        for (const date of args.days) {
            const key = recurrenceCellKey(taskId, date);
            const isDue = due.has(key);
            const isCompleted = completed.has(key);
            if (!isDue && !isCompleted) continue;
            cells.set(key, {
                key,
                taskId,
                date,
                due: isDue,
                completed: isCompleted,
                future: date > args.today,
            });
        }
    }
    return cells;
};

/** Number of distinct recurring tasks with a real-day completion today. */
export const completedTodayCount = (
    recurringTaskIds: readonly string[],
    completions: readonly TaskCompletion[],
    today: string,
): number => {
    const recurring = new Set(recurringTaskIds);
    return new Set(
        completions
            .filter((item) => recurring.has(item.task_id) && item.completed_date.slice(0, 10) === today)
            .map((item) => item.task_id),
    ).size;
};

export const RECURRENCE_VIEW_PREFIX = 'openfamily.recurrencesView.';
export const RECURRENCES_CACHE_PREFIX = 'openfamily.recurrencesCache.';

export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export const readRecurrenceView = (storage: StorageLike, userId: string | undefined): RecurrenceView => {
    if (!userId) return 'week';
    try {
        return storage.getItem(RECURRENCE_VIEW_PREFIX + userId) === 'month' ? 'month' : 'week';
    } catch {
        return 'week';
    }
};

export const writeRecurrenceView = (
    storage: StorageLike,
    userId: string | undefined,
    view: RecurrenceView,
): void => {
    if (!userId) return;
    try {
        storage.setItem(RECURRENCE_VIEW_PREFIX + userId, view);
    } catch {
        // Storage refused: the choice still works for this visit.
    }
};

export interface RecurrencesCache extends RecurrencesBundle {
    tasks: RecurrenceTask[];
    savedAt: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const isRecurrenceTask = (value: unknown): value is RecurrenceTask => {
    if (!isRecord(value) || typeof value.id !== 'string' || typeof value.title !== 'string') return false;
    if (value.due_date !== undefined && value.due_date !== null && typeof value.due_date !== 'string') return false;
    if (value.assigned_to_members === undefined) return true;
    return Array.isArray(value.assigned_to_members) && value.assigned_to_members.every((member) =>
        isRecord(member) && typeof member.id === 'string'
        && typeof member.name === 'string' && typeof member.color === 'string'
    );
};

const isCompletion = (value: unknown): value is TaskCompletion =>
    isRecord(value) && typeof value.task_id === 'string' && typeof value.user_id === 'string'
    && typeof value.completed_date === 'string' && typeof value.created_at === 'string';

const isOccurrence = (value: unknown): value is TaskOccurrence =>
    isRecord(value) && typeof value.task_id === 'string' && typeof value.due_date === 'string';

/** Last good payload for this account; the page uses it only for the same range. */
export const readRecurrencesCache = (
    storage: StorageLike,
    userId: string | undefined,
): RecurrencesCache | null => {
    if (!userId) return null;
    try {
        const raw = storage.getItem(RECURRENCES_CACHE_PREFIX + userId);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (
            typeof parsed.from !== 'string' || typeof parsed.to !== 'string'
            || (parsed.timezone !== undefined && typeof parsed.timezone !== 'string')
            || !Array.isArray(parsed.tasks) || !parsed.tasks.every(isRecurrenceTask)
            || !Array.isArray(parsed.recurringTaskIds)
            || !parsed.recurringTaskIds.every((id) => typeof id === 'string')
            || !Array.isArray(parsed.completions) || !parsed.completions.every(isCompletion)
            || !Array.isArray(parsed.occurrences) || !parsed.occurrences.every(isOccurrence)
        ) {
            return null;
        }
        return {
            from: parsed.from,
            to: parsed.to,
            ...(typeof parsed.timezone === 'string' ? { timezone: parsed.timezone } : {}),
            tasks: parsed.tasks,
            recurringTaskIds: parsed.recurringTaskIds as string[],
            completions: parsed.completions,
            occurrences: parsed.occurrences,
            savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : 0,
        };
    } catch {
        return null;
    }
};

export const writeRecurrencesCache = (
    storage: StorageLike,
    userId: string | undefined,
    value: RecurrencesCache,
): void => {
    if (!userId) return;
    try {
        storage.setItem(RECURRENCES_CACHE_PREFIX + userId, JSON.stringify(value));
    } catch {
        // Storage refused: the page still works and refreshes next visit.
    }
};
