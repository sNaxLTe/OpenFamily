/**
 * Lot T1 — « Mon jour » (My day), personal v1.
 *
 * Pure helpers that turn the family's appointments and tasks into one
 * deterministic view for the signed-in account. "Mine" is decided by the
 * family profile linked to the account (family_members.linked_user_id,
 * read from the existing GET /api/family): an appointment is mine when its
 * family_member_ids contains that profile, a task when its assigned_to does.
 * Virtual birthdays (kind: 'birthday', computed by the server) are excluded.
 *
 * Deterministic choices, documented here so the page and the tests share one
 * definition:
 *  - Hero « Maintenant »: the first personal TIMED appointment of today that
 *    is not yet finished (ongoing or upcoming: its end_time — or start_time
 *    when it has no end — is after now), ordered by start time ascending.
 *    All-day appointments and birthdays are never the hero. When no
 *    appointment qualifies, the hero is the first pending personal task DUE
 *    TODAY, ordered by created_at ascending then id (stable whatever order
 *    the API returns).
 *  - Timeline « Ensuite aujourd'hui »: personal appointments of today ordered
 *    by naive start time ascending (all-day events start at 00:00, so they
 *    naturally top the day), ties broken by title then key; untimed tasks due
 *    today are placed AFTER every appointment (end of the day — a task has no
 *    hour to sort by), ordered by created_at then id. The hero item is
 *    excluded: it is already showcased above.
 *  - « En retard »: pending personal tasks whose due_date is before today,
 *    ordered by due_date ascending then created_at then id; hidden when empty.
 *  - Tasks without a due_date are out of scope for v1: no section holds them
 *    (they stay reachable on /tasks).
 *  - « dans X min » shows when the hero appointment starts within
 *    HERO_SOON_MINUTES minutes (strictly in the future).
 *  - Empty state: no linked profile, or no personal appointment today and no
 *    personal task due today or overdue. Never falls back to family-wide items.
 *
 * Naive local times ("2026-12-02T14:30:00", no timezone) are parsed on a UTC
 * scale purely for ordering and minute math — the same trick as Calendar's
 * naiveDateTimeMs. They are never converted to a timezone.
 */

import { ymd } from './kioskScope';

export interface MyDayMember {
    id: string;
    name: string;
    color: string;
    /** Login account this profile belongs to (Family page). */
    linked_user_id?: string | null;
}

export interface MyDayAppointment {
    id: string;
    occurrence_id?: string;
    title: string;
    start_time: string;
    end_time?: string;
    location?: string;
    color?: string;
    is_all_day?: boolean;
    /** 'birthday' on the virtual birthdays the server computes. */
    kind?: string;
    family_member_ids?: string[];
    family_members_data?: Array<{ id: string; name: string; color: string }>;
}

export interface MyDayTask {
    id: string;
    title: string;
    is_completed: boolean;
    pending_approval?: boolean;
    due_date?: string | null;
    completed_at_guard?: string | null;
    created_at?: string;
    assigned_to?: string[];
    assigned_to_members?: Array<{ id: string; name: string; color: string }>;
}

export type MyDayHero =
    | { kind: 'appointment'; key: string; appointment: MyDayAppointment }
    | { kind: 'task'; key: string; task: MyDayTask };

export type MyDayTimelineItem =
    | { kind: 'appointment'; key: string; appointment: MyDayAppointment }
    | { kind: 'task'; key: string; task: MyDayTask };

export interface MyDayView {
    /** The family profile linked to the account, null when none is linked. */
    profile: MyDayMember | null;
    hero: MyDayHero | null;
    /** Today's personal items, hero excluded, deterministic order. */
    timeline: MyDayTimelineItem[];
    /** Pending personal tasks due before today (section hidden when empty). */
    overdue: MyDayTask[];
    /** True when there is nothing personal to show (explained empty state). */
    isEmpty: boolean;
}

/** « dans X min » threshold for the hero appointment. */
export const HERO_SOON_MINUTES = 60;

/** Stable identity of an appointment, recurring occurrences included. */
export const appointmentKey = (apt: MyDayAppointment): string => apt.occurrence_id || apt.id;

/**
 * Naive local wall-clock on a UTC scale: "2026-12-02T14:30:00" (or with a
 * space instead of T) reads as Date.UTC(2026, 11, 2, 14, 30). Two naive
 * values compare and subtract correctly whatever the device timezone, and no
 * timezone conversion ever happens. Unparseable input → null.
 */
