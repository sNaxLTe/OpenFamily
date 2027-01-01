import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { format } from 'date-fns';
import { Check, ChevronLeft, ChevronRight, Repeat } from 'lucide-react';
import { api } from '../lib/api';
import { cn } from '../lib/utils';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { useWebSocketUpdates } from '../hooks/useWebSocketUpdates';
import { dateLocale, weekStartsOn } from '../i18n/format';
import { firstName } from '../lib/myDay';
import { DEFAULT_EVENT_COLOR, memberLabelColor, softLabelStyle } from '../lib/eventColor';
import { Badge, Button, Card, CardContent } from '../components/ui';
import {
    buildRecurrenceCells,
    completedTodayCount,
    readRecurrencesCache,
    readRecurrenceView,
    recurrenceCellKey,
    recurrencePeriod,
    shiftRecurrencePeriod,
    ymdInZone,
    writeRecurrencesCache,
    writeRecurrenceView,
    type RecurrenceCell,
    type RecurrencesBundle,
    type RecurrenceTask,
    type RecurrenceView,
} from '../lib/recurrences';

interface TasksResponse {
    success: boolean;
    data: RecurrenceTask[];
}

interface BundleResponse {
    success: boolean;
    data: RecurrencesBundle;
}

interface LoadedRange {
    key: string;
    tasks: RecurrenceTask[];
    bundle: RecurrencesBundle;
}

const emptyBundle = (from: string, to: string, timezone?: string): RecurrencesBundle => ({
    from,
    to,
    timezone,
    recurringTaskIds: [],
    completions: [],
    occurrences: [],
});

/** One word per line keeps the full title readable in a narrow journal column. */
const recurrenceTitleLines = (title: string): string => {
    const trimmed = title.trim();
    return trimmed ? trimmed.split(/\s+/).join('\n') : '';
};

/** Visual initial requested for compact member bubbles; full member name stays in aria/title. */
const memberInitial = (name: string): string =>
    Array.from(firstName(name))[0]?.toLocaleUpperCase() || '?';

/**
 * Bullet-journal des tâches récurrentes. The server owns recurrence validity
 * and theoretical occurrence expansion; this page only assembles its days,
 * occurrences and real-day completions. No recurrence rule is duplicated here.
 */
