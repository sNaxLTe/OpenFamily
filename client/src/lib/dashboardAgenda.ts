import { addDays, format, startOfDay } from 'date-fns';
import { scopeApiRange } from './kioskScope';

export type DashboardAgendaView = 'day' | 'week' | 'month';

const AGENDA_DAYS_AHEAD = 2;
const AGENDA_MONTH_DAYS = 30;

/** Naive local API bounds. Week intentionally shares K3's sliding today..J+6. */
export function dashboardAgendaRange(view: DashboardAgendaView, now: Date): { start: string; end: string } {
    if (view === 'week') return scopeApiRange('week', now);
    const end = addDays(now, view === 'month' ? AGENDA_MONTH_DAYS : AGENDA_DAYS_AHEAD);
    return {
        start: format(now, "yyyy-MM-dd'T'00:00:00"),
        end: format(end, "yyyy-MM-dd'T'23:59:59"),
    };
}

/** Day headers behind the agenda; week starts today, never on a past weekday. */
export function dashboardAgendaDays(view: DashboardAgendaView, now: Date): Date[] {
    const count = view === 'week' ? 7 : view === 'month' ? AGENDA_MONTH_DAYS + 1 : AGENDA_DAYS_AHEAD + 1;
    const first = startOfDay(now);
    return Array.from({ length: count }, (_, index) => addDays(first, index));
}