export const naiveMs = (value?: string | null): number | null => {
    if (!value) return null;
    const match = value.replace(' ', 'T').match(
        /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/
    );
    if (!match) return null;
    const [, year, month, day, hour, minute, second = '0'] = match;
    return Date.UTC(
        Number(year),
        Number(month) - 1,
        Number(day),
        Number(hour),
        Number(minute),
        Number(second)
    );
};

/** The current clock on the same naive scale as naiveMs. */
export const nowNaiveMs = (now: Date): number =>
    Date.UTC(
        now.getFullYear(),
        now.getMonth(),
        now.getDate(),
        now.getHours(),
        now.getMinutes(),
        now.getSeconds()
    );

/** The family profile linked to the account, or null when none is linked. */
export const findLinkedProfile = (
    members: readonly MyDayMember[],
    userId: string | undefined | null
): MyDayMember | null => {
    if (!userId) return null;
    return members.find((m) => m.linked_user_id === userId) ?? null;
};

/** The first name for « Bonjour {prénom} »: the first word of the name. */
export const firstName = (name: string | null | undefined): string => {
    const trimmed = (name ?? '').trim();
    if (!trimmed) return '';
    return trimmed.split(/\s+/)[0];
};

/** Canonical member ids of an appointment (family_members_data is the fallback). */
export const appointmentMemberIds = (apt: MyDayAppointment): string[] =>
    apt.family_member_ids ?? apt.family_members_data?.map((m) => m.id) ?? [];

/** A virtual birthday computed by the server, not a real appointment. */
export const isVirtualBirthday = (apt: MyDayAppointment): boolean => apt.kind === 'birthday';

/** Today's personal appointments: mine, not a virtual birthday, dated today. */
export const personalAppointments = (
    appointments: readonly MyDayAppointment[],
    profileId: string,
    today: string
): MyDayAppointment[] =>
    appointments.filter(
        (apt) =>
            !isVirtualBirthday(apt) &&
            apt.start_time?.slice(0, 10) === today &&
            appointmentMemberIds(apt).includes(profileId)
    );

/** Pending personal tasks: mine, assigned to the profile, not completed. */
export const personalTasks = (
    tasks: readonly MyDayTask[],
    profileId: string
): MyDayTask[] =>
    tasks.filter((task) => !task.is_completed && (task.assigned_to ?? []).includes(profileId));

/** A timed appointment: not all-day and carrying a parseable start time. */
export const isTimedAppointment = (apt: MyDayAppointment): boolean =>
    !apt.is_all_day && naiveMs(apt.start_time) !== null;

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Deterministic task order: created_at ascending, then id. */
const compareTasks = (a: MyDayTask, b: MyDayTask): number =>
    compareText(a.created_at ?? '', b.created_at ?? '') || compareText(a.id, b.id);

/**
 * The hero: first personal timed appointment of today not yet finished
 * (ongoing or upcoming), by start time ascending; otherwise the first
 * pending personal task due today (created_at then id). Null when neither.
 */
export const chooseHero = (args: {
    appointments: readonly MyDayAppointment[];
    tasks: readonly MyDayTask[];
    profileId: string;
    now: Date;
}): MyDayHero | null => {
    const today = ymd(args.now);
    const nowMs = nowNaiveMs(args.now);
    const upcoming = personalAppointments(args.appointments, args.profileId, today)
        .filter(isTimedAppointment)
        .filter((apt) => (naiveMs(apt.end_time) ?? naiveMs(apt.start_time) ?? 0) > nowMs)
        .sort((a, b) =>
            (naiveMs(a.start_time) ?? 0) - (naiveMs(b.start_time) ?? 0) ||
            compareText(a.title, b.title) ||
            compareText(appointmentKey(a), appointmentKey(b))
        );
    const first = upcoming[0];
    if (first) {
        return { kind: 'appointment', key: appointmentKey(first), appointment: first };
    }
    const dueToday = personalTasks(args.tasks, args.profileId)
        .filter((task) => task.due_date?.slice(0, 10) === today)
        .sort(compareTasks);
    const task = dueToday[0];
    return task ? { kind: 'task', key: task.id, task } : null;
};

/**
 * Today's combined timeline: personal appointments by naive start time
 * ascending (all-day events, at 00:00, top the day), ties by title then key;
 * untimed tasks due today after every appointment, by created_at then id.
 * `excludeKey` drops the hero item, already showcased above.
 */
