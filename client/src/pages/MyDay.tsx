import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { format } from 'date-fns';
import {
    Sunrise,
    Clock,
    Check,
    CheckSquare,
    Undo2,
    Calendar as CalendarIcon,
    Wallet,
    AlertCircle,
    Users,
    ChevronRight,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { cn } from '../lib/utils';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { useWebSocketUpdates } from '../hooks/useWebSocketUpdates';
import { dateLocale, formatTime } from '../i18n/format';
import { scopeApiRange } from '../lib/kioskScope';
import { DEFAULT_EVENT_COLOR, memberLabelColor, resolveEventColor, softLabelStyle } from '../lib/eventColor';
import {
    appointmentKey,
    appointmentMemberIds,
    buildMyDay,
    firstName,
    readMyDayCache,
    writeMyDayCache,
    type MyDayAppointment,
    type MyDayMember,
    type MyDayTask,
    type MyDayTimelineItem,
} from '../lib/myDay';
import { Badge, Button, Card, CardContent, useToast } from '../components/ui';
import LocationLink from '../components/app/LocationLink';
import RelativeEventTimeBadge from '../components/app/RelativeEventTimeBadge';
import { useHolidays } from '../hooks/useHolidays';
import { HolidayBanner } from '../components/app/HolidayDayBadges';

/**
 * Lot T1 — « Mon jour » (My day), personal v1.
 *
 * One deterministic view of the signed-in account's day, built by
 * lib/myDay.ts from the EXISTING endpoints only (GET /api/family, GET
 * /api/appointments?start_date&end_date bounded to today via scopeApiRange,
 * GET /api/tasks) — zero migration, zero new endpoint, no family filter UI:
 * the profile linked to the account (linked_user_id) decides what is mine.
 *
 * Tap targets reuse EXISTING detail surfaces, no new modal:
 *  - a task block → /tasks?edit=<id>, the existing deep link that opens the
 *    task editor (Tasks.tsx purges the param after opening);
 *  - an appointment block → /calendar?edit=<occurrenceId||id>, which opens
 *    the existing Calendar editor (no new modal and no new endpoint).
 *
 * Loading is cached-first: the last good view (per account, localStorage)
 * renders instantly, then the API refreshes it; a static skeleton (no unrequested
 * animation) only shows when there is no cache yet. Updates arrive through the existing WebSocket entity
 * subscriptions (appointments, tasks, family); the only timer is a 60 s local
 * clock tick for « dans X min » — no network polling.
 */

interface MyDayUndoSnapshot {
    /** Pending task exactly as shown before the completion tap. */
    original: MyDayTask;
    /** Authoritative task returned by the completion PUT. */
    completed: MyDayTask;
}

const MyDay: React.FC = () => {
    const { t } = useTranslation(['myDay', 'common', 'calendar', 'holidays', 'tasks', 'kiosk']);
    const { user, isModuleEnabled } = useAuth();
    const { actualTheme } = useTheme();
    const isDark = actualTheme === 'dark';
    const navigate = useNavigate();
    const { showToast } = useToast();

    const [members, setMembers] = React.useState<MyDayMember[]>([]);
    const [appointments, setAppointments] = React.useState<MyDayAppointment[]>([]);
    const [tasks, setTasks] = React.useState<MyDayTask[]>([]);
    const [doneTasks, setDoneTasks] = React.useState<MyDayTask[]>([]);
    const [pendingTaskIds, setPendingTaskIds] = React.useState<Set<string>>(new Set());
    const doneTaskTimers = React.useRef<Map<string, number>>(new Map());
    const doneTaskSnapshots = React.useRef<Map<string, MyDayUndoSnapshot>>(new Map());
    const taskOperationCounter = React.useRef(0);
    const taskOperations = React.useRef<Map<string, number>>(new Map());
    const taskOverlays = React.useRef<Map<string, { isCompleted: boolean; dueDate?: string | null }>>(new Map());
    const taskRevision = React.useRef(0);
    const loadCounter = React.useRef(0);
    const [loading, setLoading] = React.useState(true);
    const [error, setError] = React.useState('');
    const [now, setNow] = React.useState(() => new Date());
    const holidayState = useHolidays([now.getFullYear()]);
    const { publicHolidays, schoolHolidays } = holidayState;

    const userId = user?.id;
    // The existing ?new=1 deep links are parent-only. Never show a child a
    // quick action that would open then immediately dismiss itself.
    const canCreate = Boolean(user?.is_owner) || (user?.role ?? '').toLowerCase() !== 'enfant';

    React.useEffect(() => {
        const timers = doneTaskTimers.current;
        const snapshots = doneTaskSnapshots.current;
        const operations = taskOperations.current;
        const overlays = taskOverlays.current;
        return () => {
            timers.forEach((timer) => window.clearTimeout(timer));
            timers.clear();
            snapshots.clear();
            operations.clear();
            overlays.clear();
            taskRevision.current += 1;
            loadCounter.current += 1;
        };
    }, []);

    const load = async () => {
        if (!userId) return;
        const loadId = ++loadCounter.current;
        const revision = taskRevision.current;
        const isCurrent = () => loadId === loadCounter.current && revision === taskRevision.current;
        // Naive local bounds — appointment times are stored as local
        // "YYYY-MM-DDTHH:mm:ss" strings, so the window must not be UTC.
        const { start, end } = scopeApiRange('today', new Date());
        try {
            const [famRes, aptRes, taskRes] = await Promise.all([
                api.get<{ success: boolean; data: MyDayMember[] }>('/api/family'),
                api.get<{ success: boolean; data: MyDayAppointment[] }>(
                    `/api/appointments?start_date=${start}&end_date=${end}`
                ),
                api.get<{ success: boolean; data: MyDayTask[] }>('/api/tasks'),
            ]);
            // A WS load may have started before a tap or before a newer load.
            // Its older snapshot must never overwrite the optimistic state or
            // the newer server truth. Pending taps are reapplied when the load
            // itself is current; settled taps accept the server recurrence state.
            if (!isCurrent()) return;
            const nextMembers = famRes.success ? famRes.data : [];
            const nextAppointments = aptRes.success ? aptRes.data : [];
            const nextTasks = (taskRes.success ? taskRes.data : []).map((task) => {
                const optimistic = taskOverlays.current.get(task.id);
                if (!optimistic) return task;
                return {
                    ...task,
                    is_completed: optimistic.isCompleted,
                    ...(optimistic.dueDate !== undefined ? { due_date: optimistic.dueDate } : {}),
                };
            });
            setMembers(nextMembers);
            setAppointments(nextAppointments);
            setTasks(nextTasks);
            writeMyDayCache(localStorage, userId, {
                members: nextMembers,
                appointments: nextAppointments,
                tasks: nextTasks,
                savedAt: Date.now(),
            });
            setError('');
        } catch (e) {
            console.error('MyDay load error:', e);
            // A cached view may still be on screen: the error must not blank it.
            if (isCurrent()) setError(t('myDay:errors.load'));
        } finally {
            if (loadId === loadCounter.current) setLoading(false);
        }
    };

    // Cached-first: render the last good view immediately, then refresh.
    React.useEffect(() => {
        if (!userId) return;
        const cached = readMyDayCache(localStorage, userId);
        if (cached) {
            setMembers(cached.members);
            setAppointments(cached.appointments);
            setTasks(cached.tasks);
            setLoading(false);
        }
        void load();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [userId]);

    useWebSocketUpdates('appointments', () => void load());
    useWebSocketUpdates('tasks', () => void load());
    useWebSocketUpdates('family', () => void load());

    // Local clock tick only (hero rollover, « dans X min ») — never a network poll.
    React.useEffect(() => {
        const id = window.setInterval(() => setNow(new Date()), 60_000);
        return () => window.clearInterval(id);
    }, []);

    // Same immediate completion + five-second undo as the Dashboard widget.
    // Recurrence calculation stays entirely server-side and is not changed here.
    const clearDoneTaskTimer = (id: string) => {
        const timer = doneTaskTimers.current.get(id);
        if (timer !== undefined) window.clearTimeout(timer);
        doneTaskTimers.current.delete(id);
    };

    const scheduleDoneTaskExpiry = (id: string) => {
        clearDoneTaskTimer(id);
        const timer = window.setTimeout(() => {
            setDoneTasks((current) => current.filter((item) => item.id !== id));
            doneTaskSnapshots.current.delete(id);
            doneTaskTimers.current.delete(id);
        }, 5_000);
        doneTaskTimers.current.set(id, timer);
    };

    const nextTaskOperation = (id: string, isCompleted: boolean, dueDate?: string | null): number | null => {
        // One in-flight PUT per task. The controls are disabled as well, and
        // this ref guard closes the gap before React renders that disabled state.
        if (taskOperations.current.has(id)) return null;
        const operation = ++taskOperationCounter.current;
        taskOperations.current.set(id, operation);
        taskOverlays.current.set(id, { isCompleted, dueDate });
        setPendingTaskIds((current) => new Set(current).add(id));
        taskRevision.current += 1;
        return operation;
    };

    const settleTaskOperation = (id: string, operation: number): boolean => {
        if (taskOperations.current.get(id) !== operation) return false;
        taskOperations.current.delete(id);
        taskOverlays.current.delete(id);
        setPendingTaskIds((current) => {
            const next = new Set(current);
            next.delete(id);
            return next;
        });
        // Loads that began before the PUT settled are now obsolete, including
        // the WS load triggered by the PUT itself. The explicit load below is
        // the one allowed to accept the server's recurring-task reset.
        taskRevision.current += 1;
        return true;
    };

    const completeMyDayTask = (task: MyDayTask) => {
        const operation = nextTaskOperation(task.id, true);
        if (operation === null) return;
        doneTaskSnapshots.current.delete(task.id);
        setTasks((current) => current.map((item) => item.id === task.id ? { ...item, is_completed: true } : item));
        setDoneTasks((current) => [...current.filter((item) => item.id !== task.id), { ...task, is_completed: true }]);
        clearDoneTaskTimer(task.id);
        void api.put<{ success: boolean; data: MyDayTask }>(`/api/tasks/${task.id}`, { is_completed: true })
            .then((response) => {
                if (!settleTaskOperation(task.id, operation)) return;
                if (response.data?.pending_approval) {
                    clearDoneTaskTimer(task.id);
                    doneTaskSnapshots.current.delete(task.id);
                    setDoneTasks((current) => current.filter((item) => item.id !== task.id));
                    showToast({
                        title: t('tasks:approval.toastTitle'),
                        description: t('tasks:approval.toastDescription'),
                    });
                } else {
                    doneTaskSnapshots.current.set(task.id, {
                        original: task,
                        completed: response.data ?? { ...task, is_completed: true },
                    });
                    // The five seconds of usable undo start when the PUT is
                    // confirmed, never while a slow request disables the button.
                    scheduleDoneTaskExpiry(task.id);
                }
                void load();
            })
            .catch((error) => {
                if (!settleTaskOperation(task.id, operation)) return;
                clearDoneTaskTimer(task.id);
                doneTaskSnapshots.current.delete(task.id);
                setDoneTasks((current) => current.filter((item) => item.id !== task.id));
                if (error instanceof ApiError && error.status === 409) {
                    // Another device won the transition: hide our optimistic row
                    // until the authoritative GET, never render a guessed state.
                    setTasks((current) => current.filter((item) => item.id !== task.id));
                } else {
                    setTasks((current) => current.map((item) => item.id === task.id ? { ...item, is_completed: false } : item));
                }
                showToast({ title: t('tasks:errors.toggleTask') });
                void load();
            });
    };

    const undoMyDayTask = (task: MyDayTask) => {
        const snapshot = doneTaskSnapshots.current.get(task.id);
        if (!snapshot) {
            clearDoneTaskTimer(task.id);
            setDoneTasks((current) => current.filter((item) => item.id !== task.id));
            showToast({ title: t('tasks:errors.toggleTask') });
            void load();
            return;
        }
        const originalDueDate = snapshot.original.due_date?.slice(0, 10) ?? null;
        const expectedDueDate = snapshot.completed.due_date?.slice(0, 10) ?? null;
        const operation = nextTaskOperation(task.id, false, originalDueDate);
        if (operation === null) return;
        clearDoneTaskTimer(task.id);
        setDoneTasks((current) => current.filter((item) => item.id !== task.id));
        // Restore the original occurrence optimistically: a recurring task must
        // reappear in today/overdue immediately, not only after the next GET.
        setTasks((current) => current.map((item) => item.id === task.id
            ? { ...item, ...snapshot.original, is_completed: false }
            : item));
        void api.put(`/api/tasks/${task.id}`, {
            is_completed: false,
            due_date: originalDueDate,
            expected_due_date: expectedDueDate,
            expected_completed_guard: snapshot.completed.completed_at_guard ?? null,
        })
            .then(() => {
                if (!settleTaskOperation(task.id, operation)) return;
                doneTaskSnapshots.current.delete(task.id);
                void load();
            })
            .catch((error) => {
                if (!settleTaskOperation(task.id, operation)) return;
                const staleGuard = error instanceof ApiError && error.status === 409;
                // Never overwrite a concurrent edit with our optimistic snapshot.
                // A 409 invalidates this undo snapshot and hides the optimistic row
                // until authoritative reload; other errors restore the snapshot for retry.
                if (staleGuard) {
                    doneTaskSnapshots.current.delete(task.id);
                    setDoneTasks((current) => current.filter((item) => item.id !== task.id));
                    setTasks((current) => current.filter((item) => item.id !== task.id));
                } else {
                    setTasks((current) => current.map((item) => item.id === task.id
                        ? { ...item, ...snapshot.completed, is_completed: true }
                        : item));
                    setDoneTasks((current) => [...current.filter((item) => item.id !== task.id), snapshot.completed]);
                    scheduleDoneTaskExpiry(task.id);
                }
                showToast({ title: t('tasks:errors.toggleTask') });
                void load();
            });
    };

    const view = buildMyDay({ members, appointments, tasks, userId, now });
    const displayName = firstName(view.profile?.name ?? user?.name);

    // ── Shared bits ──────────────────────────────────────────────────────────

    /** Member chips, the existing H2 soft labels (member color, theme-aware). */
    const memberChips = (people: Array<{ id: string; name: string; color: string }>, eventColor: string) =>
        people.length > 0 ? (
            <span className="mt-1.5 flex flex-wrap gap-1">
                {people.map((m) => (
                    <Badge
                        key={m.id}
                        variant="secondary"
                        style={softLabelStyle(memberLabelColor(m.color, eventColor), isDark)}
                        className="!min-h-[20px] !px-2 !py-0"
                    >
                        {m.name}
                    </Badge>
                ))}
            </span>
        ) : null;

    const appointmentColor = (apt: MyDayAppointment): string =>
        resolveEventColor({
            color: apt.color || DEFAULT_EVENT_COLOR,
            colorTouched: Boolean(apt.color),
            memberIds: appointmentMemberIds(apt),
            members,
        });

    const appointmentPeople = (apt: MyDayAppointment) =>
        apt.family_members_data && apt.family_members_data.length > 0
            ? apt.family_members_data
            : view.profile
              ? [{ id: view.profile.id, name: view.profile.name, color: view.profile.color }]
              : [];

    const taskPeople = (task: MyDayTask) =>
        task.assigned_to_members && task.assigned_to_members.length > 0
            ? task.assigned_to_members
            : view.profile
              ? [{ id: view.profile.id, name: view.profile.name, color: view.profile.color }]
              : [];

    /** Where a block tap goes: existing detail surfaces only (see header). */
    const appointmentHref = (apt: MyDayAppointment) =>
        `/calendar?edit=${encodeURIComponent(appointmentKey(apt))}`;
    const taskHref = (task: MyDayTask) => `/tasks?edit=${encodeURIComponent(task.id)}`;

    const cardClass = 'rounded-card border border-border bg-card transition-colors hover:bg-surface-2';
    const linkClass =
        'flex min-h-11 items-start gap-3 rounded-card p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

    const timeLabel = (apt: MyDayAppointment) =>
        apt.is_all_day
            ? t('calendar:form.allDay')
            : `${formatTime(apt.start_time)}${apt.end_time ? ` – ${formatTime(apt.end_time)}` : ''}`;

    // ── Quick actions (existing ?new=1 deep links; secondary, never primary) ──

    const quickActions = (
        <section aria-label={t('myDay:quickActions.title')}>
            <h2 className="mb-2 text-caption font-semibold text-foreground">
                {t('myDay:quickActions.title')}
            </h2>
            <div className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={() => navigate('/tasks?new=1')} className="min-h-11">
                    <CheckSquare className="mr-2 h-4 w-4" />
                    {t('myDay:quickActions.task')}
                </Button>
                {isModuleEnabled('budget') && (
                    <Button variant="secondary" onClick={() => navigate('/budget?new=1')} className="min-h-11">
                        <Wallet className="mr-2 h-4 w-4" />
                        {t('myDay:quickActions.expense')}
                    </Button>
                )}
                <Button variant="secondary" onClick={() => navigate('/calendar?new=1')} className="min-h-11">
                    <CalendarIcon className="mr-2 h-4 w-4" />
                    {t('myDay:quickActions.appointment')}
                </Button>
            </div>
        </section>
    );

    // ── Loading skeleton (only when no cached view exists yet) ───────────────

    if (loading) {
        return (
            <div
                className="mx-auto max-w-3xl space-y-6"
                role="status"
                aria-live="polite"
                aria-busy="true"
                aria-label={t('common:states.loading')}
            >
                <div className="space-y-2">
                    <div className="h-4 w-40 rounded bg-surface-2" />
                    <div className="h-8 w-56 rounded bg-surface-2" />
                </div>
                <div className="h-36 rounded-card border border-border bg-card" />
                <div className="space-y-2">
                    <div className="h-20 rounded-card border border-border bg-card" />
                    <div className="h-20 rounded-card border border-border bg-card" />
                </div>
            </div>
        );
    }

    // ── Item renderers ───────────────────────────────────────────────────────
    // The location keeps its own row UNDER the link: LocationLink is
    // interactive (menu + copy buttons) and must never sit inside the anchor.

    const renderAppointmentRow = (apt: MyDayAppointment, key: string) => (
        <div key={key} className={cardClass}>
            <Link to={appointmentHref(apt)} className={linkClass}>
                <span
                    className="mt-1 w-1 shrink-0 self-stretch rounded-full"
                    style={{ backgroundColor: appointmentColor(apt) }}
                    aria-hidden="true"
                />
                <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium text-foreground">{apt.title}</span>
                    <span className="mt-0.5 flex items-center gap-1 text-caption text-muted-foreground tabular-nums">
                        <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        {timeLabel(apt)}
                    </span>
                    <span className="mt-1 block empty:hidden">
                        <RelativeEventTimeBadge startTime={apt.start_time} allDay={apt.is_all_day} now={now} />
                    </span>
                    {memberChips(appointmentPeople(apt), appointmentColor(apt))}
                </span>
                <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            </Link>
            {apt.location && (
                <div className="px-4 pb-3">
                    <LocationLink address={apt.location} />
                </div>
            )}
        </div>
    );

    const renderTaskRow = (task: MyDayTask, opts?: { overdue?: boolean; hero?: boolean }) => (
        <div
            key={task.id}
            className={cn(
                cardClass,
                'flex items-start gap-1 p-1',
                opts?.hero && 'border-primary/30 bg-primary-soft/40 hover:bg-primary-soft/60',
            )}
        >
            <Link
                to={taskHref(task)}
                className="flex min-h-11 min-w-0 flex-1 items-start gap-3 rounded-card p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
                <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium text-foreground">{task.title}</span>
                    {opts?.hero && (
                        <span className="mt-1 block text-[28px] font-bold leading-tight text-foreground tabular-nums">
                            {t('common:actions.today')}
                        </span>
                    )}
                    {opts?.overdue && task.due_date && (
                        <span className="mt-0.5 block text-caption text-destructive-ink tabular-nums">
                            {format(new Date(`${task.due_date.slice(0, 10)}T12:00:00`), 'd MMM', { locale: dateLocale() })}
                        </span>
                    )}
                    {memberChips(taskPeople(task), DEFAULT_EVENT_COLOR)}
                </span>
                <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            </Link>
            <button
                type="button"
                onClick={() => completeMyDayTask(task)}
                aria-label={t('tasks:toggleTask')}
                disabled={pendingTaskIds.has(task.id)}
                className="m-1 flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-input disabled:cursor-not-allowed disabled:opacity-50"
            >
                <span
                    className={cn(
                        'h-5 w-5 rounded-full border-2',
                        opts?.overdue ? 'border-destructive/60' : 'border-muted-foreground/50',
                    )}
                    aria-hidden="true"
                />
            </button>
        </div>
    );

    const renderTimelineItem = (item: MyDayTimelineItem) =>
        item.kind === 'appointment'
            ? renderAppointmentRow(item.appointment, item.key)
            : renderTaskRow(item.task);

    // ── Hero « Maintenant » ──────────────────────────────────────────────────

    const renderHero = () => {
        const hero = view.hero;
        if (!hero) return null;
        const heading = (
            <h2 className="mb-2 flex items-center gap-2 text-caption font-semibold text-foreground">
                <Sunrise className="h-4 w-4 text-primary" aria-hidden="true" />
                {t('myDay:now')}
            </h2>
        );
        if (hero.kind === 'task') {
            return (
                <section aria-label={t('myDay:now')}>
                    {heading}
                    {renderTaskRow(hero.task, { hero: true })}
                </section>
            );
        }
        const apt = hero.appointment;
        return (
            <section aria-label={t('myDay:now')}>
                {heading}
                <div className={cn(cardClass, 'border-primary/30 bg-primary-soft/40 hover:bg-primary-soft/60')}>
                    <Link to={appointmentHref(apt)} className={linkClass}>
                        <span
                            className="mt-1 w-1 shrink-0 self-stretch rounded-full"
                            style={{ backgroundColor: appointmentColor(apt) }}
                            aria-hidden="true"
                        />
                        <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-center gap-2">
                                <span className="truncate text-body font-semibold text-foreground">{apt.title}</span>
                                <RelativeEventTimeBadge startTime={apt.start_time} allDay={apt.is_all_day} now={now} />
                            </span>
                            <span className="mt-1 flex items-center gap-2 text-[28px] font-bold leading-tight text-foreground tabular-nums">
                                <Clock className="h-6 w-6 shrink-0" aria-hidden="true" />
                                {timeLabel(apt)}
                            </span>
                            {memberChips(appointmentPeople(apt), appointmentColor(apt))}
                        </span>
                        <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    </Link>
                    {apt.location && (
                        <div className="px-4 pb-3">
                            <LocationLink address={apt.location} />
                        </div>
                    )}
                </div>
            </section>
        );
    };

    // ── Page ─────────────────────────────────────────────────────────────────

    return (
        <div className="mx-auto max-w-3xl space-y-6">
            <header>
                <p className="text-caption text-muted-foreground first-letter:uppercase">
                    {format(now, 'EEEE d MMMM', { locale: dateLocale() })}
                </p>
                <p className="mt-1 font-serif text-h1 text-foreground">
                    {t('myDay:greeting', { name: displayName })}
                </p>
            </header>

            {holidayState.error && (
                <p role="alert" className="rounded-card border border-destructive/30 bg-destructive/10 px-4 py-3 text-caption text-destructive-ink">
                    {t('holidays:error')}
                </p>
            )}

            <HolidayBanner
                date={format(now, 'yyyy-MM-dd')}
                publicHolidays={publicHolidays}
                schoolHolidays={schoolHolidays}
            />

            {error && (
                <p
                    role="alert"
                    className="rounded-card border border-destructive/30 bg-destructive/10 px-4 py-3 text-caption text-destructive-ink"
                >
                    {error}
                </p>
            )}

            {doneTasks.length > 0 && (
                <ul className="divide-y divide-border rounded-card border border-border bg-card" aria-live="polite">
                    {doneTasks.map((task) => (
                        <li key={`done-${task.id}`} className="flex items-center gap-2 rounded-input bg-success/10 px-2 py-1.5 text-success-ink">
                            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 border-success bg-success text-white" aria-hidden="true">
                                <Check className="h-3.5 w-3.5" />
                            </span>
                            <span className="min-w-0 flex-1 truncate text-caption line-through">{task.title}</span>
                            <button
                                type="button"
                                onClick={() => undoMyDayTask(task)}
                                disabled={pendingTaskIds.has(task.id)}
                                className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-input px-2 text-caption font-medium underline-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                                <Undo2 className="h-4 w-4" aria-hidden="true" />
                                {t('kiosk:undo')}
                            </button>
                        </li>
                    ))}
                </ul>
            )}

            {view.profile === null ? (
                <Card>
                    <CardContent className="p-8 text-center">
                        <Users className="mx-auto mb-3 h-12 w-12 text-muted-foreground opacity-50" aria-hidden="true" />
                        <p className="font-serif text-h2 text-foreground">{t('myDay:empty.noProfileTitle')}</p>
                        <p className="mx-auto mt-2 max-w-md text-caption text-muted-foreground">
                            {t('myDay:empty.noProfileBody')}
                        </p>
                        <Button variant="secondary" className="mt-4 min-h-11" onClick={() => navigate('/family')}>
                            {t('myDay:goToFamily')}
                        </Button>
                    </CardContent>
                </Card>
            ) : view.isEmpty ? (
                <Card>
                    <CardContent className="p-8 text-center">
                        <Sunrise className="mx-auto mb-3 h-12 w-12 text-muted-foreground opacity-50" aria-hidden="true" />
                        <p className="font-serif text-h2 text-foreground">{t('myDay:empty.noItemsTitle')}</p>
                        <p className="mx-auto mt-2 max-w-md text-caption text-muted-foreground">
                            {t('myDay:empty.noItemsBody')}
                        </p>
                    </CardContent>
                </Card>
            ) : (
                <>
                    {renderHero()}

                    {view.timeline.length > 0 && (
                        <section aria-label={t('myDay:nextToday')}>
                            <h2 className="mb-2 text-caption font-semibold text-foreground">
                                {t('myDay:nextToday')}
                            </h2>
                            <div className="space-y-2">{view.timeline.map(renderTimelineItem)}</div>
                        </section>
                    )}

                    {view.overdue.length > 0 && (
                        <section aria-label={t('myDay:overdue')}>
                            {/* Darkened coral (the destructive token, theme-aware) */}
                            <h2 className="mb-2 flex items-center gap-2 text-caption font-semibold text-destructive-ink">
                                <AlertCircle className="h-4 w-4" aria-hidden="true" />
                                {t('myDay:overdue')}
                            </h2>
                            <div className="space-y-2 rounded-card border border-destructive/25 bg-destructive/5 p-2">
                                {view.overdue.map((task) => renderTaskRow(task, { overdue: true }))}
                            </div>
                        </section>
                    )}
                </>
            )}

            {canCreate && quickActions}
        </div>
    );
};

export default MyDay;
