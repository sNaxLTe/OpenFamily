import React, { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useWebSocketUpdates } from '../hooks/useWebSocketUpdates';
import { api } from '../lib/api';
import { DEFAULT_EVENT_COLOR, memberColor, memberLabelColor, resolveEventColor, softLabelStyle } from '../lib/eventColor';
import { matchPrefixSuggestions } from '../lib/comboboxSuggestions';
import { prefillTimeKeepDate } from '../lib/appointmentPrefill';
import { resolveAppointmentDeepLink } from '../lib/calendarDeepLink';
import { useComboboxSuggestions } from '../lib/useComboboxSuggestions';
import { apiBase } from '../lib/serverConfig';
import { Plus, ChevronLeft, ChevronRight, Calendar as CalendarIcon, Edit2, Trash2, Clock, CalendarPlus, Copy, Check, RefreshCw, Search, X, Cake } from 'lucide-react';
import { Card, CardContent, Button, Dialog, Input, Textarea, Badge, Select, DatePicker } from '../components/ui';
import { format, startOfMonth, endOfMonth, eachDayOfInterval, isSameMonth, isSameDay, isToday, addMonths, subMonths, addDays, startOfWeek, endOfWeek, startOfDay, endOfDay } from 'date-fns';
import { dateLocale, formatTime, orderIsoWeekdays, weekStartsOn } from '../i18n/format';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { useCategories } from '../hooks/useCategories';
import ReminderPicker, { reminderMinutesOf } from '../components/app/ReminderPicker';
import LocationLink from '../components/app/LocationLink';
import RelativeEventTimeBadge from '../components/app/RelativeEventTimeBadge';
import ExternalCalendars from '../components/app/ExternalCalendars';
import { useHolidays } from '../hooks/useHolidays';
import { naiveDay, publicHolidayOn, schoolHolidaysOn } from '../lib/holidays';
import { segmentRanges } from '../lib/holidaySegments';
import { HolidayBanner, useShortHolidayName } from '../components/app/HolidayDayBadges';

interface Appointment {
    id: string;
    occurrence_id?: string;
    series_id?: string;
    occurrence_date?: string;
    is_recurring_occurrence?: boolean;
    series_start_time?: string;
    series_end_time?: string;
    recurrence_frequency?: 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly';
    recurrence_interval?: number;
    recurrence_until?: string;
    title: string;
    description?: string;
    start_time: string;
    end_time?: string;
    location?: string;
    family_member_ids?: string[];
    family_members_data?: Array<{ id: string; name: string; color: string }>;
    reminder_30min?: boolean;
    reminder_1hour?: boolean;
    reminder_minutes?: number[];
    notes?: string;
    color?: string;
    is_all_day?: boolean;
    linked_budget_entry_id?: string | null;
    linked_recurring_expense_id?: string | null;
    /** Set on events copied from a followed calendar (Google, Outlook...). */
    subscription_id?: string | null;
    subscription_name?: string | null;
    /** A birthday, worked out by the server from a date of birth on the Family page. */
    kind?: 'birthday';
    birthday?: { member_id: string; name: string; age: number; birth_date: string };
}

interface FamilyMember {
    id: string;
    name: string;
    color: string;
}

const splitDateTime = (value?: string) => {
    if (!value) {
        return { date: '', time: '' };
    }
    const normalized = value.replace(' ', 'T');
    const [datePart = '', timePart = ''] = normalized.split('T');
    return {
        date: datePart.slice(0, 10),
        time: timePart.slice(0, 5),
    };
};

const combineDateTime = (date: string, time: string) => {
    if (!date || !time) {
        return '';
    }
    return `${date}T${time}`;
};

const addMinutes = (dateTime: string, minutes: number) => {
    const base = new Date(dateTime.length === 16 ? `${dateTime}:00` : dateTime);
    if (Number.isNaN(base.getTime())) {
        return '';
    }
    base.setMinutes(base.getMinutes() + minutes);
    return format(base, "yyyy-MM-dd'T'HH:mm");
};