export const buildTimeline = (args: {
    appointments: readonly MyDayAppointment[];
    tasks: readonly MyDayTask[];
    profileId: string;
    now: Date;
    excludeKey?: string | null;
}): MyDayTimelineItem[] => {
    const today = ymd(args.now);
    const appointments: MyDayTimelineItem[] = personalAppointments(
        args.appointments,
        args.profileId,
        today
    )
        .map((apt) => ({ kind: 'appointment' as const, key: appointmentKey(apt), appointment: apt }))
        .sort((a, b) =>
            (naiveMs(a.appointment.start_time) ?? 0) - (naiveMs(b.appointment.start_time) ?? 0) ||
            compareText(a.appointment.title, b.appointment.title) ||
            compareText(a.key, b.key)
        );
    const tasks: MyDayTimelineItem[] = personalTasks(args.tasks, args.profileId)
        .filter((task) => task.due_date?.slice(0, 10) === today)
        .sort(compareTasks)
        .map((task) => ({ kind: 'task' as const, key: task.id, task }));
    return [...appointments, ...tasks].filter((item) => item.key !== args.excludeKey);
};

/** Pending personal tasks due before today, oldest due date first. */
export const overdueTasks = (
    tasks: readonly MyDayTask[],
    profileId: string,
    now: Date
): MyDayTask[] => {
    const today = ymd(now);
    return personalTasks(tasks, profileId)
        .filter((task) => {
            const due = task.due_date?.slice(0, 10);
            return typeof due === 'string' && due.length > 0 && due < today;
        })
        .sort((a, b) =>
            compareText(a.due_date ?? '', b.due_date ?? '') || compareTasks(a, b)
        );
};

/**
 * Minutes until the hero appointment starts, when it starts soon (within
 * HERO_SOON_MINUTES, strictly in the future); null otherwise — an ongoing
 * appointment or a distant one carries no « dans X min » badge.
 */
export const soonMinutes = (startMs: number | null, nowMs: number): number | null => {
    if (startMs === null) return null;
    const diff = Math.round((startMs - nowMs) / 60000);
    return diff > 0 && diff <= HERO_SOON_MINUTES ? diff : null;
};

/** The whole deterministic view for the page. */
export const buildMyDay = (args: {
    members: readonly MyDayMember[];
    appointments: readonly MyDayAppointment[];
    tasks: readonly MyDayTask[];
    userId: string | undefined | null;
    now: Date;
}): MyDayView => {
    const profile = findLinkedProfile(args.members, args.userId);
    if (!profile) {
        return { profile: null, hero: null, timeline: [], overdue: [], isEmpty: true };
    }
    const hero = chooseHero({
        appointments: args.appointments,
        tasks: args.tasks,
        profileId: profile.id,
        now: args.now,
    });
    const timeline = buildTimeline({
        appointments: args.appointments,
        tasks: args.tasks,
        profileId: profile.id,
        now: args.now,
        excludeKey: hero?.key ?? null,
    });
    const overdue = overdueTasks(args.tasks, profile.id, args.now);
    return {
        profile,
        hero,
        timeline,
        overdue,
        isEmpty: hero === null && timeline.length === 0 && overdue.length === 0,
    };
};

// ── Cached-first loading ────────────────────────────────────────────────────
// The last good view is kept per account on this device: the page renders it
// instantly on mount, then refreshes from the API. The real loading skeleton
// only shows when there is no cache yet.

export interface MyDayCache {
    members: MyDayMember[];
    appointments: MyDayAppointment[];
    tasks: MyDayTask[];
    savedAt: number;
}

export const MY_DAY_CACHE_PREFIX = 'openfamily.myDay.';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

/** The cached view for this account, null when absent or corrupted. */
export const readMyDayCache = (storage: StorageLike, userId: string): MyDayCache | null => {
    try {
        const raw = storage.getItem(MY_DAY_CACHE_PREFIX + userId);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<MyDayCache>;
        if (
            !Array.isArray(parsed.members) ||
            !Array.isArray(parsed.appointments) ||
            !Array.isArray(parsed.tasks)
        ) {
            return null;
        }
        return {
            members: parsed.members,
            appointments: parsed.appointments,
            tasks: parsed.tasks,
            savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : 0,
        };
    } catch {
        return null;
    }
};

/** Keep the last good view; storage refusals (private window) are ignored. */
export const writeMyDayCache = (storage: StorageLike, userId: string, value: MyDayCache): void => {
    try {
        storage.setItem(MY_DAY_CACHE_PREFIX + userId, JSON.stringify(value));
    } catch {
        // Storage refused: the page still works, it just reloads next visit.
    }
};
