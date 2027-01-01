import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { format } from 'date-fns';
import {
    BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Legend,
} from 'recharts';
import {
    AlertTriangle, BarChart3, CalendarClock, LineChart as LineChartIcon, Lock, PiggyBank, Plus, RefreshCw, Trash2,
    TrendingDown, TrendingUp, Wallet,
} from 'lucide-react';
import { api } from '../../lib/api';
import { friendlyApiError } from '../../lib/friendlyError';
import { formatCurrency } from '../../lib/utils';
import { dateLocale, intlLocale } from '../../i18n/format';
import { useWebSocketUpdates } from '../../hooks/useWebSocketUpdates';
import ChartCard from '../../components/app/ChartCard';
import ChartErrorBoundary from '../../components/app/ChartErrorBoundary';
import { useToast } from '../../components/ui';
import { CategoryColorDot, CategorySelect, Field, Sheet } from './budgetParts';
import ForecastCard from './ForecastCard';
import { yearDelta } from '../../lib/budgetHero';
import { buildCategoriesPrefill, buildCategoryPrefill, buildMonthPrefill, type ReportPrefill } from '../../lib/reportPrefill';
import { deleteWithUndo } from '../../lib/undoDelete';
import {
    buildMonthlyCategorySeries,
    getOtherCategoryColor,
    type BudgetCategoryShare,
} from '../../lib/budgetCategoryColors';
import { reportCategoryLabel } from '../../lib/budgetReportCategories';
import { useBudgetCategoryColors } from '../../hooks/useBudgetCategoryColors';
import { useAuth } from '../../contexts/AuthContext';
import { usePrefersReducedMotion } from '../../lib/usePrefersReducedMotion';
import type { AnnualLimit, AnnualStats, MonthlyStat, ScheduleOccurrence } from '@openfamily/shared';

// Annual view of the classic Budget tab (feature 1): year recap, 12-month
// chart with the recurring / one-off split, the annual recurring block
// (feature 2, read-only) and the annual category limits (feature 4).
// Data: /api/budget/statistics/annual, /statistics/monthly,
// /recurring/schedule, /entries (whole year), /limits/annual.
//
// The wire types of those endpoints (AnnualStats, MonthlyStat,
// ScheduleOccurrence, AnnualLimit) are the shared DTOs of
// @openfamily/shared (shared/src/budgetAnnual.ts), typed from the server
// handlers — no local duplicates. YearEntry stays local: it is the view's
// own projection of a /entries row, not an endpoint contract.

interface YearEntry {
    id: string;
    category: string;
    amount: number;
    date: string;
    is_expense: boolean;
}

const toNumber = (v: unknown): number => {
    if (typeof v === 'number') return v;
    if (typeof v === 'string') { const n = parseFloat(v); return isFinite(n) ? n : 0; }
    return 0;
};

const renderLegendText = (value: unknown) => <span className="text-foreground">{String(value)}</span>;

// Chart series colors corrected for WCAG 1.4.11 (>= 3:1 against the card
// background in BOTH themes — lib/contrastRatio.test.ts): #10b981 (2.43:1
// light) -> #059669, #f59e0b (2.06:1 light) -> #b45309; #ef4444 already passed.
const CHART_INCOME = '#059669';
const CHART_RECURRING = '#ef4444';
const CHART_ONE_OFF = '#b45309';

// Read-only banner (child account), same wording as the Budget month view.
// The id lets disabled controls point at the explanation via aria-describedby.
// Light theme uses a darker local amber: the warning token is 2.30:1 on its
// own /10 tint (contrastRatio.test.ts); dark keeps the token.
const ReadOnlyBanner: React.FC<{ id: string; text: string }> = ({ id, text }) => (
    <div className="rounded-card bg-warning/10 border border-warning/30 p-3 flex items-center gap-2">
        <Lock className="w-4 h-4 flex-shrink-0 text-[#7a5c14] dark:text-warning" aria-hidden="true" />
        <p id={id} className="text-sm text-[#7a5c14] dark:text-warning">
            {text}
        </p>
    </div>
);

type AnnualStackMode = 'type' | 'category';

const annualStackKey = (userId: string): string => `openfamily.budgetAnnualStack.${userId}`;

const readAnnualStackMode = (userId: string | undefined): AnnualStackMode => {
    if (!userId) return 'type';
    try {
        // Deliberately no fallback to the old unscoped key: this mode has not
        // been released, and a shared-device account must not inherit another
        // account's choice. Invalid/missing values keep the legacy type chart.
        return localStorage.getItem(annualStackKey(userId)) === 'category' ? 'category' : 'type';
    } catch {
        return 'type';
    }
};

const writeAnnualStackMode = (userId: string | undefined, mode: AnnualStackMode): void => {
    if (!userId) return;
    try { localStorage.setItem(annualStackKey(userId), mode); } catch { /* non-fatal */ }
};

interface Props {
    year: number;
    currency: string;
    canEdit: boolean;
    categoryLabel: (v: string) => string;
    /** T3: called with the report prefill when a month bar/chip or a category is tapped. */
    onDrillDown: (prefill: ReportPrefill) => void;
}