const Recurrences: React.FC = () => {
    const { t } = useTranslation(['recurrences', 'common', 'nav']);
    const { user } = useAuth();
    const { actualTheme } = useTheme();
    const navigate = useNavigate();
    const userId = user?.id;
    const isDark = actualTheme === 'dark';

    const [view, setView] = React.useState<RecurrenceView>(() => readRecurrenceView(localStorage, userId));
    const [anchor, setAnchor] = React.useState(() => new Date());
    const [now, setNow] = React.useState(() => new Date());
    const [loaded, setLoaded] = React.useState<LoadedRange | null>(null);
    const [loading, setLoading] = React.useState(true);
    const [error, setError] = React.useState('');
    const [optimistic, setOptimistic] = React.useState<Record<string, boolean>>({});
    const [pending, setPending] = React.useState<ReadonlySet<string>>(new Set());
    const pendingRef = React.useRef<Set<string>>(new Set());
    const requestRef = React.useRef(0);

    const period = recurrencePeriod(view, anchor, weekStartsOn());
    const rangeKey = `${period.from}:${period.to}`;
    const accountRangeKey = `${userId ?? ''}:${rangeKey}`;
    const cached = React.useMemo(
        () => readRecurrencesCache(localStorage, userId),
        // Read the last good payload whenever the account or visible range changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [userId, rangeKey],
    );
    const matchingCache = cached?.from === period.from && cached.to === period.to ? cached : null;
    const current: { tasks: RecurrenceTask[]; bundle: RecurrencesBundle } | null =
        loaded?.key === accountRangeKey
            ? { tasks: loaded.tasks, bundle: loaded.bundle }
            : matchingCache
              ? {
                  tasks: matchingCache.tasks,
                  bundle: {
                      from: matchingCache.from,
                      to: matchingCache.to,
                      timezone: matchingCache.timezone,
                      recurringTaskIds: matchingCache.recurringTaskIds,
                      completions: matchingCache.completions,
                      occurrences: matchingCache.occurrences,
                  },
                }
              : null;
    const tasks = current?.tasks ?? [];
    const bundle = current?.bundle ?? emptyBundle(period.from, period.to, user?.timezone);
    // The bundle carries the family zone on every refresh, so login/refresh/
    // join payloads without `timezone` cannot move the past/today boundary.
    const today = ymdInZone(now, bundle.timezone ?? user?.timezone);
    const showLoading = loading && current === null;

    const load = async (): Promise<boolean> => {
        if (!userId) return false;
        const request = ++requestRef.current;
        try {
            const [taskResponse, bundleResponse] = await Promise.all([
                api.get<TasksResponse>('/api/tasks'),
                api.get<BundleResponse>(
                    `/api/tasks/completions?from=${encodeURIComponent(period.from)}&to=${encodeURIComponent(period.to)}`,
                ),
            ]);
            if (!taskResponse.success || !bundleResponse.success) {
                throw new Error('Invalid recurrences response');
            }
            if (request !== requestRef.current) return false;
            const next = { key: accountRangeKey, tasks: taskResponse.data, bundle: bundleResponse.data };
            setLoaded(next);
            writeRecurrencesCache(localStorage, userId, {
                ...bundleResponse.data,
                tasks: taskResponse.data,
                savedAt: Date.now(),
            });
            // Keep only overrides whose write is still in flight. Completed
            // writes now have authoritative server data on screen.
            setOptimistic((previous) => {
                const nextOverrides = { ...previous };
                for (const key of Object.keys(nextOverrides)) {
                    if (!pendingRef.current.has(key)) delete nextOverrides[key];
                }
                return nextOverrides;
            });
            setError('');
            return true;
        } catch (loadError) {
            if (request === requestRef.current) {
                console.error('Recurrences load error:', loadError);
                setError(t('recurrences:errors.load'));
            }
            return false;
        } finally {
            if (request === requestRef.current) setLoading(false);
        }
    };

    // Writes always refresh through the LATEST period/account closure. A stale
    // closure must never invalidate the request of a newly selected range.
    const loadRef = React.useRef(load);
    React.useEffect(() => {
        loadRef.current = load;
    });

    React.useEffect(() => {
        setView(readRecurrenceView(localStorage, userId));
        setLoaded(null);
        setOptimistic({});
        pendingRef.current.clear();
        setPending(new Set());
    }, [userId]);

    React.useEffect(() => {
        setLoading(true);
        setError('');
        void loadRef.current();
        return () => {
            // A slower response for a previous range must never replace this one.
            requestRef.current += 1;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [userId, period.from, period.to]);

    useWebSocketUpdates('tasks', () => void loadRef.current());

    // Local clock only: today/future boundaries move without network polling.
    React.useEffect(() => {
        const id = window.setInterval(() => setNow(new Date()), 60_000);
        return () => window.clearInterval(id);
    }, []);

    const recurringIds = new Set(bundle.recurringTaskIds);
    const recurringTasks = tasks.filter((task) => recurringIds.has(task.id));
    const cells = buildRecurrenceCells({
        days: period.days,
        recurringTaskIds: bundle.recurringTaskIds,
        occurrences: bundle.occurrences,
        completions: bundle.completions,
        today,
    });
    const doneToday = completedTodayCount(bundle.recurringTaskIds, bundle.completions, today);

    const changeView = (next: RecurrenceView) => {
        setView(next);
        writeRecurrenceView(localStorage, userId, next);
    };

    const setCellPending = (key: string, value: boolean) => {
        if (value) pendingRef.current.add(key);
        else pendingRef.current.delete(key);
        setPending(new Set(pendingRef.current));
    };

    const toggleCell = async (task: RecurrenceTask, cell: RecurrenceCell, completed: boolean) => {
        if (cell.future || pendingRef.current.has(cell.key)) return;
        const desired = !completed;
        setOptimistic((previous) => ({ ...previous, [cell.key]: desired }));
        setCellPending(cell.key, true);
        try {
            if (cell.date === today) {
                // Today crosses both surfaces: current task state and history.
                await api.put(`/api/tasks/${encodeURIComponent(task.id)}`, { is_completed: desired });
            } else {
                // The future guard above makes this the past-history path.
                // It never mutates the current occurrence or rewards.
                if (desired) {
                    await api.post(`/api/tasks/${encodeURIComponent(task.id)}/completions`, { date: cell.date });
                } else {
                    await api.delete(
                        `/api/tasks/${encodeURIComponent(task.id)}/completions/${encodeURIComponent(cell.date)}`,
                    );
                }
            }
            setCellPending(cell.key, false);
            // A successful refresh clears the override; if the network fails,
            // it remains visible rather than silently rolling back a saved write.
            await loadRef.current();
        } catch (toggleError) {
            console.error('Recurrence toggle error:', toggleError);
            setOptimistic((previous) => {
                const next = { ...previous };
                delete next[cell.key];
                return next;
            });
            setCellPending(cell.key, false);
            await loadRef.current();
            // Set this AFTER the reload: a successful load must not erase the
            // explicit failure feedback one round-trip later.
            setError(t('recurrences:errors.toggle'));
        }
    };

    const formatDay = (date: string, long = false) =>
        format(new Date(`${date}T12:00:00`), long ? 'EEEE d MMMM' : 'EEE d MMM', { locale: dateLocale() });
    const periodLabel = view === 'month'
        ? format(anchor, 'MMMM yyyy', { locale: dateLocale() })
        : `${formatDay(period.from)} – ${formatDay(period.to)}`;

    const renderCell = (task: RecurrenceTask, date: string) => {
        const key = recurrenceCellKey(task.id, date);
        const original = cells.get(key);
        const completed = optimistic[key] ?? original?.completed ?? false;
        const visible = Boolean(original && (original.due || completed));
        const isToday = date === today;
        if (!original || !visible) {
            return <td key={key} className={cn('border-b border-r border-border p-0', isToday && 'bg-primary-soft/30')} />;
        }
        const cell = { ...original, completed };
        const isPending = pending.has(key);
        const stateLabel = cell.future
            ? t('recurrences:cell.future')
            : completed
              ? t('recurrences:cell.checked')
              : t('recurrences:cell.unchecked');
        const label = `${task.title} · ${formatDay(date, true)} · ${stateLabel}`;
        return (
            <td
                key={key}
                className={cn('border-b border-r border-border p-0 text-center', isToday && 'bg-primary-soft/30')}
                data-due={cell.due ? 'true' : 'false'}
            >
                <button
                    type="button"
                    aria-pressed={completed}
                    aria-label={label}
                    aria-busy={isPending}
                    title={label}
                    disabled={cell.future || isPending}
                    onClick={() => void toggleCell(task, cell, completed)}
                    className="flex min-h-11 min-w-11 items-center justify-center rounded-input focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-45"
                    data-recurrence-cell={key}
                    data-completed={completed ? 'true' : 'false'}
                >
                    <span
                        className={cn(
                            'flex items-center justify-center rounded-[5px] border-2',
                            view === 'month' ? 'h-3.5 w-3.5' : 'h-6 w-6',
                            completed
                                ? 'border-primary bg-primary-action text-primary-foreground'
                                : 'border-muted-foreground/60 bg-card',
                            cell.future && !completed && 'border-dashed',
                        )}
                        aria-hidden="true"
                    >
                        {completed && <Check className={view === 'month' ? 'h-3 w-3' : 'h-4 w-4'} strokeWidth={3} />}
                    </span>
                </button>
            </td>
        );
    };

    return (
        <div className="mx-auto max-w-7xl space-y-5" data-testid="recurrences-page">
            <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                <div>
                    <h1 className="font-serif text-h1 text-foreground">{t('recurrences:title')}</h1>
                    <p className="mt-1 text-caption text-muted-foreground tabular-nums" aria-live="polite">
                        {current
                            ? `${t('recurrences:summary.recurring', { count: recurringTasks.length })} · ${t('recurrences:summary.done', { count: doneToday })}`
                            : ' '}
                    </p>
                </div>
                <div className="flex w-fit rounded-input border border-border bg-surface-2 p-1" aria-label={t('recurrences:viewLabel')}>
                    {(['week', 'month'] as const).map((value) => (
                        <button
                            key={value}
                            type="button"
                            aria-pressed={view === value}
                            onClick={() => changeView(value)}
                            className={cn(
                                'min-h-11 rounded-input px-4 text-label font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                                view === value ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground',
                            )}
                        >
                            {t(`recurrences:views.${value}`)}
                        </button>
                    ))}
                </div>
            </header>

            <div className="flex items-center justify-between gap-2">
                <Button
                    variant="secondary"
                    className="min-h-11 min-w-11 px-3"
                    aria-label={t('recurrences:previous')}
                    title={t('recurrences:previous')}
                    onClick={() => setAnchor((value) => shiftRecurrencePeriod(view, value, -1))}
                >
                    <ChevronLeft className="h-5 w-5" aria-hidden="true" />
                </Button>
                <p className="min-w-0 flex-1 text-center text-body font-semibold text-foreground first-letter:uppercase tabular-nums" aria-live="polite">
                    {periodLabel}
                </p>
                <Button
                    variant="secondary"
                    className="min-h-11 min-w-11 px-3"
                    aria-label={t('recurrences:next')}
                    title={t('recurrences:next')}
                    onClick={() => setAnchor((value) => shiftRecurrencePeriod(view, value, 1))}
                >
                    <ChevronRight className="h-5 w-5" aria-hidden="true" />
                </Button>
            </div>

            {error && (
                <div role="alert" className="flex flex-col gap-3 rounded-card border border-destructive/30 bg-destructive/10 px-4 py-3 text-caption text-destructive-ink sm:flex-row sm:items-center sm:justify-between">
                    <span>{error}</span>
                    <Button variant="secondary" className="min-h-11" onClick={() => void load()}>
                        {t('recurrences:retry')}
                    </Button>
                </div>
            )}

            {showLoading ? (
                <div className="space-y-3" role="status" aria-busy="true" aria-label={t('common:states.loading')}>
                    <div className="h-12 rounded-card border border-border bg-card" />
                    <div className="h-80 rounded-card border border-border bg-card" />
                </div>
            ) : current && recurringTasks.length === 0 ? (
                <Card data-testid="recurrences-empty">
                    <CardContent className="p-8 text-center">
                        <Repeat className="mx-auto mb-3 h-12 w-12 text-muted-foreground opacity-50" aria-hidden="true" />
                        <h2 className="font-serif text-h2 text-foreground">{t('recurrences:empty.title')}</h2>
                        <p className="mx-auto mt-2 max-w-md text-caption text-muted-foreground">{t('recurrences:empty.body')}</p>
                        <Button variant="secondary" className="mt-4 min-h-11" onClick={() => navigate('/tasks')}>
                            {t('recurrences:empty.action')}
                        </Button>
                    </CardContent>
                </Card>
            ) : current ? (
                <div className="max-h-[70vh] overflow-auto rounded-card border border-border bg-card" data-testid="recurrences-scroll">
                    <table className="border-separate border-spacing-0 text-left" aria-label={t('recurrences:gridLabel')}>
                        <thead>
                            <tr>
                                <th
                                    scope="col"
                                    className="sticky left-0 top-0 z-40 min-w-24 border-b border-r border-border bg-card px-3 py-3 text-caption font-semibold text-foreground"
                                >
                                    {t('recurrences:daysHeader')}
                                </th>
                                {recurringTasks.map((task) => (
                                    <th
                                        key={task.id}
                                        scope="col"
                                        className="sticky top-0 z-30 min-w-20 max-w-24 border-b border-r border-border bg-card [padding-inline:5px] py-2 align-top"
                                        data-recurrence-task={task.id}
                                    >
                                        <div className="w-[5.375rem] max-w-full">
                                            <p
                                                className="whitespace-pre-line break-words [overflow-wrap:anywhere] text-caption font-semibold leading-tight text-foreground"
                                                title={task.title}
                                                aria-label={task.title}
                                            >
                                                {recurrenceTitleLines(task.title)}
                                            </p>
                                            {task.assigned_to_members && task.assigned_to_members.length > 0 && (
                                                <span className="mt-1.5 flex flex-wrap gap-1">
                                                    {task.assigned_to_members.map((member) => {
                                                        const memberName = firstName(member.name);
                                                        return (
                                                            <Badge
                                                                key={member.id}
                                                                variant="secondary"
                                                                role="img"
                                                                style={softLabelStyle(memberLabelColor(member.color, DEFAULT_EVENT_COLOR), isDark)}
                                                                className="!min-h-6 !w-6 !justify-center !rounded-full !px-0 !py-0"
                                                                title={member.name}
                                                                aria-label={member.name}
                                                                data-recurrence-member={member.id}
                                                            >
                                                                {memberInitial(memberName)}
                                                            </Badge>
                                                        );
                                                    })}
                                                </span>
                                            )}
                                        </div>
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {period.days.map((date) => {
                                const isToday = date === today;
                                return (
                                    <tr key={date} aria-current={isToday ? 'date' : undefined}>
                                        <th
                                            scope="row"
                                            className={cn(
                                                'sticky left-0 z-20 min-w-24 border-b border-r border-border px-3 py-2 text-left font-normal',
                                                isToday ? 'bg-primary-soft/60' : 'bg-card',
                                            )}
                                        >
                                            <time dateTime={date} className={cn('block whitespace-nowrap text-caption tabular-nums', isToday ? 'font-semibold text-primary-ink' : 'text-foreground')}>
                                                {formatDay(date)}
                                            </time>
                                            {isToday && <span className="mt-0.5 block text-micro font-semibold text-primary-ink">{t('common:actions.today')}</span>}
                                        </th>
                                        {recurringTasks.map((task) => renderCell(task, date))}
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            ) : null}

            {/* Keep the global quick-action FAB from covering this note on phones. */}
            <p className="pr-20 text-micro text-muted-foreground">{t('recurrences:projectionNote')}</p>
        </div>
    );
};

export default Recurrences;