const naiveDateTimeMs = (value?: string): number | null => {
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

const formatNaiveDateTimeMs = (value: number): string => {
    const date = new Date(value);
    const pad = (part: number) => String(part).padStart(2, '0');

    return [
        date.getUTCFullYear(),
        '-',
        pad(date.getUTCMonth() + 1),
        '-',
        pad(date.getUTCDate()),
        'T',
        pad(date.getUTCHours()),
        ':',
        pad(date.getUTCMinutes()),
    ].join('');
};

const shiftSeriesDateTime = (
    seriesValue: string | undefined,
    occurrenceValue: string | undefined,
    editedValue: string
): string => {
    const seriesMs = naiveDateTimeMs(seriesValue);
    const occurrenceMs = naiveDateTimeMs(occurrenceValue);
    const editedMs = naiveDateTimeMs(editedValue);

    if (seriesMs === null || occurrenceMs === null || editedMs === null) {
        return editedValue;
    }

    return formatNaiveDateTimeMs(seriesMs + (editedMs - occurrenceMs));
};

const APPOINTMENT_COLORS = [
    { name: 'Red', color: '#DC2626' },
    { name: 'Orange', color: '#F97316' },
    { name: 'Yellow', color: '#EAB308' },
    { name: 'Lime', color: '#84CC16' },
    { name: 'Green', color: '#22C55E' },
    { name: 'Dark Green', color: '#166534' },
    { name: 'Aqua', color: '#2DD4BF' },
    { name: 'Cyan', color: '#06B6D4' },
    { name: 'Blue', color: '#3B82F6' },
    { name: 'Navy', color: '#1E3A8A' },
    { name: 'Purple', color: '#7C3AED' },
    { name: 'Violet', color: '#A855F7' },
    { name: 'Pink', color: '#EC4899' },
    { name: 'Magenta', color: '#C026D3' },
    { name: 'Brown', color: '#92400E' },
    { name: 'Black', color: '#111827' },
] as const;

const isLinkedToBudget = (appointment: Appointment) =>
    Boolean(appointment.linked_budget_entry_id || appointment.linked_recurring_expense_id);

const Calendar: React.FC = () => {
    const { t } = useTranslation(['calendar', 'budget', 'common', 'holidays']);
    const repeatEveryId = useId();
    const budgetCategoryId = useId();
    const membersLabelId = useId();
    const colorLabelId = useId();
    const feedUrlId = useId();
    const { user } = useAuth();
    const { actualTheme } = useTheme();
    const isDark = actualTheme === 'dark';
    const { categories } = useCategories();
    // Budget writes are parent-only on the server; children never see the option.
    const canBudgetEdit = Boolean(user?.is_owner) || (user?.role ?? '').toLowerCase() !== 'enfant';
    const currency = user?.currency || 'EUR';
    const [addToBudget, setAddToBudget] = useState(false);
    const [budgetAmount, setBudgetAmount] = useState('');
    const [budgetCategory, setBudgetCategory] = useState('Maison');
    const [budgetIsExpense, setBudgetIsExpense] = useState(true);
    const [currentDate, setCurrentDate] = useState(new Date());
    const [now, setNow] = useState(() => new Date());
    // The month grid includes leading/trailing days from adjacent months: at
    // New Year it can touch two calendar years, and both need their holidays.
    const holidayState = useHolidays([
        startOfWeek(startOfMonth(currentDate), { weekStartsOn: weekStartsOn() }).getFullYear(),
        endOfWeek(endOfMonth(currentDate), { weekStartsOn: weekStartsOn() }).getFullYear(),
    ]);
    const { publicHolidays, schoolHolidays } = holidayState;
    const shortHolidayName = useShortHolidayName();
    const [appointments, setAppointments] = useState<Appointment[]>([]);
    // Feature 8: the "upcoming" list reads a rolling 60-day window from today (G3),
    // separate from the month grid's own query.
    const [upcomingAppointments, setUpcomingAppointments] = useState<Appointment[]>([]);
    const [allAppointments, setAllAppointments] = useState<Appointment[]>([]);
    const [searchQuery, setSearchQuery] = useState('');
    const [familyMembers, setFamilyMembers] = useState<FamilyMember[]>([]);
    const [loading, setLoading] = useState(true);
    const [initialAppointmentListsLoaded, setInitialAppointmentListsLoaded] = useState(false);
    const [dialogOpen, setDialogOpen] = useState(false);
    const [editingAppointment, setEditingAppointment] = useState<Appointment | null>(null);
    const [error, setError] = useState('');
    const [endManuallySet, setEndManuallySet] = useState(false);
    const navigate = useNavigate();

    const [feedDialogOpen, setFeedDialogOpen] = useState(false);
    const [feedToken, setFeedToken] = useState<string | null>(null);
    const [feedCopied, setFeedCopied] = useState(false);

    // History-awareness now lives inside the Dialog component itself (every
    // dialog pushes one history entry; back/swipe-back closes it instead of
    // leaving the app in the standalone PWA). The editor below is
    // dismissible={false}: unsaved form input is never lost to an outside tap
    // or a back gesture — X / explicit buttons / Escape only.

    const [formData, setFormData] = useState({
        title: '',
        description: '',
        start_time: '',
        end_time: '',
        location: '',
        family_member_ids: [] as string[],
        reminder_minutes: [] as number[],
        notes: '',
        color: DEFAULT_EVENT_COLOR,
        is_all_day: false,
        recurrence_frequency: 'none' as 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly',
        recurrence_interval: 1,
        recurrence_until: '',
    });
    // B2: the color follows the assignee until the user picks one manually.
    const [colorTouched, setColorTouched] = useState(false);

    // Selecting a suggestion pre-fills times, reminders, assignee and color
    // (via B2's follow-the-assignee rule) — everything stays editable, nothing
    // is saved without an explicit submit.
    // H1: the suggestion's TIMES are always taken, but its DATE never is —
    // the date already in the form (the calendar day the creation started
    // from, or the current default) always wins.
    const applySuggestion = (s: Appointment) => {
        setFormData((prev) => {
            // family_member_ids is the canonical key; family_members_data is the
            // enriched fallback for objects that only carry the member rows
            // (legacy/derived shapes) — same ids either way.
            const ids = s.family_member_ids ?? s.family_members_data?.map((m) => m.id) ?? [];
            const nextStart = prefillTimeKeepDate(prev.start_time, s.start_time);
            return {
                ...prev,
                title: s.title,
                start_time: nextStart,
                // The end keeps its own date; if it had none, it follows the
                // start's (new) date — never the source appointment's date.
                end_time: prefillTimeKeepDate(prev.end_time, s.end_time, nextStart.slice(0, 10)),
                reminder_minutes: reminderMinutesOf(s),
                family_member_ids: ids,
                color: colorTouched ? prev.color : memberColor(ids, familyMembers),
            };
        });
    };

    // B3: title autocompletion on the shared combobox hook — debounced prefix
    // match over recent appointments (last 12 months + future, deduped by
    // title, most recent first, max 6); the appointment being edited is
    // excluded. The hook also owns the first-Escape-closes-only-the-list rule.
    const titleCombo = useComboboxSuggestions<Appointment>({
        query: formData.title,
        listId: 'title-suggestions',
        compute: (q) => matchPrefixSuggestions({
            query: q,
            items: allAppointments,
            getText: (a) => a.title ?? '',
            filter: (a) => {
                if (a.id === editingAppointment?.id || !a.title) return false;
                if (!a.start_time) return true;
                const cutoff = new Date();
                cutoff.setFullYear(cutoff.getFullYear() - 1);
                return new Date(a.start_time) >= cutoff;
            },
            compare: (a, b) => (b.start_time || '').localeCompare(a.start_time || ''),
            limit: 6,
        }),
        onSelect: applySuggestion,
    });

    const [recurrenceScopeAction, setRecurrenceScopeAction] = useState<{
        mode: 'edit' | 'delete';
        appointment: Appointment;
        payload?: any;
        returnToEditor: boolean;
    } | null>(null);

    // A birthday that was tapped: shown, never edited.
    const [birthdayShown, setBirthdayShown] = useState<Appointment | null>(null);
    // A tapped calendar day: its detail panel opens directly (feature 7, the
    // old "choice" intermediate is gone); the "+" button lives inside the panel.
    const [dayAction, setDayAction] = useState<{
        date: Date;
        appointments: Appointment[];
    } | null>(null);

    useEffect(() => {
        const id = window.setInterval(() => setNow(new Date()), 60_000);
        return () => window.clearInterval(id);
    }, []);

    useEffect(() => {
        let active = true;
        setInitialAppointmentListsLoaded(false);
        void Promise.allSettled([
            loadAppointments(),
            loadAllAppointments(),
            loadUpcomingAppointments(),
        ]).then(() => {
            if (active) setInitialAppointmentListsLoaded(true);
        });
        void loadFamilyMembers();
        return () => { active = false; };
    }, [currentDate]);

    useWebSocketUpdates('appointments', () => {
        void loadAppointments();
        void loadAllAppointments();
        void loadUpcomingAppointments();
    });

    const loadAllAppointments = async () => {
        try {
            const response = await api.get<{ success: boolean; data: Appointment[] }>(
                '/api/appointments'
            );
            if (response.success) {
                setAllAppointments(response.data);
            }
        } catch (error) {
            console.error('Failed to load Calendar Events for search:', error);
        }
    };

    // Feature 8: upcoming appointments over a rolling 60-day window from today (G3)
    // (the API accepts any date range; only the bounds change).
    const loadUpcomingAppointments = async () => {
        try {
            const start = format(new Date(), "yyyy-MM-dd'T'00:00:00");
            const end = format(addDays(new Date(), 60), "yyyy-MM-dd'T'23:59:59");
            const response = await api.get<{ success: boolean; data: Appointment[] }>(
                `/api/appointments?start_date=${start}&end_date=${end}`
            );
            if (response.success) {
                setUpcomingAppointments(response.data);
            }
        } catch (error) {
            console.error('Failed to load upcoming appointments:', error);
        }
    };

    const loadAppointments = async () => {
        try {
            // Naive local strings: start_time/end_time are stored as local
            // "YYYY-MM-DDTHH:mm:ss" without timezone, so query bounds must match.
            const start = format(startOfMonth(currentDate), "yyyy-MM-dd'T'00:00:00");
            const end = format(endOfMonth(currentDate), "yyyy-MM-dd'T'23:59:59");
            const response = await api.get<{ success: boolean; data: Appointment[] }>(
                `/api/appointments?start_date=${start}&end_date=${end}`
            );
            if (response.success) {
                setAppointments(response.data);
            }
        } catch (error) {
            console.error('Failed to load appointments:', error);
            setError(error instanceof Error ? error.message : t('calendar:errors.loadAppointments'));
        } finally {
            setLoading(false);
        }
    };

    const loadFamilyMembers = async () => {
        try {
            const response = await api.get<{ success: boolean; data: FamilyMember[] }>('/api/family');
            if (response.success) {
                setFamilyMembers(response.data);
            }
        } catch (error) {
            console.error('Failed to load family members:', error);
            setError(error instanceof Error ? error.message : t('calendar:errors.loadMembers'));
        }
    };

    // In same-origin production builds apiBase() is '' — fall back to the page
    // origin so the subscription URL is absolute (and webcal:// rewriting works).
    const feedBaseUrl = apiBase() || window.location.origin;
    const feedUrl = feedToken ? `${feedBaseUrl}/api/calendar/${feedToken}/openfamily.ics` : '';
    const feedWebcalUrl = feedUrl.replace(/^https?:\/\//, 'webcal://');

    const openFeedDialog = async () => {
        setFeedDialogOpen(true);
        setFeedCopied(false);
        if (!feedToken) {
            try {
                const res = await api.get<{ success: boolean; data: { token: string } }>('/api/calendar/token');
                if (res.success) setFeedToken(res.data.token);
            } catch (err) {
                setError(err instanceof Error ? err.message : t('calendar:errors.icalFetch'));
            }
        }
    };

    const resetFeedToken = async () => {
        if (!confirm(t('calendar:confirmRegen'))) return;
        try {
            const res = await api.post<{ success: boolean; data: { token: string } }>('/api/calendar/token/reset', {});
            if (res.success) {
                setFeedToken(res.data.token);
                setFeedCopied(false);
            }
        } catch (err) {
            setError(err instanceof Error ? err.message : t('calendar:errors.icalRegen'));
        }
    };

    const copyFeedUrl = async () => {
        try {
            await navigator.clipboard.writeText(feedUrl);
            setFeedCopied(true);
            setTimeout(() => setFeedCopied(false), 2000);
        } catch {
            /* clipboard unavailable */
        }
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');

        if (!formData.start_time) {
            setError(t('calendar:errors.startRequired'));
            return;
        }

        if (
            !formData.is_all_day
            && formData.end_time
            && new Date(formData.end_time).getTime() < new Date(formData.start_time).getTime()
        ) {
            setError(t('calendar:errors.endAfterStart'));
            return;
        }

        // An all-day appointment still stores real times, spanning the day it
        // starts on, so every existing query and the agenda views keep working.
        // Its reminders are cleared: "30 minutes before" means nothing without a
        // start time the user chose.
        if (!editingAppointment && addToBudget) {
            const amount = parseFloat(budgetAmount.replace(',', '.'));
            if (!Number.isFinite(amount) || amount <= 0) {
                setError(t('calendar:errors.budgetAmountInvalid'));
                return;
            }
        }

        const day = formData.start_time.slice(0, 10);
        const basePayload = formData.is_all_day
            ? {
                ...formData,
                start_time: `${day}T00:00`,
                end_time: `${day}T23:59`,
            }
            : formData;
        // B2: submit the effective color (follows the assignee unless picked).
        const payload = { ...basePayload, color: effectiveColor };

        try {
            if (editingAppointment?.subscription_id) {
                await api.put(`/api/appointments/${editingAppointment.id}`, {
                    family_member_ids: formData.family_member_ids,
                    reminder_minutes: formData.reminder_minutes,
                    notes: formData.notes,
                });
                setDialogOpen(false);
                resetForm();
                loadAppointments();
                return;
            }

            if (
                editingAppointment?.is_recurring_occurrence &&
                editingAppointment.occurrence_date
            ) {
                setRecurrenceScopeAction({
                    mode: 'edit',
                    appointment: editingAppointment,
                    payload: { ...payload },
                    returnToEditor: true,
                });
                setDialogOpen(false);
                return;
            }

            if (editingAppointment) {
                await api.put(`/api/appointments/${editingAppointment.id}`, payload);
                // A linked budget item follows the event's new date and recurrence.
                if (canBudgetEdit && isLinkedToBudget(editingAppointment)) {
                    await api.post(`/api/budget/from-appointment/${editingAppointment.id}`, {});
                }
            } else {
                const created = await api.post<{ success: boolean; data: Appointment }>(
                    '/api/appointments',
                    payload
                );
                if (addToBudget && canBudgetEdit && created.success && created.data?.id) {
                    await api.post(`/api/budget/from-appointment/${created.data.id}`, {
                        amount: parseFloat(budgetAmount.replace(',', '.')),
                        category: budgetCategory,
                        is_expense: budgetIsExpense,
                    });
                }
            }

            setDialogOpen(false);
            resetForm();
            loadAppointments();
        } catch (error) {
            console.error('Failed to save appointment:', error);
            setError(error instanceof Error ? error.message : t('calendar:errors.save'));
        }
    };

    const handleDelete = async (
        appointment: Appointment,
        returnToEditor = false
    ) => {
        if (
            appointment.is_recurring_occurrence &&
            appointment.occurrence_date
        ) {
            setRecurrenceScopeAction({
                mode: 'delete',
                appointment,
                returnToEditor,
            });

            if (returnToEditor) {
                setDialogOpen(false);
            }

            return;
        }

        if (!confirm(t('calendar:confirmDelete'))) return;

        try {
            await api.delete(`/api/appointments/${appointment.id}`);
            setDialogOpen(false);
            resetForm();
            loadAppointments();
        } catch (error) {
            console.error('Failed to delete appointment:', error);
            setError(error instanceof Error ? error.message : t('calendar:errors.delete'));
        }
    };

    const applyRecurringScope = async (scope: 'this' | 'all') => {
        const action = recurrenceScopeAction;
        if (!action) return;

        const { appointment } = action;

        try {
            if (action.mode === 'delete') {
                if (scope === 'this') {
                    await api.delete(
                        `/api/appointments/${appointment.id}/occurrences/${appointment.occurrence_date}`
                    );
                } else {
                    await api.delete(`/api/appointments/${appointment.id}`);
                }
            } else {
                const payload = { ...(action.payload || {}) };

                if (scope === 'this') {
                    delete payload.recurrence_frequency;
                    delete payload.recurrence_interval;
                    delete payload.recurrence_until;

                    await api.put(
                        `/api/appointments/${appointment.id}/occurrences/${appointment.occurrence_date}`,
                        payload
                    );
                } else {
                    if (
                        payload.start_time &&
                        appointment.series_start_time &&
                        appointment.start_time
                    ) {
                        payload.start_time = shiftSeriesDateTime(
                            appointment.series_start_time,
                            appointment.start_time,
                            payload.start_time
                        );
                    }

                    if (
                        payload.end_time &&
                        appointment.series_end_time &&
                        appointment.end_time
                    ) {
                        payload.end_time = shiftSeriesDateTime(
                            appointment.series_end_time,
                            appointment.end_time,
                            payload.end_time
                        );
                    }

                    await api.put(
                        `/api/appointments/${appointment.id}`,
                        payload
                    );
                    if (canBudgetEdit && isLinkedToBudget(appointment)) {
                        await api.post(`/api/budget/from-appointment/${appointment.id}`, {});
                    }
                }
            }

            setRecurrenceScopeAction(null);
            setDialogOpen(false);
            resetForm();
            await loadAppointments();
        } catch (error) {
            console.error('Recurring appointment scope action failed:', error);
            setError(
                error instanceof Error
                    ? error.message
                    : action.mode === 'delete'
                        ? t('calendar:errors.delete')
                        : t('calendar:errors.save')
            );
        }
    };

    const handleEdit = (appointment: Appointment) => {
        // A birthday is not an appointment anyone typed: it comes from the
        // Family page, and that is where its date is changed.
        if (appointment.kind === 'birthday') {
            setBirthdayShown(appointment);
            return;
        }
        setEditingAppointment(appointment);
        setEndManuallySet(Boolean(appointment.end_time));
        setFormData({
            title: appointment.title,
            description: appointment.description || '',
            start_time: appointment.start_time.slice(0, 16),
            end_time: appointment.end_time
                ? appointment.end_time.slice(0, 16)
                : '',
            location: appointment.location || '',
            family_member_ids: appointment.family_member_ids || [],
            reminder_minutes: reminderMinutesOf(appointment),
            notes: appointment.notes || '',
            color: appointment.color || DEFAULT_EVENT_COLOR,
            is_all_day: Boolean(appointment.is_all_day),
            recurrence_frequency: appointment.recurrence_frequency || 'none',
            recurrence_interval: appointment.recurrence_interval || 1,
            recurrence_until: appointment.recurrence_until
                ? appointment.recurrence_until.slice(0, 10)
                : '',
        });
        // B2 (arbitrage Axel): à l'ouverture — création OU édition — la couleur
        // suit l'assigné (colorTouched=false). Conséquence assumée: sauvegarder
        // une édition sans toucher au sélecteur réécrit la couleur de l'assigné.
        setColorTouched(false);
        setDialogOpen(true);
    };

    const openNewEventForDate = (date: Date) => {
        // Always start from a clean slate: a previously opened edit dialog must
        // not leak its appointment or form values into a new creation.
        resetForm();
        setFormData((prev) => ({
            ...prev,
            start_time: format(date, "yyyy-MM-dd'T'09:00"),
            end_time: format(date, "yyyy-MM-dd'T'10:00"),
        }));
        setDialogOpen(true);
    };

    // E6: deep link /calendar?new=1 (bouton + flottant « Ajouter un rendez-vous »)
    // opens the editor directly on the current day, focus on the title. The
    // param is purged with replace so back/refresh never reopens it. Same
    // mechanics as /budget?new=1.
    const [searchParams, setSearchParams] = useSearchParams();
    useEffect(() => {
        if (searchParams.get('new') !== '1') return;
        setSearchParams({}, { replace: true });
        if (!(Boolean(user?.is_owner) || (user?.role ?? '').toLowerCase() !== 'enfant')) return;
        openNewEventForDate(new Date());
        // Poll briefly until the editor is mounted, then focus the title.
        // No cleanup: purging the param re-runs this effect and would cancel
        // a pending timer; the dialog-exists guard makes late fires no-ops.
        let n = 0;
        const iv = setInterval(() => {
            const el = document.querySelector<HTMLElement>('[role="dialog"] input[role="combobox"]');
            if (el) { el.focus(); clearInterval(iv); }
            else if (++n > 10) clearInterval(iv);
        }, 100);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [searchParams, setSearchParams, user]);

    // T1: /calendar?edit=<occurrenceId||id> opens the SAME editor as a tap on
    // an appointment in the existing Calendar surfaces. Recurring occurrence
    // ids only exist in the EXPANDED month/upcoming lists, never in the raw
    // master list, so resolve against all three before purging the param.
    useEffect(() => {
        const editId = searchParams.get('edit');
        if (!editId) return;
        const candidates = [...upcomingAppointments, ...appointments, ...allAppointments];
        const { appointment, purge } = resolveAppointmentDeepLink(
            candidates,
            editId,
            initialAppointmentListsLoaded,
        );
        // Never purge a valid recurring link while its expanded requests are in
        // flight. Once all three initial loads settle, an unknown id is invalid.
        if (!appointment) {
            if (purge) setSearchParams({}, { replace: true });
            return;
        }
        setSearchParams({}, { replace: true });
        setCurrentDate(new Date(`${appointment.start_time.slice(0, 10)}T12:00:00`));
        handleEdit(appointment);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [searchParams, setSearchParams, allAppointments, appointments, upcomingAppointments, initialAppointmentListsLoaded]);

    // Feature 7: a click on a day opens its detail panel directly, whether or
    // not the day has appointments — the "+" button is inside the panel.
    const handleCalendarDayClick = (date: Date, dayAppointments: Appointment[]) => {
        setDayAction({ date, appointments: dayAppointments });
    };

    const resetForm = () => {
        setEditingAppointment(null);
        setColorTouched(false);
        setEndManuallySet(false);
        setAddToBudget(false);
        setBudgetAmount('');
        setBudgetCategory('Maison');
        setBudgetIsExpense(true);
        setFormData({
            title: '',
            description: '',
            start_time: '',
            end_time: '',
            location: '',
            family_member_ids: [],
            reminder_minutes: [],
            notes: '',
            color: DEFAULT_EVENT_COLOR,
            is_all_day: false,
            recurrence_frequency: 'none',
            recurrence_interval: 1,
            recurrence_until: '',
        });
    };

    const isSubscribedEvent = Boolean(editingAppointment?.subscription_id);
    // B2: effective color — manual pick wins, otherwise it follows the first
    // assigned member (see lib/eventColor).
    const effectiveColor = resolveEventColor({
        color: formData.color,
        colorTouched,
        memberIds: formData.family_member_ids,
        members: familyMembers,
    });
    const startParts = splitDateTime(formData.start_time);
    const endParts = splitDateTime(formData.end_time);
    const selectedDate = startParts.date || format(new Date(), 'yyyy-MM-dd');
    const selectedStartTime = startParts.time || '09:00';
    const selectedEndDate = endParts.date || selectedDate;
    const selectedEndTime = endParts.time || '10:00';

    const handleDateChange = (nextDate: string) => {
        setFormData((prev) => {
            const currentStartTime = splitDateTime(prev.start_time).time || '09:00';
            const nextStart = combineDateTime(nextDate, currentStartTime);
            const currentEnd = splitDateTime(prev.end_time);
            const endDateToUse = endManuallySet && currentEnd.date ? currentEnd.date : nextDate;
            const endTimeToUse = endManuallySet && currentEnd.time ? currentEnd.time : '10:00';
            const nextEnd = endManuallySet ? combineDateTime(endDateToUse, endTimeToUse) : addMinutes(nextStart, 60);
            return {
                ...prev,
                start_time: nextStart,
                end_time: nextEnd,
            };
        });
    };

    const handleStartTimeChange = (nextTime: string) => {
        setFormData((prev) => {
            const date = splitDateTime(prev.start_time).date || format(new Date(), 'yyyy-MM-dd');
            const nextStart = combineDateTime(date, nextTime);
            const nextEnd = endManuallySet ? prev.end_time : addMinutes(nextStart, 60);
            return {
                ...prev,
                start_time: nextStart,
                end_time: nextEnd,
            };
        });
    };

    const handleEndDateChange = (nextDate: string) => {
        setEndManuallySet(true);
        setFormData((prev) => {
            const time = splitDateTime(prev.end_time).time || '10:00';
            return {
                ...prev,
                end_time: combineDateTime(nextDate, time),
            };
        });
    };

    const handleEndTimeChange = (nextTime: string) => {
        setEndManuallySet(true);
        setFormData((prev) => {
            const date = splitDateTime(prev.end_time).date || splitDateTime(prev.start_time).date || format(new Date(), 'yyyy-MM-dd');
            return {
                ...prev,
                end_time: combineDateTime(date, nextTime),
            };
        });
    };

    const applyDurationPreset = (minutes: number) => {
        setEndManuallySet(true);
        setFormData((prev) => {
            const date = splitDateTime(prev.start_time).date || format(new Date(), 'yyyy-MM-dd');
            const startTime = splitDateTime(prev.start_time).time || '09:00';
            const start = combineDateTime(date, startTime);
            return {
                ...prev,
                start_time: start,
                end_time: addMinutes(start, minutes),
            };
        });
    };

    const monthStart = startOfMonth(currentDate);
    const monthEnd = endOfMonth(currentDate);
    const calendarStart = startOfWeek(monthStart, { weekStartsOn: weekStartsOn() });
    const calendarEnd = endOfWeek(monthEnd, { weekStartsOn: weekStartsOn() });
    const calendarDays = eachDayOfInterval({ start: calendarStart, end: calendarEnd });
    const calendarWeeks: Date[][] = [];
    for (let index = 0; index < calendarDays.length; index += 7) {
        calendarWeeks.push(calendarDays.slice(index, index + 7));
    }
    const calendarWeekKeys = calendarWeeks.map((week) => week.map((day) => format(day, 'yyyy-MM-dd')));
    const appointmentSegments = segmentRanges(appointments, calendarWeekKeys);

    const isSingleDayAppointment = (apt: Appointment): boolean => {
        const start = naiveDay(apt.start_time);
        const end = apt.end_time ? naiveDay(apt.end_time) : start;
        return Boolean(start && end && start === end);
    };

    const getAppointmentsForDay = (date: Date) => {
        return appointments.filter((apt) => {
            const start = new Date(apt.start_time);
            if (!apt.end_time) return isSameDay(start, date);
            const end = new Date(apt.end_time);
            return start <= endOfDay(date) && end >= startOfDay(date);
        });
    };

    const weekDaysRaw = t('common:daysShort', { returnObjects: true }) as string[];
    const weekDays = orderIsoWeekdays(weekDaysRaw);

    const normalizedSearchQuery = searchQuery.trim().toLowerCase();

    const searchResults = normalizedSearchQuery
        ? allAppointments.filter((apt) => {
            const searchableText = [
                apt.title,
                apt.description,
                apt.location,
                apt.notes,
                ...(apt.family_members_data || []).map((member) => member.name),
            ]
                .filter(Boolean)
                .join(' ')
                .toLowerCase();

            return searchableText.includes(normalizedSearchQuery);
        })
        : [];

    if (loading) {
        return (
            <div className="flex h-full items-center justify-center min-h-[50vh]">
                <div className="flex flex-col items-center gap-4">
                    <div className="spinner-brand" />
                    <p className="text-muted-foreground font-medium animate-pulse">{t('calendar:loading')}</p>
                </div>
            </div>
        );
    }

    // Feature 8: "à venir" at day granularity — today counts, past days do not.
    const visibleUpcoming = upcomingAppointments
        .filter((apt) => new Date(apt.start_time) >= startOfDay(new Date()))
        .sort((a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime());

    return (
        <div className="space-y-6">
            {error ? (
                <div className="rounded-input border border-danger/30 bg-danger/10 px-4 py-3 text-caption text-danger-ink">
                    {error}
                </div>
            ) : null}
            {holidayState.error ? (
                <div role="alert" className="rounded-input border border-danger/30 bg-danger/10 px-4 py-3 text-caption text-danger-ink">
                    {t('holidays:error')}
                </div>
            ) : null}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                    <h2 className="text-h1 mb-1">{t('calendar:title')}</h2>
                    <p className="text-muted-foreground text-body">{t('calendar:subtitle')}</p>
                </div>
                <div className="flex items-center gap-2">
                    <Button
                        variant="secondary"
                        onClick={openFeedDialog}
                        title={t('calendar:external.button')}
                        aria-label={t('calendar:external.button')}
                    >
                        <CalendarPlus className="w-4 h-4 sm:mr-2" />
                        <span className="hidden sm:inline">{t('calendar:external.button')}</span>
                    </Button>
                    <Button className="flex-1 sm:flex-none" onClick={() => openNewEventForDate(new Date())}>
                        <Plus className="w-4 h-4 mr-2" />
                        <span className="whitespace-nowrap">{t('calendar:newAppointment')}</span>
                    </Button>
                </div>
            </div>

            {/* Calendar Events Search */}
            <Card>
                <CardContent className="p-4 sm:p-6">
                    <div className="relative">
                        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                        <input
                            type="search"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            placeholder={t('calendar:search.placeholder')}
                            className="input-nexus w-full pl-10 pr-10"
                        />
                        {searchQuery && (
                            <button
                                type="button"
                                onClick={() => setSearchQuery('')}
                                className="absolute right-3 top-1/2 -m-3 -translate-y-1/2 p-3 text-muted-foreground hover:text-foreground"
                                aria-label={t('calendar:search.clear')}
                            >
                                <X className="h-4 w-4" />
                            </button>
                        )}
                    </div>

                    {normalizedSearchQuery && (
                        <div className="mt-4">
                            <p className="mb-3 text-body-sm text-muted-foreground">
                                {t('calendar:search.resultCount', { count: searchResults.length })}
                            </p>

                            {searchResults.length === 0 ? (
                                <p className="rounded-input bg-surface-2 p-4 text-body-sm text-muted-foreground">
                                    {t('calendar:search.noResults')}
                                </p>
                            ) : (
                                <div className="space-y-2">
                                    {searchResults.map((apt) => (
                                        <button
                                            key={apt.id}
                                            type="button"
                                            onClick={() => handleEdit(apt)}
                                            className="flex w-full items-start gap-3 rounded-lg border border-border bg-card p-3 text-left transition-colors hover:bg-nexus-background"
                                        >
                                            <span
                                                className="mt-1 h-4 w-4 flex-shrink-0 rounded-full border border-border"
                                                style={{ backgroundColor: apt.color || DEFAULT_EVENT_COLOR }}
                                            />
                                            <div className="min-w-0 flex-1">
                                                <div className="font-semibold text-body">
                                                    {apt.title}
                                                </div>
                                                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-body-sm text-muted-foreground">
                                                    <span>
                                                        {format(new Date(apt.start_time), 'dd MMM yyyy', { locale: dateLocale() })} {formatTime(apt.start_time)}
                                                    </span>
                                                    {apt.location && (
                                                        <span>{apt.location}</span>
                                                    )}
                                                </div>
                                                {apt.description && (
                                                    <p className="mt-1 line-clamp-2 text-body-sm text-muted-foreground">
                                                        {apt.description}
                                                    </p>
                                                )}
                                                {(apt.family_members_data || []).length > 0 && (
                                                    <div className="mt-2 flex flex-wrap gap-1">
                                                        {(apt.family_members_data || []).map((member) => (
                                                            <Badge key={member.id} variant="primary">
                                                                {member.name}
                                                            </Badge>
                                                        ))}
                                                    </div>
                                                )}
                                            </div>
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}
                </CardContent>
            </Card>

            {/* Calendar Header */}
            <Card>
                <CardContent className="p-3 sm:p-6">
                    {/* The month stays whole: on a narrow phone the three buttons go below it. */}
                    <div className="mb-4 flex flex-wrap items-center justify-between gap-2 sm:mb-6">
                        <h2 className="whitespace-nowrap text-h2 font-semibold capitalize">
                            {format(currentDate, 'MMMM yyyy', { locale: dateLocale() })}
                        </h2>
                        <div className="ml-auto flex flex-shrink-0 gap-2">
                            <Button
                                variant="secondary"
                                size="sm"
                                className="px-2.5 sm:px-4"
                                onClick={() => setCurrentDate(subMonths(currentDate, 1))}
                                aria-label={t('calendar:prevMonth')}
                            >
                                <ChevronLeft className="w-4 h-4" />
                            </Button>
                            <Button
                                variant="secondary"
                                size="sm"
                                className="px-3 sm:px-4"
                                onClick={() => setCurrentDate(new Date())}
                            >
                                {t('common:actions.today')}
                            </Button>
                            <Button
                                variant="secondary"
                                size="sm"
                                className="px-2.5 sm:px-4"
                                onClick={() => setCurrentDate(addMonths(currentDate, 1))}
                                aria-label={t('calendar:nextMonth')}
                            >
                                <ChevronRight className="w-4 h-4" />
                            </Button>
                        </div>
                    </div>

                    {/* Calendar Grid */}
                    <div className="grid grid-cols-7 gap-1 sm:gap-2">
                        {/* Week day headers */}
                        {weekDays.map((day) => (
                            <div
                                key={day}
                                className="truncate text-center text-micro sm:text-label font-semibold text-muted-foreground py-1 sm:py-2"
                            >
                                {day}
                            </div>
                        ))}

                        {/* Calendar days, chunked into weeks for continuous multi-day bars. */}
                        <div className="col-span-7 space-y-1 sm:space-y-2">
                            {calendarWeeks.map((week, weekIndex) => {
                                const weekSegments = appointmentSegments.filter((segment) => segment.weekIndex === weekIndex);
                                const bars = weekSegments.filter((segment) => segment.kind === 'bar');
                                const laneCount = bars.reduce((count, segment) => Math.max(count, segment.lane + 1), 0);
                                return (
                                    <div key={weekIndex} className="relative grid grid-cols-7 gap-1 sm:gap-2">
                                        {week.map((day, dayIndex) => {
                                            const dayIso = format(day, 'yyyy-MM-dd');
                                            const dayAppointments = getAppointmentsForDay(day);
                                            const singleDayAppointments = dayAppointments.filter(isSingleDayAppointment);
                                            const dayBars = bars.filter((segment) =>
                                                segment.startColumn <= dayIndex && segment.endColumn >= dayIndex);
                                            const isCurrentMonth = isSameMonth(day, currentDate);
                                            const isTodayDate = isToday(day);
                                            const vacationRanges = schoolHolidaysOn(dayIso, schoolHolidays);
                                            const publicHoliday = publicHolidayOn(dayIso, publicHolidays);
                                            const vacationStarts = vacationRanges.some((range) => range.start_date === dayIso);
                                            const isVacation = isCurrentMonth && vacationRanges.length > 0;
                                            const ariaLabel = [
                                                t('calendar:openDay', { date: format(day, 'd MMMM', { locale: dateLocale() }) }),
                                                publicHoliday ? shortHolidayName(publicHoliday) : '',
                                                isVacation ? t('holidays:schoolHolidays') : '',
                                            ].filter(Boolean).join(' · ');

                                            return (
                                                <div
                                                    key={dayIso}
                                                    role="button"
                                                    tabIndex={isCurrentMonth ? 0 : -1}
                                                    onClick={() => isCurrentMonth && handleCalendarDayClick(day, dayAppointments)}
                                                    onKeyDown={(e) => {
                                                        if (isCurrentMonth && (e.key === 'Enter' || e.key === ' ')) {
                                                            e.preventDefault();
                                                            handleCalendarDayClick(day, dayAppointments);
                                                        }
                                                    }}
                                                    className={`relative min-h-[52px] sm:min-h-[100px] p-1 sm:p-2 border rounded-lg cursor-pointer transition-all
                                                        ${isCurrentMonth ? 'bg-card hover:bg-nexus-background' : 'bg-surface-2'}
                                                        ${isTodayDate ? 'border-nexus-blue ring-2 ring-nexus-blue' : 'border-border'}
                                                        ${!isCurrentMonth && 'cursor-default'}`}
                                                    style={{
                                                        backgroundColor: isVacation
                                                            ? (isDark ? '#1F272E' : '#EDF0F3')
                                                            : undefined,
                                                    }}
                                                >
                                                    {/* The accessible name is derived from the content so it always
                                                        contains the visible text (day number, event titles, times):
                                                        WCAG 2.5.3 label-in-name. The sr-only span keeps the
                                                        "Open the <date>" action context that the visible content
                                                        alone does not convey; it is visually hidden (no layout shift). */}
                                                    <span className="sr-only">{ariaLabel}</span>
                                                    <div className="mb-1 flex h-6 items-center justify-center sm:justify-between">
                                                        <span
                                                            className={`text-body-sm ${publicHoliday
                                                                ? 'font-bold text-primary-ink'
                                                                : isTodayDate
                                                                    ? 'flex h-6 w-6 items-center justify-center rounded-full bg-primary-action font-medium text-primary-foreground'
                                                                    : isCurrentMonth
                                                                        ? 'font-medium text-foreground'
                                                                        : 'font-medium text-muted-foreground'}`}
                                                        >
                                                            {format(day, 'd')}
                                                        </span>
                                                        {(publicHoliday || vacationStarts) && (
                                                            <span className="ml-1 hidden flex-col items-end text-[8px] leading-tight sm:flex">
                                                                {publicHoliday && (
                                                                    <span className="max-w-20 truncate font-semibold text-primary-ink">
                                                                        {shortHolidayName(publicHoliday)}
                                                                    </span>
                                                                )}
                                                                {vacationStarts && (
                                                                    <span className="max-w-20 truncate text-muted-foreground">
                                                                        {t('holidays:schoolHolidays')}
                                                                    </span>
                                                                )}
                                                            </span>
                                                        )}
                                                    </div>

                                                    {/* Reserve the desktop bar lanes without moving tap targets. */}
                                                    <div className="hidden sm:block" style={{ height: laneCount * 18 }} aria-hidden />

                                                    {/* Phone: simple events are dots, max 3 then +N. */}
                                                    {singleDayAppointments.length > 0 && (
                                                        <div className="flex flex-wrap items-center justify-center gap-0.5 sm:hidden" aria-hidden>
                                                            {singleDayAppointments.slice(0, 3).map((apt) => (
                                                                <span
                                                                    key={apt.occurrence_id || apt.id}
                                                                    className="h-1.5 w-1.5 rounded-full"
                                                                    style={{ backgroundColor: apt.color || DEFAULT_EVENT_COLOR }}
                                                                />
                                                            ))}
                                                            {singleDayAppointments.length > 3 && (
                                                                <span className="text-[9px] leading-none text-muted-foreground">
                                                                    +{singleDayAppointments.length - 3}
                                                                </span>
                                                            )}
                                                        </div>
                                                    )}

                                                    {/* Desktop: existing simple-event chips, max 3 then +N. */}
                                                    <div className="hidden space-y-1 sm:block">
                                                        {singleDayAppointments.slice(0, 3).map((apt) => (
                                                            <div
                                                                key={apt.occurrence_id || apt.id}
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    handleEdit(apt);
                                                                }}
                                                                className="truncate rounded p-1 text-[10px] transition-shadow hover:shadow-sm"
                                                                style={{
                                                                    backgroundColor: `${apt.color || DEFAULT_EVENT_COLOR}20`,
                                                                    borderLeft: `3px solid ${apt.color || DEFAULT_EVENT_COLOR}`,
                                                                }}
                                                            >
                                                                <div className="truncate font-medium">
                                                                    {apt.kind === 'birthday' && <Cake className="mr-0.5 inline h-3 w-3 align-[-2px]" aria-hidden="true" />}
                                                                    {apt.title}
                                                                </div>
                                                                {apt.kind !== 'birthday' && (
                                                                    <div className="text-muted-foreground">{formatTime(apt.start_time)}</div>
                                                                )}
                                                            </div>
                                                        ))}
                                                        {singleDayAppointments.length > 3 && (
                                                            <div className="text-center text-[10px] text-muted-foreground">
                                                                {t('calendar:moreOthers', { count: singleDayAppointments.length - 3 })}
                                                            </div>
                                                        )}
                                                    </div>

                                                    {/* Phone: one fine 4px bar per multi-day segment. */}
                                                    {dayBars.length > 0 && (
                                                        <>
                                                            <div className="sm:hidden" style={{ height: dayBars.length * 6 }} aria-hidden />
                                                            <div className="absolute inset-x-1 bottom-1 flex flex-col gap-[2px] sm:hidden" aria-hidden>
                                                                {dayBars.map((segment) => {
                                                                    const startDay = naiveDay(segment.event.start_time);
                                                                    const endDay = segment.event.end_time
                                                                        ? naiveDay(segment.event.end_time)
                                                                        : startDay;
                                                                    const roundStart = startDay === dayIso ? 2 : 0;
                                                                    const roundEnd = endDay === dayIso ? 2 : 0;
                                                                    return (
                                                                        <span
                                                                            key={segment.key}
                                                                            className="block h-1 w-full"
                                                                            style={{
                                                                                backgroundColor: segment.event.color || DEFAULT_EVENT_COLOR,
                                                                                borderRadius: `${roundStart}px ${roundEnd}px ${roundEnd}px ${roundStart}px`,
                                                                            }}
                                                                        />
                                                                    );
                                                                })}
                                                            </div>
                                                        </>
                                                    )}
                                                </div>
                                            );
                                        })}

                                        {/* Desktop continuous bar layer. Bars are visual only: the
                                            existing day cell remains the single large tap target.
                                            top = border (1) + sm:p-2 (8) + fixed h-6 header (24)
                                            + mb-1 (4), exactly the in-flow lane reserve offset.
                                            Today uses a ring, not a wider border, so all cells
                                            keep the same offset. */}
                                        <div
                                            className="pointer-events-none absolute inset-x-0 hidden sm:block"
                                            style={{ top: 37, height: laneCount * 18 }}
                                            aria-hidden
                                        >
                                            {bars.map((segment) => {
                                                const color = segment.event.color || DEFAULT_EVENT_COLOR;
                                                const labelStyle = softLabelStyle(color, isDark);
                                                const span = segment.endColumn - segment.startColumn + 1;
                                                return (
                                                    <div
                                                        key={segment.key}
                                                        className="absolute flex items-center overflow-hidden px-2 text-[10px] font-medium"
                                                        style={{
                                                            ...labelStyle,
                                                            left: `calc(${segment.startColumn} * (100% / 7 + 0.5rem / 7))`,
                                                            width: `calc(${span} * (100% / 7 + 0.5rem / 7) - 0.5rem)`,
                                                            top: segment.lane * 18,
                                                            height: 16,
                                                            borderLeft: `3px ${segment.continuesBefore ? 'dashed' : 'solid'} ${color}`,
                                                            borderRight: `3px ${segment.continuesAfter ? 'dashed' : 'solid'} ${color}`,
                                                            borderRadius: `${segment.continuesBefore ? 0 : 7}px ${segment.continuesAfter ? 0 : 7}px ${segment.continuesAfter ? 0 : 7}px ${segment.continuesBefore ? 0 : 7}px`,
                                                        }}
                                                    >
                                                        {segment.continuesBefore && <span className="mr-1">…</span>}
                                                        <span className="truncate">{segment.event.title}</span>
                                                        {segment.continuesAfter && <span className="ml-1">…</span>}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                </CardContent>
            </Card>

            {/* Upcoming Appointments */}
            <Card>
                <CardContent className="p-6">
                    <h3 className="text-h2 font-semibold mb-1">{t('calendar:upcoming.title')}</h3>
                    <p className="text-body-sm text-muted-foreground mb-4">{t('calendar:upcoming.window')}</p>
                    <div className="space-y-3">
                        {visibleUpcoming
                            .map((apt) => (
                                <div
                                    key={apt.occurrence_id || apt.id}
                                    className="flex items-start gap-4 p-4 bg-nexus-background rounded-lg hover:shadow-sm transition-shadow"
                                >
                                    <div
                                        className="w-1 h-full rounded-full"
                                        style={{ backgroundColor: apt.color || DEFAULT_EVENT_COLOR }}
                                    />
                                    <div className="flex-1 min-w-0">
                                        <h4 className="font-semibold text-body mb-1 break-words">
                                            {apt.kind === 'birthday' && <Cake className="mr-1.5 inline h-4 w-4 align-[-2px] text-primary" aria-hidden="true" />}
                                            {apt.title}
                                        </h4>
                                        <div className="flex flex-wrap items-center gap-3 text-body-sm text-muted-foreground">
                                            <RelativeEventTimeBadge startTime={apt.start_time} allDay={apt.is_all_day} now={now} />
                                            <div className="flex items-center gap-1">
                                                <CalendarIcon className="w-4 h-4" />
                                                {format(new Date(apt.start_time), 'dd MMM yyyy', { locale: dateLocale() })}
                                                {apt.end_time && !isSameDay(new Date(apt.start_time), new Date(apt.end_time)) && (
                                                    <span> → {format(new Date(apt.end_time), 'dd MMM yyyy', { locale: dateLocale() })}</span>
                                                )}
                                            </div>
                                            {apt.kind !== 'birthday' && (
                                                <div className="flex items-center gap-1">
                                                    <Clock className="w-4 h-4" />
                                                    {formatTime(apt.start_time)}
                                                    {apt.end_time && ` - ${formatTime(apt.end_time)}`}
                                                </div>
                                            )}
                                            {apt.kind === 'birthday' && apt.birthday && (
                                                <div>{t('calendar:birthday.age', { count: apt.birthday.age })}</div>
                                            )}
                                            {/* H3: l'adresse est cliquable (menu Maps/Plans/Waze + copier) */}
                                            {apt.location && (
                                                <div className="flex items-center gap-1">
                                                    <LocationLink address={apt.location} />
                                                </div>
                                            )}
                                        </div>
                                        {(apt.family_members_data || []).length > 0 && apt.kind !== 'birthday' && (
                                            <div className="mt-2 flex flex-wrap gap-1">
                                                {/* H2 (round 1): chaque étiquette prénom prend la
                                                    couleur DU MEMBRE qui la porte ; repli sur la
                                                    couleur du rdv si le membre n'a pas de couleur. */}
                                                {(apt.family_members_data || []).map((m) => (
                                                    <Badge
                                                        key={m.id}
                                                        variant="secondary"
                                                        style={softLabelStyle(memberLabelColor(m.color, resolveEventColor({
                                                            color: apt.color || DEFAULT_EVENT_COLOR,
                                                            colorTouched: Boolean(apt.color),
                                                            memberIds: apt.family_member_ids ?? apt.family_members_data?.map((mm) => mm.id) ?? [],
                                                            members: familyMembers,
                                                        })), isDark)}
                                                    >
                                                        {m.name}
                                                    </Badge>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                    <div className="flex items-center gap-2">
                                        {apt.kind !== 'birthday' && (
                                            <Button variant="ghost" size="sm" onClick={() => handleEdit(apt)} aria-label={`${t('common:actions.edit')} — ${apt.title}`}>
                                                <Edit2 className="h-4 w-4" />
                                            </Button>
                                        )}
                                        {!apt.subscription_id && apt.kind !== 'birthday' && (
                                            <Button variant="ghost" size="sm" onClick={() => { void handleDelete(apt); }} aria-label={`${t('common:actions.delete')} — ${apt.title}`}>
                                                <Trash2 className="h-4 w-4 text-red-500" />
                                            </Button>
                                        )}
                                    </div>
                                </div>
                            ))}
                        {visibleUpcoming.length === 0 && (
                            <p className="text-center text-muted-foreground py-8">
                                {t('calendar:upcoming.empty')}
                            </p>
                        )}
                    </div>
                </CardContent>
            </Card>

            {/* A birthday: whose, which one, and where its date lives */}
            <Dialog
                open={Boolean(birthdayShown)}
                onOpenChange={(open) => { if (!open) setBirthdayShown(null); }}
                title={birthdayShown?.title ?? ''}
                description={birthdayShown ? format(new Date(birthdayShown.start_time), 'PPPP', { locale: dateLocale() }) : ''}
            >
                <div className="space-y-4">
                    <p className="flex items-center gap-2 text-body font-medium text-foreground">
                        <Cake className="h-5 w-5 text-primary" aria-hidden="true" />
                        {t('calendar:birthday.age', { count: birthdayShown?.birthday?.age ?? 0 })}
                    </p>
                    <p className="text-body-sm text-muted-foreground">{t('calendar:birthday.notice')}</p>
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button type="button" variant="secondary" onClick={() => setBirthdayShown(null)}>
                            {t('common:actions.close')}
                        </Button>
                        <Button type="button" onClick={() => navigate('/family')}>
                            {t('calendar:birthday.openFamily')}
                        </Button>
                    </div>
                </div>
            </Dialog>

            {/* Dialog */}
            <Dialog
                open={dialogOpen}
                dismissible={false}
                onOpenChange={(open) => {
                    setDialogOpen(open);
                    // Closing the dialog (Cancel, X, Escape) must drop any
                    // stale editing state so the next open never reuses it.
                    if (!open) resetForm();
                }}
                title={editingAppointment ? t('calendar:dialog.editTitle') : t('calendar:dialog.createTitle')}
                description={t('calendar:dialog.description')}
            >
                <form onSubmit={handleSubmit} className="space-y-4">
                    {isSubscribedEvent && (
                        <div className="rounded-input border border-primary/30 bg-primary-soft px-3 py-2 text-body-sm text-primary-ink">
                            {t('calendar:external.readOnlyNotice', { name: editingAppointment?.subscription_name || t('calendar:external.followedCalendar') })}
                        </div>
                    )}
                    {/* A followed calendar's event comes from its source: what, when
                        and where are locked; who, reminders and notes stay editable. */}
                    <fieldset disabled={isSubscribedEvent} className="min-w-0 space-y-4 disabled:pointer-events-none disabled:opacity-60">
                    {/* B3: combobox — debounced prefix suggestions from the family's
                        recent appointments; every field stays editable after a pick. */}
                    <div className="relative">
                        <Input
                            label={t('calendar:form.title')}
                            value={formData.title}
                            onChange={(e) => { setFormData({ ...formData, title: e.target.value }); titleCombo.openList(); }}
                            onFocus={titleCombo.onFocus}
                            onBlur={titleCombo.onBlur}
                            onKeyDown={titleCombo.onKeyDown}
                            {...titleCombo.inputAria}
                            required
                            placeholder={t('calendar:form.titlePlaceholder')}
                        />
                        {titleCombo.visible && (
                            <ul
                                id={titleCombo.listId}
                                role="listbox"
                                aria-label={t('calendar:form.titleSuggestions')}
                                className="absolute left-0 right-0 top-full z-50 mt-1 max-h-60 overflow-y-auto rounded-card border border-border bg-card shadow-surface-hover"
                            >
                                {titleCombo.suggestions.map((s, i) => (
                                    <li
                                        key={s.id}
                                        {...titleCombo.getOptionProps(i)}
                                        className={`flex min-h-11 cursor-pointer items-center gap-2 px-3 text-body-sm ${i === titleCombo.activeIndex ? 'bg-surface-2' : ''}`}
                                    >
                                        <span
                                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                                            style={{ backgroundColor: s.color || DEFAULT_EVENT_COLOR }}
                                        />
                                        <span className="truncate">{s.title}</span>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>
                    <Textarea
                        label={t('calendar:form.description')}
                        value={formData.description}
                        onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                        placeholder={t('calendar:form.descriptionPlaceholder')}
                        rows={3}
                    />
                    <div className="rounded-input border border-border bg-surface-2/40 p-3">
                        <div className="mb-3 flex items-center justify-between gap-3">
                            <p className="text-caption font-medium text-foreground">{t('calendar:form.scheduling')}</p>
                            <label className="flex cursor-pointer items-center gap-2 text-caption text-foreground">
                                <input
                                    type="checkbox"
                                    className="h-4 w-4 rounded border-input"
                                    checked={formData.is_all_day}
                                    onChange={(e) => setFormData({ ...formData, is_all_day: e.target.checked })}
                                />
                                {t('calendar:form.allDay')}
                            </label>
                        </div>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <DatePicker
                                label={t('calendar:form.startDate')}
                                value={selectedDate}
                                onChange={handleDateChange}
                            />
                            {/* An all-day appointment spans its whole day, so the times are
                                computed on submit and there is nothing to ask for here. */}
                            {!formData.is_all_day && (
                                <>
                                    <Input
                                        label={t('calendar:form.startTime')}
                                        type="time"
                                        value={selectedStartTime}
                                        onChange={(e) => handleStartTimeChange(e.target.value)}
                                        required
                                    />
                                    <DatePicker
                                        label={t('calendar:form.endDate')}
                                        value={selectedEndDate}
                                        onChange={handleEndDateChange}
                                    />
                                    <Input
                                        label={t('calendar:form.endTime')}
                                        type="time"
                                        value={selectedEndTime}
                                        onChange={(e) => handleEndTimeChange(e.target.value)}
                                    />
                                </>
                            )}
                        </div>
                        <div className={`mt-3 flex-wrap gap-2 ${formData.is_all_day ? 'hidden' : 'flex'}`}>
                            <Button type="button" variant="ghost" size="sm" onClick={() => applyDurationPreset(30)}>
                                +30 min
                            </Button>
                            <Button type="button" variant="ghost" size="sm" onClick={() => applyDurationPreset(60)}>
                                +1 h
                            </Button>
                            <Button type="button" variant="ghost" size="sm" onClick={() => applyDurationPreset(120)}>
                                +2 h
                            </Button>
                        </div>

                        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div>
                                <label className="block">
                                    <span className="mb-1.5 block text-label font-medium text-foreground">
                                        {t('calendar:form.repeat')}
                                    </span>
                                    <Select
                                        value={formData.recurrence_frequency}
                                        onValueChange={(value) =>
                                            setFormData((prev) => ({
                                                ...prev,
                                                recurrence_frequency: value as 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly',
                                                recurrence_interval: 1,
                                                recurrence_until: value === 'none' ? '' : prev.recurrence_until,
                                            }))
                                        }
                                        options={[
                                            { value: 'none', label: t('calendar:form.repeatNone') },
                                            { value: 'daily', label: t('calendar:form.repeatDaily') },
                                            { value: 'weekly', label: t('calendar:form.repeatWeekly') },
                                            { value: 'monthly', label: t('calendar:form.repeatMonthly') },
                                            { value: 'yearly', label: t('calendar:form.repeatYearly') },
                                        ]}
                                    />
                                </label>
                            </div>

                            {formData.recurrence_frequency !== 'none' && (
                                <>
                                    <div>
                                        <label htmlFor={repeatEveryId} className="mb-1.5 block text-label font-medium text-foreground">
                                            {t('calendar:form.repeatEvery')}
                                        </label>
                                        <div className="flex items-center gap-2">
                                            <Input
                                                id={repeatEveryId}
                                                type="number"
                                                min={1}
                                                max={365}
                                                value={String(formData.recurrence_interval)}
                                                onChange={(e) =>
                                                    setFormData((prev) => ({
                                                        ...prev,
                                                        recurrence_interval: Math.max(
                                                            1,
                                                            Math.min(365, Number(e.target.value) || 1)
                                                        ),
                                                    }))
                                                }
                                            />
                                            <span className="whitespace-nowrap text-body-sm text-muted-foreground">
                                                {formData.recurrence_frequency === 'daily'
                                                    ? t('calendar:form.repeatDays')
                                                    : formData.recurrence_frequency === 'weekly'
                                                    ? t('calendar:form.repeatWeeks')
                                                    : formData.recurrence_frequency === 'monthly'
                                                    ? t('calendar:form.repeatMonths')
                                                    : t('calendar:form.repeatYears')}
                                            </span>
                                        </div>
                                    </div>

                                    <DatePicker
                                        label={t('calendar:form.repeatUntil')}
                                        min={selectedDate}
                                        value={formData.recurrence_until}
                                        onChange={(value) =>
                                            setFormData((prev) => ({
                                                ...prev,
                                                recurrence_until: value,
                                            }))
                                        }
                                    />
                                </>
                            )}
                        </div>
                    </div>
                    {canBudgetEdit && !editingAppointment && (
                        <div className="rounded-input border border-border bg-surface-2/40 p-3">
                            <label className="flex cursor-pointer items-start gap-2">
                                <input
                                    type="checkbox"
                                    checked={addToBudget}
                                    onChange={(e) => setAddToBudget(e.target.checked)}
                                    className="mt-0.5 h-4 w-4 rounded border-border text-primary focus:ring-primary"
                                />
                                <span>
                                    <span className="block text-body-sm font-medium">
                                        {t('calendar:form.addToBudget')}
                                    </span>
                                    <span className="block text-micro text-muted-foreground">
                                        {t('calendar:form.addToBudgetHint')}
                                    </span>
                                </span>
                            </label>

                            {addToBudget && (
                                <div className="mt-3 space-y-3">
                                    <div className="flex rounded-input overflow-hidden border border-border">
                                        <button
                                            type="button"
                                            onClick={() => setBudgetIsExpense(true)}
                                            aria-pressed={budgetIsExpense}
                                            className={`flex-1 min-h-11 py-2.5 text-body-sm font-medium transition-colors ${
                                                budgetIsExpense ? 'bg-danger/100 text-white dark:text-[#18181a]' : 'bg-surface-1 text-muted-foreground'
                                            }`}
                                        >
                                            {t('budget:toggle.expense')}
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setBudgetIsExpense(false)}
                                            aria-pressed={!budgetIsExpense}
                                            className={`flex-1 min-h-11 py-2.5 text-body-sm font-medium transition-colors ${
                                                !budgetIsExpense ? 'bg-[#3d7049] text-white dark:bg-success dark:text-[#18181a]' : 'bg-surface-1 text-muted-foreground'
                                            }`}
                                        >
                                            {t('budget:toggle.income')}
                                        </button>
                                    </div>
                                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                        <Input
                                            label={t('calendar:form.budgetAmount', { currency })}
                                            type="number"
                                            min={0.01}
                                            step={0.01}
                                            value={budgetAmount}
                                            onChange={(e) => setBudgetAmount(e.target.value)}
                                            required
                                        />
                                        <div>
                                            <label htmlFor={budgetCategoryId} className="mb-1.5 block text-label font-medium text-foreground">
                                                {t('calendar:form.budgetCategory')}
                                            </label>
                                            <select
                                                id={budgetCategoryId}
                                                value={budgetCategory}
                                                onChange={(e) => setBudgetCategory(e.target.value)}
                                                className="input-nexus w-full"
                                            >
                                                {categories.budget.map((category) => (
                                                    <option key={category} value={category}>
                                                        {t(`budget:categories.${category}`, { defaultValue: category })}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {editingAppointment && isLinkedToBudget(editingAppointment) && (
                        <div className="rounded-input border border-success/30 bg-success/10 px-3 py-2 text-body-sm text-success-ink">
                            {t('calendar:form.budgetLinked')}
                        </div>
                    )}

                    <Input
                        label={t('calendar:form.location')}
                        value={formData.location}
                        onChange={(e) => setFormData({ ...formData, location: e.target.value })}
                        placeholder={t('calendar:form.locationPlaceholder')}
                    />
                    </fieldset>
                    <div role="group" aria-labelledby={membersLabelId}>
                        <span id={membersLabelId} className="block text-label font-medium text-foreground mb-1.5 break-normal">
                            {t('calendar:form.members')}
                        </span>
                        {familyMembers.length === 0 ? (
                            <div className="mt-2 flex items-center justify-between rounded-input border border-border bg-surface-2 px-3 py-2">
                                <span className="text-micro text-muted-foreground">
                                    {t('calendar:form.noMembersHint')}
                                </span>
                                <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => {
                                        setDialogOpen(false);
                                        navigate('/family');
                                    }}
                                >
                                    {t('calendar:form.goToFamily')}
                                </Button>
                            </div>
                        ) : (
                            <div className="space-y-2 rounded-input border border-border bg-surface-2/40 p-3">
                                {familyMembers.map((member) => (
                                    <label key={member.id} className="flex min-h-11 items-center gap-2 cursor-pointer hover:bg-nexus-background rounded px-1 py-0.5">
                                        <input
                                            type="checkbox"
                                            checked={formData.family_member_ids.includes(member.id)}
                                            onChange={() => {
                                                // B2 (arbitrage Axel): tout changement d'assignation
                                                // (cocher OU décocher) annule un choix manuel de couleur
                                                // et la couleur suit le nouvel état.
                                                setFormData((prev) => {
                                                    const ids = prev.family_member_ids.includes(member.id)
                                                        ? prev.family_member_ids.filter((id) => id !== member.id)
                                                        : [...prev.family_member_ids, member.id];
                                                    return {
                                                        ...prev,
                                                        family_member_ids: ids,
                                                        color: memberColor(ids, familyMembers),
                                                    };
                                                });
                                                setColorTouched(false);
                                            }}
                                            className="h-4 w-4 rounded border-border text-primary focus:ring-primary"
                                        />
                                        <div
                                            className="w-3 h-3 rounded-full flex-shrink-0"
                                            style={{ backgroundColor: member.color }}
                                        />
                                        <span className="text-body-sm">{member.name}</span>
                                    </label>
                                ))}
                            </div>
                        )}
                    </div>
                    {/* B2: color picker at the very bottom, right after the assignee —
                        the effective color follows the assignee until a manual pick.
                        Comparison is case-insensitive, and if the followed color is
                        outside the palette an extra swatch shows it as active. */}
                    <div>
                        <span id={colorLabelId} className="mb-1.5 block text-label font-medium text-foreground break-normal">
                            {t('calendar:form.color')}
                        </span>
                        <div className="flex flex-wrap gap-2" role="group" aria-labelledby={colorLabelId}>
                            {(() => {
                                const effectiveNorm = effectiveColor.trim().toLowerCase();
                                const swatches: Array<{ name: string; color: string }> = [...APPOINTMENT_COLORS];
                                if (!swatches.some((s) => s.color.trim().toLowerCase() === effectiveNorm)) {
                                    // Couleur suivie hors palette (couleur de l'assigné) :
                                    // pastille dynamique pour rendre l'état actif visible.
                                    swatches.push({ name: effectiveColor, color: effectiveColor });
                                }
                                return swatches.map(({ name, color }) => {
                                    const active = effectiveNorm === color.trim().toLowerCase();
                                    return (
                                        <button
                                            key={color}
                                            type="button"
                                            title={name}
                                            aria-label={name}
                                            aria-pressed={active}
                                            onClick={() => { setFormData({ ...formData, color }); setColorTouched(true); }}
                                            className={`min-h-11 min-w-11 rounded-full border-2 transition-transform hover:scale-110 ${
                                                active
                                                    ? 'border-foreground ring-2 ring-offset-2 ring-foreground/30'
                                                    : 'border-border'
                                            }`}
                                            style={{ backgroundColor: color }}
                                        />
                                    );
                                });
                            })()}
                        </div>
                    </div>
                    <ReminderPicker
                        value={formData.reminder_minutes}
                        onChange={(reminder_minutes) => setFormData((prev) => ({ ...prev, reminder_minutes }))}
                        allDay={formData.is_all_day}
                    />
                    <Textarea
                        label={t('calendar:form.notes')}
                        value={formData.notes}
                        onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                        placeholder={t('calendar:form.notesPlaceholder')}
                        rows={2}
                    />
                    <div className="flex items-center justify-between gap-3 pt-4">
                        <div>
                            {editingAppointment && !isSubscribedEvent && (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="text-destructive-ink hover:bg-destructive/10 hover:text-destructive-ink"
                                    onClick={() => {
                                        void handleDelete(editingAppointment, true);
                                    }}
                                >
                                    <Trash2 className="mr-2 h-4 w-4" />
                                    {t('common:actions.delete')}
                                </Button>
                            )}
                        </div>
                        <div className="flex gap-3">
                            <Button type="button" variant="secondary" onClick={() => { setDialogOpen(false); resetForm(); }}>
                                {t('common:actions.cancel')}
                            </Button>
                            <Button type="submit">{editingAppointment ? t('common:actions.save') : t('common:actions.create')}</Button>
                        </div>
                    </div>
                </form>
            </Dialog>

            {/* Calendar day detail (feature 7: direct click, no intermediate choice) */}
            <Dialog
                open={Boolean(dayAction)}
                onOpenChange={(open) => {
                    if (!open) setDayAction(null);
                }}
                title={
                    dayAction
                        ? format(dayAction.date, 'EEEE, MMMM d, yyyy', { locale: dateLocale() })
                        : ''
                }
                description={t('calendar:dayAction.displayDescription')}
            >
                {dayAction ? (
                    <div className="space-y-3">
                        <HolidayBanner
                            date={format(dayAction.date, 'yyyy-MM-dd')}
                            publicHolidays={publicHolidays}
                            schoolHolidays={schoolHolidays}
                        />
                        {dayAction.appointments
                            .slice()
                            .sort(
                                (a, b) =>
                                    new Date(a.start_time).getTime() -
                                    new Date(b.start_time).getTime()
                            )
                            .map((apt) => (
                                // div role="button" (not a <button>): the H3 location
                                // link inside holds its own buttons — nested <button>
                                // would be invalid HTML.
                                <div
                                    key={apt.occurrence_id || apt.id}
                                    role="button"
                                    tabIndex={0}
                                    onClick={() => {
                                        setDayAction(null);
                                        handleEdit(apt);
                                    }}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter' || e.key === ' ') {
                                            e.preventDefault();
                                            setDayAction(null);
                                            handleEdit(apt);
                                        }
                                    }}
                                    className="flex w-full cursor-pointer items-start gap-3 rounded-lg border border-border bg-card p-3 text-left transition-colors hover:bg-nexus-background"
                                >
                                    <span
                                        className="mt-1 h-4 w-4 flex-shrink-0 rounded-full border border-border"
                                        style={{ backgroundColor: apt.color || DEFAULT_EVENT_COLOR }}
                                    />
                                    <div className="min-w-0 flex-1">
                                        <div className="font-semibold text-body">
                                            {apt.title}
                                        </div>
                                        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-body-sm text-muted-foreground">
                                            <span>
                                                {formatTime(apt.start_time)}
                                                {apt.end_time &&
                                                    ` - ${formatTime(apt.end_time)}`}
                                            </span>
                                            {/* H3: adresse cliquable aussi dans le panneau du jour */}
                                            {apt.location && <LocationLink address={apt.location} />}
                                        </div>
                                        {apt.description && (
                                            <p className="mt-1 line-clamp-2 text-body-sm text-muted-foreground">
                                                {apt.description}
                                            </p>
                                        )}
                                    </div>
                                </div>
                            ))}

                        <div className="flex flex-col gap-2 pt-2 sm:flex-row">
                            <Button
                                type="button"
                                className="flex-1"
                                onClick={() => {
                                    const date = dayAction.date;
                                    setDayAction(null);
                                    openNewEventForDate(date);
                                }}
                            >
                                {t('calendar:dayAction.add')}
                            </Button>
                        </div>
                    </div>
                ) : null}
            </Dialog>

            {/* Recurring appointment scope choice */}
            <Dialog
                open={Boolean(recurrenceScopeAction)}
                onOpenChange={(open) => {
                    if (!open && recurrenceScopeAction) {
                        const returnToEditor = recurrenceScopeAction.returnToEditor;
                        setRecurrenceScopeAction(null);

                        if (returnToEditor) {
                            setDialogOpen(true);
                        }
                    }
                }}
                title={
                    recurrenceScopeAction?.mode === 'delete'
                        ? t('calendar:recurrenceScope.deleteTitle')
                        : t('calendar:recurrenceScope.editTitle')
                }
                description={
                    recurrenceScopeAction?.mode === 'delete'
                        ? t('calendar:recurrenceScope.deleteDescription')
                        : t('calendar:recurrenceScope.editDescription')
                }
            >
                <div className="space-y-3">
                    <Button
                        type="button"
                        className="w-full"
                        onClick={() => { void applyRecurringScope('this'); }}
                    >
                        {t('calendar:recurrenceScope.thisOccurrence')}
                    </Button>

                    <Button
                        type="button"
                        variant="secondary"
                        className="w-full"
                        onClick={() => { void applyRecurringScope('all'); }}
                    >
                        {t('calendar:recurrenceScope.allOccurrences')}
                    </Button>

                    <Button
                        type="button"
                        variant="ghost"
                        className="w-full"
                        onClick={() => {
                            const returnToEditor =
                                recurrenceScopeAction?.returnToEditor || false;

                            setRecurrenceScopeAction(null);

                            if (returnToEditor) {
                                setDialogOpen(true);
                            }
                        }}
                    >
                        {t('common:actions.cancel')}
                    </Button>
                </div>
            </Dialog>

            {/* Dialog export iCal */}
            <Dialog
                open={feedDialogOpen}
                onOpenChange={setFeedDialogOpen}
                title={t('calendar:external.title')}
                description={t('calendar:external.description')}
            >
                <div className="space-y-4">
                    <ExternalCalendars
                        members={familyMembers}
                        canManage={canBudgetEdit}
                        onEventsChanged={() => loadAppointments()}
                    />
                    <div className="border-t border-border pt-4">
                        <h3 className="text-body font-semibold text-foreground">{t('calendar:feed.title')}</h3>
                        <p className="text-caption text-muted-foreground">{t('calendar:feed.description')}</p>
                    </div>
                    {!feedToken ? (
                        <p className="text-body-sm text-muted-foreground py-4 text-center">{t('calendar:feed.generating')}</p>
                    ) : (
                        <>
                            <div>
                                <label htmlFor={feedUrlId} className="block text-label font-medium text-foreground mb-1">{t('calendar:feed.subscribeLink')}</label>
                                <div className="flex items-center gap-2">
                                    <input
                                        id={feedUrlId}
                                        readOnly
                                        value={feedUrl}
                                        onFocus={(e) => e.target.select()}
                                        className="flex-1 min-w-0 px-3 py-2 rounded-input border border-border bg-surface-1 text-caption text-foreground"
                                    />
                                    <Button variant="secondary" size="sm" onClick={copyFeedUrl}>
                                        {feedCopied ? <Check className="h-4 w-4 text-emerald-500" /> : <Copy className="h-4 w-4" />}
                                    </Button>
                                </div>
                            </div>

                            <div className="flex flex-wrap gap-2">
                                <a href={feedWebcalUrl}>
                                    <Button variant="secondary" size="sm">
                                        <CalendarPlus className="h-4 w-4 mr-2" />
                                        {t('calendar:feed.subscribeApple')}
                                    </Button>
                                </a>
                                <a href={feedUrl} download="openfamily.ics">
                                    <Button variant="secondary" size="sm">
                                        {t('calendar:feed.downloadIcs')}
                                    </Button>
                                </a>
                            </div>

                            <p className="text-caption text-muted-foreground">
                                {t('calendar:feed.privateNote')}
                            </p>

                            <div className="flex justify-end pt-2 border-t border-border">
                                <Button variant="ghost" size="sm" className="text-destructive-ink hover:bg-destructive/10" onClick={resetFeedToken}>
                                    <RefreshCw className="h-4 w-4 mr-2" />
                                    {t('calendar:feed.regenerate')}
                                </Button>
                            </div>
                        </>
                    )}
                </div>
            </Dialog>
        </div>
    );
};

export default Calendar;
