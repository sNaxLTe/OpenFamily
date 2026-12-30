import { ymd } from './kioskScope';
import { naiveMs, nowNaiveMs } from './myDay';

const DAY_MS = 86_400_000;

export interface RelativeEventTimeOptions {
    /** All-day events compare calendar days, never midnight against the clock. */
    allDay?: boolean;
    /** Active UI locale at call sites; falls back to the browser locale. */
    locale?: string;
}

const parseDay = (value: string): number | null => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const timestamp = Date.UTC(year, month - 1, day);
    const date = new Date(timestamp);
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
        return null;
    }
    return timestamp;
};

/**
 * Localized countdown for an appointment stored as naive family wall-clock.
 * Timed events use minutes, then hours, then calendar days. All-day events use
 * calendar days only. Past or unparseable events return null: no noisy label.
 */
export const formatRelativeEventTime = (
    eventDate: string,
    now: Date,
    options: RelativeEventTimeOptions = {},
): string | null => {
    const eventDay = parseDay(eventDate.slice(0, 10));
    const today = parseDay(ymd(now));
    if (eventDay === null || today === null) return null;

    const locale = options.locale ?? (typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en-US');
    const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' });
    const days = Math.round((eventDay - today) / DAY_MS);
    if (options.allDay) return days < 0 ? null : rtf.format(days, 'day');

    const startMs = naiveMs(eventDate);
    if (startMs === null) return null;
    const difference = startMs - nowNaiveMs(now);
    if (difference <= 0) return null;

    const minutes = Math.ceil(difference / 60_000);
    if (minutes < 60) return rtf.format(minutes, 'minute');
    if (minutes < 24 * 60) return rtf.format(Math.max(1, Math.round(minutes / 60)), 'hour');
    return days >= 1 ? rtf.format(days, 'day') : null;
};
