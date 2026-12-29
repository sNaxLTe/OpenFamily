import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { format } from 'date-fns';
import {
    Sunrise,
    Clock,
    CheckSquare,
    Calendar as CalendarIcon,
    Wallet,
    AlertCircle,
    Users,
    ChevronRight,
} from 'lucide-react';
import { api } from '../lib/api';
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
    naiveMs,
    nowNaiveMs,
    readMyDayCache,
    soonMinutes,
    writeMyDayCache,
    type MyDayAppointment,
    type MyDayMember,
    type MyDayTask,
    type MyDayTimelineItem,
} from '../lib/myDay';
import { Badge, Button, Card, CardContent } from '../components/ui';
import LocationLink from '../components/app/LocationLink';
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

const MyDay: React.FC = () => {
    const { t } = useTranslation(['myDay', 'common', 'calendar', 'holidays']);
    const { user, isModuleEnabled } = useAuth();
    const { actualTheme } = useTheme();
    const isDark = actualTheme === 'dark';
    const navigate = useNavigate();

    const [members, setMembers] = React.useState<MyDayMember[]>([]);
    const [appointments, setAppointments] = React.useState<MyDayAppointment[]>([]);
    const [tasks, setTasks] = React.useState<MyDayTask[]>([]);
    const [loading, setLoading] = React.useState(true);
    const [error, setError] = React.useState('');
    const [now, setNow] = React.useState(() => new Date());
    const holidayState = useHolidays([now.getFullYear()]);
    const { publicHolidays, schoolHolidays } = holidayState;

    const userId = user?.id;
    // The existing ?new=1 deep links are parent-only. Never show a child a
    // quick action that would open then immediately dismiss itself.
    const canCreate = Boolean(user?.is_owner) || (user?.role ?? '').toLowerCase() !== 'enfant';

    const load = async () => {
        if (!userId) return;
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
            const nextMembers = famRes.success ? famRes.data : [];
            const nextAppointments = aptRes.success ? aptRes.data : [];
            const nextTasks = taskRes.success ? taskRes.data : [];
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
            setError(t('myDay:errors.load'));
        } finally {
            setLoading(false);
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
        <Link
            key={task.id}
            to={taskHref(task)}
            className={cn(cardClass, linkClass, opts?.hero && 'border-primary/30 bg-primary-soft/40 hover:bg-primary-soft/60')}
        >
            <CheckSquare
                className={cn('mt-0.5 h-5 w-5 shrink-0', opts?.overdue ? 'text-destructive' : 'text-muted-foreground')}
                aria-hidden="true"
            />
            <span className="min-w-0 flex-1">
                <span className="block truncate text-body font-medium text-foreground">{task.title}</span>
                {opts?.hero && (
                    <span className="mt-1 block text-[28px] font-bold leading-tight text-foreground tabular-nums">
                        {t('common:actions.today')}
                    </span>
                )}
                {opts?.overdue && task.due_date && (
                    <span className="mt-0.5 block text-caption text-destructive tabular-nums">
                        {format(new Date(`${task.due_date.slice(0, 10)}T12:00:00`), 'd MMM', { locale: dateLocale() })}
                    </span>
                )}
                {memberChips(taskPeople(task), DEFAULT_EVENT_COLOR)}
            </span>
            <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </Link>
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
        const soon = soonMinutes(naiveMs(apt.start_time), nowNaiveMs(now));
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
                                {soon !== null && (
                                    <Badge variant="primary" className="tabular-nums">
                                        {t('myDay:inMinutes', { count: soon })}
                                    </Badge>
                                )}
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
                <p role="alert" className="rounded-card border border-destructive/30 bg-destructive/10 px-4 py-3 text-caption text-destructive">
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
                    className="rounded-card border border-destructive/30 bg-destructive/10 px-4 py-3 text-caption text-destructive"
                >
                    {error}
                </p>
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
                            <h2 className="mb-2 flex items-center gap-2 text-caption font-semibold text-destructive">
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
