/**
 * Lot V — continuous multi-day bars (holidays, vacations…) in the 7-column
 * month grid of the Calendar.
 *
 * Pure helper that turns raw events into render-ready segments, one per
 * intersected grid week. All dates are NAIVE local days ("2026-12-02", or
 * datetimes whose date part is read on a UTC scale purely for day math — the
 * same trick as myDay's naiveMs); no timezone conversion ever happens, and
 * start/end days are INCLUSIVE (an event ending on December 5 covers
 * December 5).
 *
 * Deterministic choices, documented here so the page and the tests share one
 * definition:
 *  - A one-day event (end day = start day; a null/empty end_time means the
 *    start day) yields exactly ONE kind 'point' segment, in the FIRST week
 *    whose 7 day keys contain its day: startColumn = endColumn = that column,
 *    lane = -1 (points never consume lanes), continuesBefore/After = false,
 *    dayIndex = 1, totalDays = 1. Its key is the event key.
 *  - A multi-day event yields one kind 'bar' segment PER INTERSECTED WEEK,
 *    clamped to that week's covered columns (a clamped segment may be a
 *    single column wide and is still a 'bar'). continuesBefore is true when
 *    the event started before the week's first day, continuesAfter when it
 *    ends after the week's last day: the UI draws broken ends (« … », talon)
 *    on true sides and rounded TRUE ends on false sides. dayIndex is the
 *    1-based day within the FULL event at the segment's first covered day;
 *    totalDays is the full inclusive duration, repeated on every segment.
 *    Bar keys are suffixed per week: "<eventKey>:<weekIndex>".
 *  - The event key is occurrence_id when present (recurring occurrences),
 *    else id — the same convention as myDay's appointmentKey.
 *  - Lanes are assigned PER WEEK among bars only, by deterministic
 *    first-fit: bars sorted by startColumn ascending, then longer clamped
 *    column span (endColumn - startColumn) first, then key ascending; each
 *    bar takes the smallest nonnegative lane whose already-placed inclusive
 *    column intervals do not overlap it. Overlapping bars therefore never
 *    share a lane, while non-overlapping bars can.
 *  - Output order is deterministic: weekIndex ascending, then startColumn,
 *    then lane (points, lane -1, first), then key.
 *  - Defensive: invalid events (missing id, unparseable start_time, invalid
 *    or before-start end_time) and invalid weeks (not exactly 7 real
 *    YYYY-MM-DD day keys) are skipped; weekIndex always refers to the INPUT
 *    weeks array positions. An event intersecting no valid week is absent.
 */

/** Minimal event shape segmentRanges accepts; any richer event type works. */
export interface SegmentEvent {
    id: string;
    occurrence_id?: string;
    start_time: string;
    end_time?: string | null;
}

/** One render-ready piece of an event inside one grid week. */
export interface EventSegment<T> {
    event: T;
    /** Stable segment key: event key for points, "<eventKey>:<weekIndex>" for bars. */
    key: string;
    /** Index of the week in the INPUT weeks array. */
    weekIndex: number;
    /** First covered column (0-6), inclusive. */
    startColumn: number;
    /** Last covered column (0-6), inclusive. */
    endColumn: number;
    /** 0-based lane within the week for bars; -1 for points (no lane). */
    lane: number;
    kind: 'point' | 'bar';
    /** True when the event started before this week (broken start end). */
    continuesBefore: boolean;
    /** True when the event ends after this week (broken end). */
    continuesAfter: boolean;
    /** 1-based day within the FULL event at the segment start. */
    dayIndex: number;
    /** Full inclusive duration of the event, in days. */
    totalDays: number;
}

const DAY_MS = 86_400_000;

const pad2 = (n: number): string => String(n).padStart(2, '0');

const DAY_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
// Lenient prefix match, like myDay's naiveMs: the date part is required, the
// time part optional; trailing junk (e.g. a "Z") is ignored.
const NAIVE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?/;

/**
 * Milliseconds of a naive day key on a UTC scale, or null when the key is
 * not a REAL calendar date ("2027-02-29", "2026-13-01", "2026-02-30"…).
 * Built via setUTCFullYear so years 0-99 are not mapped to 19xx and
 * rollover (month 13, day 32) is detected by the component check.
 */
const dayKeyMs = (key: string): number | null => {
    const match = DAY_KEY_RE.exec(key);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(0);
    date.setUTCHours(0, 0, 0, 0);
    date.setUTCFullYear(year, month - 1, day);
    if (
        date.getUTCFullYear() !== year ||
        date.getUTCMonth() !== month - 1 ||
        date.getUTCDate() !== day
    ) {
        return null;
    }
    return date.getTime();
};

/**
 * Naive local day of a date or datetime string, as a normalized "YYYY-MM-DD"
 * key. The date must be a real calendar date and the time part (when
 * present) a valid wall-clock time; anything else → null.
 */
export const naiveDay = (value?: string | null): string | null => {
    if (typeof value !== 'string' || value === '') return null;
    const match = NAIVE_RE.exec(value);
    if (!match) return null;
    if (match[4] !== undefined) {
        const hours = Number(match[4]);
        const minutes = Number(match[5]);
        const seconds = match[6] === undefined ? 0 : Number(match[6]);
        if (hours > 23 || minutes > 59 || seconds > 59) return null;
    }
    const ms = dayKeyMs(`${match[1]}-${match[2]}-${match[3]}`);
    return ms === null ? null : `${match[1]}-${match[2]}-${match[3]}`;
};