const AnnualBudgetView: React.FC<Props> = ({ year, currency, canEdit, categoryLabel, onDrillDown }) => {
    const { t } = useTranslation(['budget', 'common']);
    // WCAG 2.3.3: no chart animation when the OS asks for reduced motion.
    const reducedMotion = usePrefersReducedMotion();
    const { showToast } = useToast();
    const { user } = useAuth();
    const userId = user?.id;
    const [annual, setAnnual] = useState<AnnualStats | null>(null);
    const [monthly, setMonthly] = useState<MonthlyStat[]>([]);
    const [schedule, setSchedule] = useState<ScheduleOccurrence[]>([]);
    const [yearEntries, setYearEntries] = useState<YearEntry[]>([]);
    const [annualLimits, setAnnualLimits] = useState<AnnualLimit[]>([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const { colorFor: categoryColor, isDark } = useBudgetCategoryColors([
        ...yearEntries.map((entry) => entry.category),
        ...schedule.map((occurrence) => occurrence.category),
    ]);

    const [filterCategory, setFilterCategory] = useState('');
    const [filterType, setFilterType] = useState<'all' | 'expense' | 'income'>('all');

    const [sheetLimit, setSheetLimit] = useState(false);
    const [limitForm, setLimitForm] = useState({ category: 'Alimentation', annual_limit: '' });
    const [formError, setFormError] = useState('');

    // Feature 11: the projection card is only mounted while this toggle is on,
    // so /api/budget/forecast is never requested while it is closed.
    const [showForecast, setShowForecast] = useState(false);
    const [stackMode, setStackMode] = useState<AnnualStackMode>(() => readAnnualStackMode(userId));
    useEffect(() => { setStackMode(readAnnualStackMode(userId)); }, [userId]);

    const yearStart = `${year}-01-01`;
    const yearEnd = `${year}-12-31`;

    // Guard against setState after unmount and against out-of-order responses:
    // a slow 2025 load must never overwrite a newer 2026 view (or a WS refresh).
    const aliveRef = useRef(true);
    const loadCounter = useRef(0);
    useEffect(() => () => {
        aliveRef.current = false;
        loadCounter.current += 1;
    }, []);

    const load = useCallback(async () => {
        const loadId = ++loadCounter.current;
        const isCurrent = () => aliveRef.current && loadId === loadCounter.current;
        try {
            const [annualRes, monthlyRes, scheduleRes, entriesRes, limitsRes] = await Promise.all([
                api.get<{ success: boolean; data: AnnualStats }>(`/api/budget/statistics/annual?year=${year}`),
                api.get<{ success: boolean; data: MonthlyStat[] }>(`/api/budget/statistics/monthly?year=${year}`),
                api.get<{ success: boolean; data: ScheduleOccurrence[] }>(
                    `/api/budget/recurring/schedule?start_date=${yearStart}&end_date=${yearEnd}`
                ),
                api.get<{ success: boolean; data: YearEntry[] }>(
                    `/api/budget/entries?start_date=${yearStart}&end_date=${yearEnd}`
                ),
                api.get<{ success: boolean; data: AnnualLimit[] }>(`/api/budget/limits/annual?year=${year}`),
            ]);
            if (!isCurrent()) return;
            if (annualRes.success) setAnnual(annualRes.data);
            if (monthlyRes.success) setMonthly(monthlyRes.data);
            if (scheduleRes.success) {
                setSchedule(scheduleRes.data.map((o) => ({ ...o, amount: toNumber(o.amount) })));
            }
            if (entriesRes.success) {
                setYearEntries(entriesRes.data.map((e) => ({ ...e, amount: toNumber(e.amount) })));
            }
            if (limitsRes.success) {
                setAnnualLimits(limitsRes.data.map((l) => ({ ...l, monthly_limit: toNumber(l.monthly_limit) })));
            }
            setLoadError('');
        } catch (err) {
            console.error('Annual budget load error', err);
            if (isCurrent()) setLoadError(t('budget:errors.load'));
        } finally {
            if (isCurrent()) setLoading(false);
        }
    }, [year, yearStart, yearEnd, t]);

    useLayoutEffect(() => {
        aliveRef.current = true;
        setLoading(true);
        // A year prop change invalidates every dataset synchronously. If the
        // new year fails, no total or drill-down from the previous year remains.
        setAnnual(null);
        setMonthly([]);
        setSchedule([]);
        setYearEntries([]);
        setAnnualLimits([]);
        setSheetLimit(false);
        setLoadError('');
        void load();
    }, [load]);
    useWebSocketUpdates('budget', () => { void load(); });

    const cur = (v: number) => formatCurrency(v, currency);
    const monthName = (m: number) => format(new Date(year, m - 1), 'MMMM', { locale: dateLocale() });
    const monthShort = (m: number) => format(new Date(year, m - 1), 'MMM', { locale: dateLocale() });
    const today = format(new Date(), 'yyyy-MM-dd');

    // 12-month chart data: expenses split recurring / one-off, income separate.
    // monthIndex keeps the 1-based month number on each datum so a bar tap can
    // be mapped back to its month for the T3 drill-down.
    const chartData = useMemo(() => monthly.map((m) => ({
        month: monthShort(m.month),
        monthIndex: m.month,
        income: m.totalIncome,
        recurring: m.recurringExpenses ?? 0,
        oneOff: Math.max(m.totalExpenses - (m.recurringExpenses ?? 0), 0),
    })), [monthly, year]);

    // Optional category split: the five largest annual expense categories and
    // one explicit "Other" share. The legacy recurring/one-off mode stays the
    // default; the choice is local to this account/device.
    const categorySeries = useMemo(
        () => buildMonthlyCategorySeries(yearEntries, schedule, year),
        [yearEntries, schedule, year]
    );
    const categoryChartData = useMemo(() => categorySeries.rows.map((row) => ({
        ...row,
        month: monthShort(row.monthIndex),
    })), [categorySeries, year]);
    const activeChartData = stackMode === 'category' ? categoryChartData : chartData;
    const hasChartData = stackMode === 'category'
        ? categorySeries.rows.some((row) => row.income !== 0 || row.totalExpenses !== 0)
        : chartData.some((m) => m.income !== 0 || m.recurring !== 0 || m.oneOff !== 0);
    const annualChartIncome = useMemo(
        () => categorySeries.rows.reduce((sum, row) => sum + row.income, 0),
        [categorySeries]
    );

    const changeStackMode = (mode: AnnualStackMode) => {
        setStackMode(mode);
        writeAnnualStackMode(userId, mode);
    };

    // T3 drill-down: build the Explorer prefill for a month / a category of the
    // viewed year and hand it to the parent (which switches to the Explorer tab).
    const drillMonth = (month: number) => {
        const prefill = buildMonthPrefill(year, month);
        if (prefill) onDrillDown(prefill);
    };
    const drillCategory = (category: string) => {
        const prefill = buildCategoryPrefill(year, category);
        if (prefill) onDrillDown(prefill);
    };
    const drillCategoryShare = (share: BudgetCategoryShare) => {
        const prefill = buildCategoriesPrefill(year, share.categories);
        if (prefill) onDrillDown(prefill);
    };
    const recurringCategoryLabel = (category: string): string => reportCategoryLabel(
        category, categoryLabel, t('budget:annual.uncategorized'),
    );
    const categoryShareLabel = (share: BudgetCategoryShare): string => {
        if (share.isOther) return t('budget:annual.otherCategories');
        const raw = share.categories[0];
        // A whitespace-only legacy value is still a real stored category. Give
        // it a visible accessible label without changing the raw filter value.
        return recurringCategoryLabel(raw);
    };

    // Recurring annual block (feature 2, read-only).
    const seriesCount = useMemo(() => new Set(schedule.map((o) => o.series_id)).size, [schedule]);
    const annualCommitted = useMemo(
        () => schedule.filter((o) => o.is_expense).reduce((s, o) => s + o.amount, 0),
        [schedule]
    );
    const upcoming = useMemo(
        () => schedule.filter((o) => o.occurrence_date >= today),
        [schedule, today]
    );
    const nextDue = upcoming[0] ?? null;
    const nextTen = upcoming.slice(0, 10);

    const scheduleCategories = useMemo(
        () => [...new Set(schedule.map((o) => o.category))].sort(),
        [schedule]
    );
    const filteredSchedule = useMemo(
        () => schedule.filter((o) =>
            (filterCategory === '' || o.category === filterCategory) &&
            (filterType === 'all' || (filterType === 'expense') === o.is_expense)
        ),
        [schedule, filterCategory, filterType]
    );
    const groupedByMonth = useMemo(() => {
        const groups = new Map<string, ScheduleOccurrence[]>();
        for (const o of filteredSchedule) {
            const key = o.occurrence_date.slice(0, 7);
            const list = groups.get(key) ?? [];
            list.push(o);
            groups.set(key, list);
        }
        return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
    }, [filteredSchedule]);

    // Annual spending per category = one-off entries + recurring occurrences
    // of the year (feature 4 progression).
    const spentByCategoryYear = useMemo(() => {
        const map: Record<string, number> = {};
        for (const e of yearEntries) {
            if (e.is_expense) map[e.category] = (map[e.category] || 0) + e.amount;
        }
        for (const o of schedule) {
            if (o.is_expense) map[o.category] = (map[o.category] || 0) + o.amount;
        }
        return map;
    }, [yearEntries, schedule]);

    const openLimitSheet = (limit?: AnnualLimit) => {
        setLimitForm({
            category: limit?.category ?? 'Alimentation',
            annual_limit: limit ? limit.monthly_limit.toString() : '',
        });
        setFormError('');
        setSheetLimit(true);
    };

    const handleSaveLimit = async (e: React.FormEvent) => {
        e.preventDefault();
        setFormError('');
        const limit = parseFloat(limitForm.annual_limit.replace(',', '.'));
        if (!isFinite(limit) || limit < 0) {
            setFormError(t('budget:errors.limitInvalid'));
            return;
        }
        try {
            await api.put('/api/budget/limits/annual', {
                category: limitForm.category,
                annual_limit: limit,
                year,
            });
            setSheetLimit(false);
            void load();
            showToast({ title: t('budget:toast.limitSaved') });
        } catch (err) {
            setFormError(friendlyApiError(err, t));
        }
    };

    const handleDeleteLimit = async (limit: AnnualLimit) => {
        try {
            await deleteWithUndo({
                remove: async () => {
                    await api.delete(`/api/budget/limits/annual/${limit.id}`);
                    void load();
                },
                restore: () => api.put('/api/budget/limits/annual', {
                    category: limit.category,
                    annual_limit: limit.monthly_limit,
                    year: limit.year,
                }),
                title: t('budget:toast.limitDeleted'),
                actionLabel: t('common:actions.undo'),
                showToast,
                onRestored: () => { void load(); },
                onError: (err) => {
                    showToast({ title: friendlyApiError(err, t, 'budget:errors.restoreLimit') });
                    void load();
                },
            });
        } catch (err) {
            showToast({ title: friendlyApiError(err, t, 'budget:errors.generic') });
        }
    };

    if (loading) {
        return (
            <div className="flex items-center justify-center py-16">
                <div className="spinner-brand" />
            </div>
        );
    }

    const hasData = annual !== null && (annual.totalIncome !== 0 || annual.totalExpenses !== 0);
    const dataUnavailable = Boolean(loadError && annual === null);
    // E2: "vs N-1" is the hero of the annual view; hidden when N-1 has no data.
    const vsPrev = yearDelta(annual);

    // Recap values are text-lg bold (18 px): normal text for WCAG, so 4.5:1 is
    // required — the success token is 3.94:1 on card. Light theme uses a darker
    // local green for the VALUE (icons stay on the token: graphical, 3:1 ok).
    const successText = 'text-[#3d7049] dark:text-success';
    const recapItems: Array<{ label: string; value: string; icon: React.ReactNode; tone: string }> = annual ? [
        { label: t('budget:annual.recap.income'), value: cur(annual.totalIncome), icon: <TrendingUp className="w-4 h-4 text-success" />, tone: 'text-foreground' },
        { label: t('budget:annual.recap.expenses'), value: cur(annual.totalExpenses), icon: <TrendingDown className="w-4 h-4 text-danger" />, tone: 'text-foreground' },
        { label: t('budget:annual.recap.balance'), value: cur(annual.balance), icon: <Wallet className={`w-4 h-4 ${annual.balance >= 0 ? 'text-success' : 'text-danger'}`} />, tone: annual.balance >= 0 ? successText : 'text-danger-ink' },
        { label: t('budget:annual.recap.savingsRate'), value: `${Math.round(annual.savingsRate * 100)} %`, icon: <PiggyBank className="w-4 h-4 text-primary" />, tone: 'text-foreground' },
        { label: t('budget:annual.recap.monthlyAverage'), value: cur(annual.monthlyAverage), icon: <Wallet className="w-4 h-4 text-muted-foreground" />, tone: 'text-foreground' },
        { label: t('budget:annual.recap.bestMonth'), value: annual.bestMonth ? `${monthName(annual.bestMonth.month)} · ${cur(annual.bestMonth.balance)}` : '—', icon: <TrendingUp className="w-4 h-4 text-success" />, tone: successText },
        { label: t('budget:annual.recap.worstMonth'), value: annual.worstMonth ? `${monthName(annual.worstMonth.month)} · ${cur(annual.worstMonth.balance)}` : '—', icon: <TrendingDown className="w-4 h-4 text-danger" />, tone: 'text-danger-ink' },
        { label: t('budget:annual.recap.committed'), value: cur(annualCommitted), icon: <RefreshCw className="w-4 h-4 text-danger" />, tone: 'text-foreground' },
    ] : [];

    return (
        <div className="pt-4 [&>*]:mb-3 [&>*]:break-inside-avoid xl:columns-2 xl:gap-6">

            {/* Same read-only banner as the Budget month view / Récurrents tab
                (reuse of budget:readOnly). */}
            {!canEdit && (
                <ReadOnlyBanner id="budget-readonly-annual" text={t('budget:readOnly')} />
            )}

            {loadError && (
                <p role="alert" className="rounded-card border border-destructive/30 bg-destructive/10 px-4 py-3 text-caption text-[#b03a44] dark:text-destructive-ink">
                    {loadError}
                </p>
            )}

            {!hasData && !loadError && (
                <p className="rounded-card border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                    {t('budget:annual.noData', { year })}
                </p>
            )}

            {/* ── E2 hero: vs N-1 en tête d'écran ────────────────────────── */}
            {annual && vsPrev.hasPreviousYear && (
                <div className={`rounded-card p-5 ${vsPrev.delta >= 0 ? 'bg-success/10' : 'bg-danger/10'}`}>
                    <div className="flex items-center gap-2 mb-1">
                        {vsPrev.delta >= 0
                            ? <TrendingUp className="w-4 h-4 text-success" />
                            : <TrendingDown className="w-4 h-4 text-danger" />}
                        <span className="text-sm font-medium text-muted-foreground">
                            {t('budget:annual.recap.vsPrevious', { year: year - 1 })}
                        </span>
                    </div>
                    <p className={`text-4xl font-bold tracking-tight tabular-nums ${vsPrev.delta >= 0 ? 'text-success-ink' : 'text-danger-ink'}`}>
                        {vsPrev.delta >= 0 ? '+' : ''}{cur(vsPrev.delta)}
                    </p>
                </div>
            )}

            {/* ── Recap cards (8) ─────────────────────────────────────────── */}
            {annual && (
                <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                    {recapItems.map((item) => (
                        <div key={item.label} className="rounded-card border border-border bg-card p-4">
                            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                                {item.icon}
                                <span className="truncate">{item.label}</span>
                            </div>
                            <p className={`mt-1 truncate text-lg font-bold tabular-nums ${item.tone}`}>{item.value}</p>
                        </div>
                    ))}
                </div>
            )}

            {/* ── 12-month chart, recurring / one-off split ───────────────── */}
            <ChartCard
                title={t('budget:annual.chartTitle', { year })}
                subtitle={`${year}`}
                action={(
                    <button
                        type="button"
                        onClick={() => setShowForecast((v) => !v)}
                        aria-pressed={showForecast}
                        disabled={dataUnavailable}
                        className={`flex min-h-11 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                            showForecast
                                ? 'border-primary bg-primary/10 text-primary-ink'
                                : 'border-border text-muted-foreground hover:text-foreground'
                        }`}
                    >
                        <LineChartIcon className="h-3.5 w-3.5 shrink-0" />
                        {t('budget:annual.forecast.toggle')}
                    </button>
                )}
            >
                <div className="mb-3 flex w-fit rounded-full border border-border p-0.5">
                    {(['type', 'category'] as const).map((mode) => (
                        <button
                            key={mode}
                            type="button"
                            onClick={() => changeStackMode(mode)}
                            aria-pressed={stackMode === mode}
                            className={`min-h-11 whitespace-nowrap rounded-full border px-3 text-xs transition-colors ${
                                stackMode === mode
                                    ? 'border-primary bg-primary/10 font-semibold text-primary-ink'
                                    : 'border-transparent font-medium text-muted-foreground hover:text-foreground'
                            }`}
                        >
                            {t(mode === 'type' ? 'budget:annual.stackType' : 'budget:annual.stackCategory')}
                        </button>
                    ))}
                </div>
                {hasChartData ? (
                    <>
                        <ChartErrorBoundary key={stackMode}>
                            {/* role="img" + aria-label: the SVG is announced as one
                                image; the sr-only table below (type mode) carries
                                every value. In category mode the textual legend
                                list with amounts below is the alternative. */}
                            <div
                                role="img"
                                aria-label={t('budget:annual.chartAriaLabel', { year })}
                            >
                                <ResponsiveContainer width="100%" height={260}>
                                    <BarChart
                                        data={activeChartData}
                                        onClick={(state: any) => {
                                            // Pointer convenience: tapping a bar drills into that
                                            // month. The select below is the keyboard/touch
                                            // equivalent (the SVG bars themselves cannot take focus).
                                            const mi = state?.activePayload?.[0]?.payload?.monthIndex;
                                            if (typeof mi === 'number') drillMonth(mi);
                                        }}
                                    >
                                        <XAxis dataKey="month" tick={{ fontSize: 11 }} interval="preserveStartEnd" minTickGap={24} />
                                        <YAxis tick={{ fontSize: 11 }} width={40} />
                                        <Tooltip formatter={(v: number) => cur(v)} />
                                        {stackMode === 'type' && <Legend wrapperStyle={{ fontSize: 12 }} formatter={renderLegendText} />}
                                        <Bar dataKey="income" name={t('budget:annual.chartIncome')} fill={CHART_INCOME} radius={[4, 4, 0, 0]} isAnimationActive={!reducedMotion} />
                                        {stackMode === 'type' ? [
                                            <Bar key="recurring" dataKey="recurring" name={t('budget:annual.chartRecurring')} stackId="expenses" fill={CHART_RECURRING} isAnimationActive={!reducedMotion} />,
                                            <Bar key="oneOff" dataKey="oneOff" name={t('budget:annual.chartOneOff')} stackId="expenses" fill={CHART_ONE_OFF} radius={[4, 4, 0, 0]} isAnimationActive={!reducedMotion} />,
                                        ] : categorySeries.shares.map((share, index) => (
                                            <Bar
                                                key={share.key}
                                                dataKey={share.key}
                                                name={categoryShareLabel(share)}
                                                stackId="expenses"
                                                fill={share.isOther
                                                    ? getOtherCategoryColor(isDark)
                                                    : categoryColor(share.categories[0])}
                                                radius={index === categorySeries.shares.length - 1 ? [4, 4, 0, 0] : undefined}
                                                isAnimationActive={!reducedMotion}
                                            />
                                        ))}
                                    </BarChart>
                                </ResponsiveContainer>
                            </div>
                        </ChartErrorBoundary>

                        {/* Screen-reader alternative (type mode): every month as a
                            table row. Category mode has its textual list below. */}
                        {stackMode === 'type' && (
                            <table className="sr-only">
                                <caption>{t('budget:annual.chartTitle', { year })}</caption>
                                <thead>
                                    <tr>
                                        <th scope="col">{t('budget:charts.monthColumn')}</th>
                                        <th scope="col">{t('budget:annual.chartIncome')}</th>
                                        <th scope="col">{t('budget:annual.chartRecurring')}</th>
                                        <th scope="col">{t('budget:annual.chartOneOff')}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {chartData.map((row) => (
                                        <tr key={row.monthIndex}>
                                            <th scope="row">{row.month}</th>
                                            <td>{cur(row.income)}</td>
                                            <td>{cur(row.recurring)}</td>
                                            <td>{cur(row.oneOff)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        )}

                        {stackMode === 'category' && (
                            <div className="mt-3">
                                <p className="text-xs font-medium text-muted-foreground">
                                    {t('budget:annual.legendTitle')}
                                </p>
                                <div className="mt-1 grid grid-cols-1 gap-1 sm:grid-cols-2">
                                    <div className="flex min-h-11 items-center gap-2 rounded-lg px-2 text-xs">
                                        <span className="h-3 w-3 shrink-0 rounded-sm" style={{ backgroundColor: CHART_INCOME }} aria-hidden="true" />
                                        <span className="min-w-0 flex-1 truncate">{t('budget:annual.chartIncome')}</span>
                                        <span className="shrink-0 font-medium tabular-nums">{cur(annualChartIncome)}</span>
                                    </div>
                                    {categorySeries.shares.map((share) => {
                                        const label = categoryShareLabel(share);
                                        const color = share.isOther
                                            ? getOtherCategoryColor(isDark)
                                            : categoryColor(share.categories[0]);
                                        // WCAG 2.5.3 Label in Name (axe label-content-name-mismatch):
                                        // the visible text is « label + amount », so the accessible
                                        // name must contain that exact token sequence — the amount
                                        // is embedded in the name. The explicit space between the
                                        // two spans keeps the visible tokens separate (axe joins
                                        // sibling text nodes without separator). Verified with
                                        // axe-core 4.14 on the exact DOM.
                                        return (
                                            <button
                                                key={share.key}
                                                type="button"
                                                onClick={() => drillCategoryShare(share)}
                                                title={t('budget:annual.drilldown.exploreCategory', { category: label })}
                                                aria-label={t('budget:annual.drilldown.exploreCategory', { category: `${label} ${cur(share.total)}` })}
                                                className="flex min-h-11 items-center gap-2 rounded-lg px-2 text-left text-xs transition-colors hover:bg-surface-2"
                                            >
                                                <span
                                                    className="h-3 w-3 shrink-0 rounded-sm border border-black/10"
                                                    style={{ backgroundColor: color }}
                                                    aria-hidden="true"
                                                />
                                                <span className="min-w-0 flex-1 truncate">{label}</span>
                                                {' '}
                                                <span className="shrink-0 font-medium tabular-nums">{cur(share.total)}</span>
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        )}

                        {/* T3: bars are the pointer path; ONE select is the
                            keyboard/touch alternative. Twelve simultaneous
                            buttons would compete for attention, so the months
                            stay structured inside a single choice. */}
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                            <p className="min-w-0 flex-1 text-xs text-muted-foreground">
                                {t('budget:annual.drilldown.hint')}
                            </p>
                            <select
                                value=""
                                onChange={(event) => {
                                    const month = Number(event.target.value);
                                    if (Number.isInteger(month) && month >= 1 && month <= 12) drillMonth(month);
                                }}
                                aria-label={t('budget:annual.drilldown.monthsLabel')}
                                className="min-h-11 rounded-input border border-border bg-surface-1 px-3 text-xs font-medium text-foreground"
                            >
                                <option value="">{t('budget:annual.drilldown.monthsLabel')}</option>
                                {chartData.map((m) => (
                                    <option key={m.monthIndex} value={m.monthIndex}>{m.month}</option>
                                ))}
                            </select>
                        </div>
                    </>
                ) : !loadError ? (
                    <p className="py-8 text-center text-sm text-muted-foreground">{t('budget:annual.noData', { year })}</p>
                ) : null}
            </ChartCard>

            {/* ── Projection card (feature 11, read-only) ─────────────────── */}
            {showForecast && !dataUnavailable && (
                <ForecastCard year={year} currency={currency} monthly={monthly} />
            )}

            {/* ── Recurring annual block (feature 2, read-only) ───────────── */}
            {!dataUnavailable && (
            <section>
                <div className="mb-2 mt-4 flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-2">
                        <RefreshCw className="w-4 h-4 text-muted-foreground" />
                        <h2 className="text-base font-semibold">{t('budget:annual.recurring.title', { year })}</h2>
                    </div>
                    <span className="rounded-full bg-surface-2 px-2 py-0.5 text-xs text-muted-foreground tabular-nums">
                        {t('budget:annual.recurring.seriesCount', { count: seriesCount })}
                    </span>
                    <span className="rounded-full bg-danger/10 px-2 py-0.5 text-xs font-medium text-[#b03a44] dark:text-danger tabular-nums">
                        {t('budget:annual.recurring.committed', { amount: cur(annualCommitted) })}
                    </span>
                </div>

                {nextDue && (
                    <div className="rounded-card border border-info/20 bg-info/5 p-4">
                        <div className="flex items-center gap-2">
                            <CalendarClock className="w-4 h-4 text-info" />
                            <span className="text-sm font-medium text-muted-foreground">{t('budget:annual.recurring.nextDue')}</span>
                        </div>
                        <div className="mt-1 flex items-center justify-between gap-3">
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <p className="truncate text-base font-medium">{nextDue.label}</p>
                                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                                    <CategoryColorDot color={categoryColor(nextDue.category)} />
                                    <span className="truncate">{recurringCategoryLabel(nextDue.category)}</span>
                                </p>
                            </div>
                            <span className={`whitespace-nowrap text-base font-bold tabular-nums ${nextDue.is_expense ? 'text-danger-ink' : 'text-[#3d7049] dark:text-success'}`}>
                                {nextDue.is_expense ? '-' : '+'}{cur(nextDue.amount)}
                            </span>
                        </div>
                        <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                            {new Date(`${nextDue.occurrence_date}T00:00:00`).toLocaleDateString(intlLocale(), {
                                weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
                            })}
                        </p>
                    </div>
                )}

                {nextTen.length > 0 && (
                    <div className="rounded-card border border-border bg-card p-4">
                        <h3 className="text-sm font-semibold text-foreground">{t('budget:annual.recurring.nextTen')}</h3>
                        <div className="mt-2 space-y-1.5">
                            {nextTen.map((o) => (
                                <div key={o.occurrence_id} className="flex items-center gap-2 text-sm">
                                    <span className="w-16 shrink-0 whitespace-nowrap text-xs text-muted-foreground tabular-nums">
                                        {new Date(`${o.occurrence_date}T00:00:00`).toLocaleDateString(intlLocale(), { day: 'numeric', month: 'short' })}
                                    </span>
                                    <span className="min-w-0 flex-1 truncate text-foreground">{o.label}</span>
                                    <span
                                        className="flex max-w-24 shrink-0 items-center gap-1.5 text-xs text-muted-foreground"
                                        title={recurringCategoryLabel(o.category)}
                                    >
                                        <CategoryColorDot color={categoryColor(o.category)} />
                                        <span className="truncate">{recurringCategoryLabel(o.category)}</span>
                                    </span>
                                    <span className={`shrink-0 font-medium tabular-nums ${o.is_expense ? 'text-danger-ink' : 'text-[#3d7049] dark:text-success'}`}>
                                        {o.is_expense ? '-' : '+'}{cur(o.amount)}
                                    </span>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {/* Full schedule grouped by month, with filters */}
                <div className="rounded-card border border-border bg-card p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold text-foreground">{t('budget:annual.recurring.schedule', { year })}</h3>
                        <div className="flex gap-2">
                            <select
                                value={filterCategory}
                                onChange={(e) => setFilterCategory(e.target.value)}
                                className="min-h-11 rounded-input border border-border bg-surface-1 px-2 py-1 text-xs text-foreground"
                                aria-label={t('budget:annual.recurring.filterCategory')}
                            >
                                <option value="">{t('budget:annual.recurring.allCategories')}</option>
                                {scheduleCategories.map((c) => (
                                    <option key={c} value={c}>{recurringCategoryLabel(c)}</option>
                                ))}
                            </select>
                            <select
                                value={filterType}
                                onChange={(e) => setFilterType(e.target.value as typeof filterType)}
                                className="min-h-11 rounded-input border border-border bg-surface-1 px-2 py-1 text-xs text-foreground"
                                aria-label={t('budget:annual.recurring.filterType')}
                            >
                                <option value="all">{t('budget:annual.recurring.all')}</option>
                                <option value="expense">{t('budget:annual.recurring.expenses')}</option>
                                <option value="income">{t('budget:annual.recurring.incomes')}</option>
                            </select>
                        </div>
                    </div>

                    {groupedByMonth.length === 0 ? (
                        <p className="py-4 text-center text-sm text-muted-foreground">{t('budget:annual.recurring.empty')}</p>
                    ) : (
                        <div className="mt-3 space-y-3">
                            {groupedByMonth.map(([monthKey, occurrences]) => (
                                <div key={monthKey}>
                                    <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground tabular-nums">
                                        {format(new Date(`${monthKey}-02T00:00:00`), 'MMMM yyyy', { locale: dateLocale() })}
                                    </p>
                                    <div className="space-y-1">
                                        {occurrences.map((o) => (
                                            <div key={o.occurrence_id} className="flex items-center gap-2 rounded-lg bg-surface-1 px-2.5 py-1.5 text-sm">
                                                <span className="w-8 shrink-0 text-center text-xs text-muted-foreground tabular-nums">
                                                    {Number(o.occurrence_date.slice(8, 10))}
                                                </span>
                                                <span className="min-w-0 flex-1 truncate text-foreground">{o.label}</span>
                                                <span
                                                    className="flex max-w-28 shrink-0 items-center gap-1.5 text-xs text-muted-foreground"
                                                    title={recurringCategoryLabel(o.category)}
                                                >
                                                    <CategoryColorDot color={categoryColor(o.category)} />
                                                    <span className="truncate">{recurringCategoryLabel(o.category)}</span>
                                                </span>
                                                <span className={`shrink-0 font-medium tabular-nums ${o.is_expense ? 'text-danger-ink' : 'text-[#3d7049] dark:text-success'}`}>
                                                    {o.is_expense ? '-' : '+'}{cur(o.amount)}
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            </section>
            )}

            {/* ── Annual limits (feature 4) ───────────────────────────────── */}
            {!dataUnavailable && (
            <ChartCard
                title={t('budget:annual.limits.title')}
                subtitle={t('budget:annual.limits.subtitle')}
                action={canEdit ? (
                    <button
                        onClick={() => openLimitSheet()}
                        // min-h-11: 44 px touch target; -my-2 keeps the header density.
                        className="-my-2 flex min-h-11 shrink-0 items-center gap-1 whitespace-nowrap text-sm font-medium text-primary-ink transition-transform active:scale-95"
                    >
                        <Plus className="h-4 w-4 shrink-0" aria-hidden="true" /> {t('budget:annual.limits.define')}
                    </button>
                ) : undefined}
            >
                {annualLimits.length === 0 ? (
                    <p className="py-6 text-center text-sm text-muted-foreground">{t('budget:annual.limits.none')}</p>
                ) : (
                    <div className="space-y-3">
                        {annualLimits.map((l) => {
                            const spent = spentByCategoryYear[l.category] || 0;
                            const ratio = l.monthly_limit > 0 ? Math.min(spent / l.monthly_limit, 1) : 0;
                            const over = l.monthly_limit > 0 && spent >= l.monthly_limit;
                            const warn = !over && ratio >= 0.8;
                            return (
                                <div key={l.id} className="w-full text-left">
                                    <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-sm">
                                        <button
                                            onClick={() => canEdit && openLimitSheet(l)}
                                            disabled={!canEdit}
                                            // Disabled for a child: point at the visible
                                            // read-only explanation (banner above).
                                            aria-describedby={!canEdit ? 'budget-readonly-annual' : undefined}
                                            className="min-h-11 min-w-0 flex-1 truncate text-left font-medium disabled:cursor-default"
                                        >
                                            {categoryLabel(l.category)}
                                        </button>
                                        {/* warn: the warning token is 2.50:1 on card (text)
                                            and as an icon — darker local amber in light theme. */}
                                        <span className={`shrink-0 tabular-nums ${over ? 'font-semibold text-danger-ink' : warn ? 'text-[#7a5c14] dark:text-warning' : 'text-muted-foreground'}`}>
                                            {cur(spent)} / {cur(l.monthly_limit)}
                                            {warn && <AlertTriangle className="ml-1 inline h-3.5 w-3.5 text-[#7a5c14] dark:text-warning" aria-hidden="true" />}
                                        </span>
                                        {/* T3 drill-down: open the Explorer prefilled for this
                                            category over the viewed year (44 px target). */}
                                        <button
                                            type="button"
                                            onClick={() => drillCategory(l.category)}
                                            title={t('budget:annual.drilldown.exploreCategory', { category: categoryLabel(l.category) })}
                                            aria-label={t('budget:annual.drilldown.exploreCategory', { category: categoryLabel(l.category) })}
                                            className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg px-2 text-caption text-muted-foreground transition-colors hover:bg-surface-2 hover:text-foreground"
                                        >
                                            <BarChart3 className="h-4 w-4" aria-hidden="true" />
                                            <span>{t('budget:annual.drilldown.explore')}</span>
                                        </button>
                                        {canEdit && (
                                            <button
                                                onClick={() => void handleDeleteLimit(l)}
                                                title={t('budget:annual.limits.delete')}
                                                aria-label={t('budget:annual.limits.delete')}
                                                className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-danger/10"
                                            >
                                                <Trash2 className="h-3.5 w-3.5 text-danger" aria-hidden="true" />
                                            </button>
                                        )}
                                    </div>
                                    <div className="h-2 overflow-hidden rounded-full bg-surface-2">
                                        {/* Graphical object (3:1 vs track): the warning token
                                            was 2.16:1 — local amber #b45309 (4.17:1). */}
                                        <div
                                            className={`h-full rounded-full transition-all ${over ? 'bg-danger/100' : warn ? 'bg-[#b45309]' : 'bg-success/100'}`}
                                            style={{ width: `${ratio * 100}%` }}
                                        />
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </ChartCard>
            )}

            {/* Sheet : plafond annuel */}
            <Sheet
                open={sheetLimit}
                dismissible={false}
                onClose={() => setSheetLimit(false)}
                title={t('budget:annual.limits.sheet')}
            >
                <form onSubmit={handleSaveLimit} className="space-y-4">
                    {formError && (
                        <div className="rounded-xl border border-danger/20 bg-danger/10 px-3 py-2 text-sm text-[#b03a44] dark:text-danger">
                            {formError}
                        </div>
                    )}
                    <CategorySelect
                        value={limitForm.category}
                        onChange={(v) => setLimitForm((f) => ({ ...f, category: v }))}
                    />
                    <Field
                        label={t('budget:annual.limits.field', { currency })}
                        type="number"
                        value={limitForm.annual_limit}
                        onChange={(v) => setLimitForm((f) => ({ ...f, annual_limit: v }))}
                        placeholder="0.00"
                        step="0.01"
                        min="0"
                        required
                    />
                    <p className="text-xs text-muted-foreground">
                        {t('budget:annual.limits.hint', { year })}
                    </p>
                    <div className="flex gap-3 pt-2">
                        <button
                            type="button"
                            onClick={() => setSheetLimit(false)}
                            className="flex-1 min-h-11 rounded-xl border border-border py-3 font-medium text-foreground transition-transform active:scale-95"
                        >
                            {t('common:actions.cancel')}
                        </button>
                        <button
                            type="submit"
                            className="flex-1 min-h-11 rounded-xl bg-primary-action py-3 font-medium text-primary-foreground transition-transform active:scale-95"
                        >
                            {t('common:actions.save')}
                        </button>
                    </div>
                </form>
            </Sheet>

        </div>
    );
};

export default AnnualBudgetView;