/** Day key `days` after `day` (negative allowed); null when `day` is invalid. */
export const addNaiveDays = (day: string, days: number): string | null => {
    const ms = dayKeyMs(day);
    if (ms === null || !Number.isInteger(days)) return null;
    const date = new Date(ms + days * DAY_MS);
    const year = String(date.getUTCFullYear()).padStart(4, '0');
    return `${year}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
};

/** Whole days from `from` to `to` (to − from, positive when `to` is later); null when either key is invalid. */
export const diffNaiveDays = (from: string, to: string): number | null => {
    const a = dayKeyMs(from);
    const b = dayKeyMs(to);
    if (a === null || b === null) return null;
    return Math.round((b - a) / DAY_MS);
};

/** A grid week is exactly 7 real YYYY-MM-DD day keys. */
const isValidWeek = (week: unknown): week is readonly string[] =>
    Array.isArray(week) &&
    week.length === 7 &&
    week.every((day) => typeof day === 'string' && dayKeyMs(day) !== null);

interface ParsedEvent<T> {
    event: T;
    key: string;
    startDay: string;
    endDay: string;
    totalDays: number;
}

/** Validate and normalize one raw event; null when it must be skipped. */
const parseEvent = <T extends SegmentEvent>(event: T): ParsedEvent<T> | null => {
    if (!event || typeof event.id !== 'string' || event.id === '') return null;
    const startDay = naiveDay(event.start_time);
    if (startDay === null) return null;
    const rawEnd = event.end_time;
    const endDay =
        rawEnd === null || rawEnd === undefined || rawEnd === ''
            ? startDay
            : naiveDay(rawEnd);
    if (endDay === null) return null;
    const span = diffNaiveDays(startDay, endDay);
    if (span === null || span < 0) return null;
    const key =
        typeof event.occurrence_id === 'string' && event.occurrence_id !== ''
            ? event.occurrence_id
            : event.id;
    return { event, key, startDay, endDay, totalDays: span + 1 };
};

const compareKeys = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Turn events into per-week segments for a 7-column month grid. See the file
 * header for the exact deterministic rules (points, clamped bars,
 * continuesBefore/After, dayIndex/totalDays, first-fit lanes, output order).
 */
export function segmentRanges<T extends SegmentEvent>(
    events: readonly T[],
    weeks: readonly (readonly string[])[]
): EventSegment<T>[] {
    if (!Array.isArray(events) || !Array.isArray(weeks)) return [];

    // Valid weeks keep their INPUT index so the UI maps segments back to rows.
    const validWeeks: Array<{ week: readonly string[]; index: number }> = [];
    weeks.forEach((week, index) => {
        if (isValidWeek(week)) validWeeks.push({ week, index });
    });

    const segments: EventSegment<T>[] = [];
    const barsByWeek = new Map<number, EventSegment<T>[]>();

    for (const raw of events) {
        const parsed = parseEvent(raw);
        if (!parsed) continue;
        const { event, key, startDay, endDay, totalDays } = parsed;

        if (totalDays === 1) {
            // One-day event: a single point in the first week holding its day.
            for (const { week, index } of validWeeks) {
                const column = week.indexOf(startDay);
                if (column === -1) continue;
                segments.push({
                    event,
                    key,
                    weekIndex: index,
                    startColumn: column,
                    endColumn: column,
                    lane: -1,
                    kind: 'point',
                    continuesBefore: false,
                    continuesAfter: false,
                    dayIndex: 1,
                    totalDays: 1,
                });
                break;
            }
            continue;
        }

        // Multi-day event: one clamped bar per intersected week. ISO day keys
        // are zero-padded, so lexicographic order is chronological order.
        for (const { week, index } of validWeeks) {
            let startColumn = -1;
            let endColumn = -1;
            for (let column = 0; column < 7; column++) {
                if (week[column] >= startDay && week[column] <= endDay) {
                    if (startColumn === -1) startColumn = column;
                    endColumn = column;
                }
            }
            if (startColumn === -1) continue;
            const segment: EventSegment<T> = {
                event,
                key: `${key}:${index}`,
                weekIndex: index,
                startColumn,
                endColumn,
                lane: 0, // reassigned by the per-week first-fit below
                kind: 'bar',
                continuesBefore: startDay < week[0],
                continuesAfter: endDay > week[6],
                dayIndex: (diffNaiveDays(startDay, week[startColumn]) ?? 0) + 1,
                totalDays,
            };
            segments.push(segment);
            const bars = barsByWeek.get(index);
            if (bars) bars.push(segment);
            else barsByWeek.set(index, [segment]);
        }
    }

    // Per-week lane assignment: deterministic first-fit over the bars.
    for (const bars of barsByWeek.values()) {
        const sorted = [...bars].sort(
            (a, b) =>
                a.startColumn - b.startColumn ||
                (b.endColumn - b.startColumn) - (a.endColumn - a.startColumn) ||
                compareKeys(a.key, b.key)
        );
        const lanes: Array<Array<{ start: number; end: number }>> = [];
        for (const bar of sorted) {
            let lane = 0;
            while (
                lanes[lane] &&
                lanes[lane].some(
                    (placed) => placed.start <= bar.endColumn && bar.startColumn <= placed.end
                )
            ) {
                lane++;
            }
            if (!lanes[lane]) lanes[lane] = [];
            lanes[lane].push({ start: bar.startColumn, end: bar.endColumn });
            bar.lane = lane;
        }
    }

    return segments.sort(
        (a, b) =>
            a.weekIndex - b.weekIndex ||
            a.startColumn - b.startColumn ||
            a.lane - b.lane ||
            compareKeys(a.key, b.key)
    );
}
