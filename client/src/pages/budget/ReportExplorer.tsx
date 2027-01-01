import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { format } from 'date-fns';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Legend, Cell } from 'recharts';
import { Bookmark, Trash2, BarChart3, Table2 } from 'lucide-react';
import { api } from '../../lib/api';
import { friendlyApiError } from '../../lib/friendlyError';
import { useAuth } from '../../contexts/AuthContext';
import { useBudgetCategoryColors } from '../../hooks/useBudgetCategoryColors';
import { buildReportCategoryStack, reportCategoryLabel } from '../../lib/budgetReportCategories';
import { buildReportTooltipModel, type ReportTooltipPayloadEntry } from '../../lib/budgetReportTooltip';
import { cn, formatCurrency } from '../../lib/utils';
import { appendExactCategoryParams, type ReportPrefill } from '../../lib/reportPrefill';
import { usePrefersReducedMotion } from '../../lib/usePrefersReducedMotion';
import { dateLocale } from '../../i18n/format';
import ChartCard from '../../components/app/ChartCard';
import ChartErrorBoundary from '../../components/app/ChartErrorBoundary';
import { Card, CardContent, Select } from '../../components/ui';
import type {
    ReportData, ReportType, ReportRangePreset, ReportSplit,
} from '@openfamily/shared';

// ─── Feature 10 UI: the "Explorateur" tab of the Budget module ──────────────
// A read-only ad-hoc report over GET /api/budget/report: range (preset or
// fixed dates), type, split, recurring toggle and optional category/member
// filters. Results as a ChartCard (bars) or a table, plus a summary. Saved
// configurations live in localStorage per account — zero migration.

type RangePreset = ReportRangePreset;
type Split = ReportSplit;

interface ReportConfig {
    preset: RangePreset;
    startDate: string;
    endDate: string;
    type: ReportType;
    split: Split;
    includeRecurring: boolean;
    categories: string[];
    members: string[];
}

interface SavedPreset {
    name: string;
    config: ReportConfig;
}

interface FamilyMember {
    id: string;
    name: string;
    color: string;
}

// Semantic fallback colours for responses from an older server that does not
// yet include rows[].categories. Current servers use category colours instead.
// WCAG 1.4.11: every fill keeps >= 3:1 against the card background in BOTH
// themes (lib/contrastRatio.test.ts). The recurring hues already passed; the
// old oneOff tints (#fca5a5/#6ee7b7/#93c5fd) were 1.5–1.8:1 on the light card
// and are replaced by one shared amber — the same "ponctuel" color as the
// annual chart. Series are told apart by the legend labels, the tooltip names
// and the table view, never by color alone (WCAG 1.4.1).
const ONE_OFF_COLOR = '#b45309';
const TYPE_COLORS: Record<ReportType, { recurring: string; oneOff: string }> = {
    expenses: { recurring: '#dc2626', oneOff: ONE_OFF_COLOR },
    income: { recurring: '#059669', oneOff: ONE_OFF_COLOR },
    net: { recurring: '#2563eb', oneOff: ONE_OFF_COLOR },
};

const DEFAULT_CONFIG = (): ReportConfig => ({
    preset: 'this_year',
    startDate: format(new Date(new Date().getFullYear(), 0, 1), 'yyyy-MM-dd'),
    endDate: format(new Date(), 'yyyy-MM-dd'),
    type: 'expenses',
    split: 'month',
    includeRecurring: true,
    categories: [],
    members: [],
});

// The same pill switch as the kiosk settings and the bottom bar card.
const Switch: React.FC<{ checked: boolean; onChange: () => void; label: string }> = ({ checked, onChange, label }) => (
    <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={onChange}
        className="relative h-11 w-12 shrink-0 rounded-full"
    >
        <span
            aria-hidden="true"
            className={cn(
                'absolute left-0 top-1/2 h-7 w-12 -translate-y-1/2 rounded-full p-2 transition-colors',
                checked ? 'bg-primary-action' : 'border border-border bg-surface-2'
            )}
        />
        <span
            aria-hidden="true"
            className={cn(
                'absolute top-1/2 h-5 w-5 -translate-y-1/2 rounded-full bg-white shadow transition-all',
                checked ? 'left-6' : 'left-1'
            )}
        />
    </button>
);

// min-h-11: 44 px touch target on selects/inputs (iPhone-first).
const selectCls = 'min-h-11 rounded-input border border-border bg-surface-1 px-2 py-1.5 text-xs text-foreground';

// Recharts colours legend text with the series colour by default. Keep the
// swatch semantic, but use the foreground token for readable text in both themes.
const renderLegendText = (value: unknown) => <span className="text-foreground">{String(value)}</span>;

interface ReportTooltipProps {
    active?: boolean;
    payload?: readonly ReportTooltipPayloadEntry[];
    label?: string | number;
    currency: string;
    totalLabel: string;
}

const ReportTooltip: React.FC<ReportTooltipProps> = ({ active, payload, label, currency, totalLabel }) => {
    if (!active || !payload?.length) return null;
    const model = buildReportTooltipModel(payload);
    return (
        <div
            role="tooltip"
            data-testid="report-tooltip"
            className="flex min-w-44 flex-col gap-2 rounded-card border border-border bg-card p-3 text-xs shadow-lg"
        >
            {label !== undefined && <p className="font-semibold text-foreground">{String(label)}</p>}
            <div className="flex flex-col gap-1">
                {model.entries.map((entry) => (
                    <div key={entry.key} className="flex items-center justify-between gap-4">
                        <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                            {entry.color && (
                                <span
                                    aria-hidden="true"
                                    className="h-2 w-2 shrink-0 rounded-full"
                                    style={{ backgroundColor: entry.color }}
                                />
                            )}
                            <span className="truncate">{entry.name}</span>
                        </span>
                        <span className="shrink-0 font-medium tabular-nums text-foreground">
                            {formatCurrency(entry.value, currency)}
                        </span>
                    </div>
                ))}
            </div>
            {model.showTotal && model.total !== null && (
                <div
                    data-testid="report-tooltip-total"
                    className="flex items-center justify-between gap-4 rounded-lg bg-surface-2 p-2 font-semibold text-foreground"
                >
                    <span>{totalLabel}</span>
                    <span className="shrink-0 tabular-nums">{formatCurrency(model.total, currency)}</span>
                </div>
            )}
        </div>
    );
};

interface ReportExplorerProps {
    currency: string;
    categoryLabel: (v: string) => string;
    /** T3: drill-down prefill from the annual view (navigation state). */
    prefill?: ReportPrefill | null;
    /** T3: called once after a prefill has been merged, so the parent clears it. */
    onPrefillConsumed?: () => void;
}

const ReportExplorer: React.FC<ReportExplorerProps> = ({ currency, categoryLabel, prefill, onPrefillConsumed }) => {
    const { t } = useTranslation(['budget', 'common']);
    const { user } = useAuth();
    // WCAG 2.3.3: no chart animation when the OS asks for reduced motion.
    const reducedMotion = usePrefersReducedMotion();

    // T3: a drill-down prefill is merged into the config HERE, in the state
    // initializer, so it is in place before the first render and the first
    // report fetch — never as a split switch after mount (which would refetch
    // and remount the chart). ReportExplorer only mounts when the Explorer tab
    // opens, and a drill-down always comes from the annual view, so this
    // initializer always sees the prefill of the tap that opened the tab.
    const [config, setConfig] = useState<ReportConfig>(() => {
        const base = DEFAULT_CONFIG();
        if (!prefill) return base;
        return {
            ...base,
            preset: prefill.preset,
            startDate: prefill.startDate,
            endDate: prefill.endDate,
            type: prefill.type,
            split: prefill.split,
            categories: prefill.categories,
        };
    });
    // T3: feedback that the filters were prefilled; auto-hides on the first
    // manual filter change (see set / setSplit / applyPreset below).
    const [prefilledNote, setPrefilledNote] = useState(() => Boolean(prefill));
    const [data, setData] = useState<ReportData | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [showTable, setShowTable] = useState(false);
    const [members, setMembers] = useState<FamilyMember[]>([]);
    const { budgetCategories, colorFor: categoryColor } = useBudgetCategoryColors(
        data?.rows.flatMap((row) => [
            ...(data.params.split === 'category' && row.key !== null ? [String(row.key)] : []),
            ...(row.categories ?? []).map((segment) => segment.category),
        ]) ?? []
    );

    // Saved report configurations, per account, on this device (v1: no table).
    const presetsKey = `openfamily.reportPresets.${user?.id ?? 'anon'}`;
    const [savedPresets, setSavedPresets] = useState<SavedPreset[]>(() => {
        try {
            const raw = JSON.parse(localStorage.getItem(presetsKey) ?? '[]');
            return Array.isArray(raw) ? raw.filter((p) => p && typeof p.name === 'string' && p.config) : [];
        } catch {
            return [];
        }
    });
    const [selectedPreset, setSelectedPreset] = useState('');
    const [naming, setNaming] = useState(false);
    const [presetName, setPresetName] = useState('');

    const persistPresets = (next: SavedPreset[]) => {
        setSavedPresets(next);
        try {
            localStorage.setItem(presetsKey, JSON.stringify(next));
        } catch {
            // Storage refused (private window): the presets last for this visit.
        }
    };

    useEffect(() => {
        let cancelled = false;
        api.get<{ success: boolean; data: FamilyMember[] }>('/api/family')
            .then((r) => { if (!cancelled && r.success) setMembers(r.data); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, []);

    // T3: the prefill was already merged by the state initializer above (before
    // the first render/fetch). This mount-only effect just tells the parent to
    // clear its copy so a later manual tab switch starts from the default config.
    useEffect(() => {
        if (prefill) onPrefillConsumed?.();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // The report itself: refetched on every config change.
    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError('');
        const q = new URLSearchParams();
        q.set('range_preset', config.preset);
        if (config.preset === 'custom') {
            q.set('start_date', config.startDate);
            q.set('end_date', config.endDate);
        }
        // The client's local "today" resolves the presets the way the user sees them.
        q.set('as_of', format(new Date(), 'yyyy-MM-dd'));
        q.set('type', config.type);
        q.set('split', config.split);
        q.set('include_recurring', String(config.includeRecurring));
        // Repeated singular `category` params carry each name verbatim,
        // including commas. The legacy comma-joined `categories` param stays
        // supported server-side for older clients.
        appendExactCategoryParams(q, config.categories);
        if (config.members.length > 0) q.set('members', config.members.join(','));

        api.get<{ success: boolean; data: ReportData; error?: string }>(`/api/budget/report?${q.toString()}`)
            .then((r) => {
                if (cancelled) return;
                if (r.success) setData(r.data);
                else setError(friendlyApiError(r.error ? new Error(r.error) : null, t, 'budget:explorer.results.error'));
            })
            .catch(() => { if (!cancelled) setError(t('budget:explorer.results.error')); })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [config]);

    const set = (patch: Partial<ReportConfig>) => {
        setSelectedPreset('');
        setPrefilledNote(false);
        setConfig((c) => ({ ...c, ...patch }));
    };

    // Changing the split resets the view to the chart and (via the key on the
    // chart below) remounts it: recharts keeps internal state between renders,
    // and switching a mounted BarChart between layouts crashes the whole render
    // tree (blank page). A fresh mount per split mode avoids that entirely.
    const setSplit = (split: Split) => {
        setSelectedPreset('');
        setShowTable(false);
        setPrefilledNote(false);
        setConfig((c) => (c.split === split ? c : { ...c, split }));
    };

    const toggleInList = (list: string[], value: string) =>
        list.includes(value) ? list.filter((v) => v !== value) : [...list, value];

    const saveCurrent = () => {
        const name = presetName.trim();
        if (!name) return;
        const next = [...savedPresets.filter((p) => p.name !== name), { name, config }];
        persistPresets(next);
        setSelectedPreset(name);
        setPresetName('');
        setNaming(false);
    };

    const applyPreset = (name: string) => {
        const found = savedPresets.find((p) => p.name === name);
        if (!found) return;
        setSelectedPreset(name);
        setPrefilledNote(false);
        setConfig(found.config);
    };

    const deletePreset = () => {
        if (!selectedPreset) return;
        persistPresets(savedPresets.filter((p) => p.name !== selectedPreset));
        setSelectedPreset('');
    };

    // Rows are named with the split the DATA was computed with
    // (data.params.split), not the split currently selected in the control:
    // between a config change and the refetch, the old rows are still on
    // screen, and parsing category/member keys as 'YYYY-MM' months produced an
    // Invalid Date — date-fns format() then throws RangeError and, without an
    // error boundary, unmounts the whole page (blank screen). The month branch
    // below also refuses to format anything that is not a real YYYY-MM key.
    const viewSplit: Split = data?.params?.split ?? config.split;
    // The tooltip and fallback series must describe the rows still on screen,
    // not a newly selected type whose response has not arrived yet.
    const viewType: ReportType = data?.params?.type ?? config.type;
    const categoryStack = useMemo(
        () => buildReportCategoryStack(data?.rows ?? [], budgetCategories),
        [data, budgetCategories]
    );
    const hasCategoryBreakdown = Boolean(
        data?.rows.some((row) => Array.isArray(row.categories))
    );

    // Chart rows: months as YYYY-MM keys, category/member rows as names.
    const chartData = useMemo(() => {
        if (!data) return [];
        return data.rows.map((row, index) => {
            let name: string;
            if (viewSplit === 'month') {
                const parts = String(row.key ?? '').split('-');
                const y = Number(parts[0]);
                const m = Number(parts[1]);
                name = Number.isFinite(y) && Number.isFinite(m) && m >= 1 && m <= 12
                    ? format(new Date(y, m - 1, 1), 'MMM yy', { locale: dateLocale() })
                    : String(row.key ?? row.label ?? '');
            } else if (viewSplit === 'category') {
                name = reportCategoryLabel(
                    String(row.key ?? ''), categoryLabel, t('budget:annual.uncategorized'),
                );
            } else {
                name = row.label ?? t('budget:explorer.results.unassigned');
            }
            return {
                name,
                total: row.total,
                recurring: row.recurring_total,
                oneOff: row.total - row.recurring_total,
                ...(categoryStack.rows[index] ?? {}),
            };
        });
    }, [data, viewSplit, categoryLabel, categoryStack, t]);

    const hasRows = Boolean(data && data.rows.some((r) => r.count > 0));
    const recurringPct = data && data.summary.total !== 0
        ? Math.round((data.summary.recurring_total / data.summary.total) * 100)
        : 0;
    const colors = TYPE_COLORS[viewType];
    const totalLabel = t(`budget:explorer.results.tooltipTotal.${viewType}`);
    const rangeSubtitle = data
        ? t('budget:explorer.range.resolved', { start: data.range.start_date, end: data.range.end_date })
        : '';

    const summaryItems = data ? [
        { label: t('budget:explorer.summary.total'), value: formatCurrency(data.summary.total, currency) },
        { label: t('budget:explorer.summary.average'), value: formatCurrency(data.summary.average, currency) },
        { label: t('budget:explorer.summary.count'), value: String(data.summary.count) },
        {
            label: t('budget:explorer.summary.recurringShare'),
            value: `${formatCurrency(data.summary.recurring_total, currency)} (${recurringPct} %)`,
        },
    ] : [];

    const presetOptions = [
        { value: '', label: t('budget:explorer.presets.none') },
        ...savedPresets.map((p) => ({ value: p.name, label: p.name })),
    ];

    // Direct Bar arrays keep graphical children discoverable in the app's
    // Recharts runtime; conditional fragments reproduced missing bars here.
    const renderCategoryBars = (vertical: boolean) => categoryStack.segments.map((segment, index) => (
        <Bar
            key={segment.key}
            dataKey={segment.key}
            name={reportCategoryLabel(segment.category, categoryLabel, t('budget:annual.uncategorized'))}
            stackId="categories"
            fill={categoryColor(segment.category)}
            radius={index === categoryStack.segments.length - 1
                ? (vertical ? [0, 4, 4, 0] : [4, 4, 0, 0])
                : undefined}
            isAnimationActive={!reducedMotion}
        />
    ));

    return (
        <div className="space-y-4">
            {/* T3: feedback that the filters were prefilled by an annual-view
                drill-down. Auto-hides on the first manual filter change. */}
            {prefilledNote && (
                <p
                    role="status"
                    className="rounded-input border border-info/20 bg-info/5 px-3 py-2 text-xs text-info"
                >
                    {t('budget:explorer.prefilled')}
                </p>
            )}
            {/* ── Control band ─────────────────────────────────────────── */}
            <Card>
                <CardContent className="p-4 space-y-3">
                    <div className="flex flex-wrap items-end gap-2">
                        <div className="min-w-[10rem] flex-1">
                            <p className="mb-1 text-micro font-medium text-muted-foreground">{t('budget:explorer.range.label')}</p>
                            <Select
                                value={config.preset}
                                onValueChange={(v) => set({ preset: v as RangePreset })}
                                // Names the trigger (the <p> above is visual only).
                                // Requires SelectProps['aria-label'] (shell agent).
                                aria-label={t('budget:explorer.range.label')}
                                options={[
                                    { value: 'this_year', label: t('budget:explorer.range.thisYear') },
                                    { value: 'last_12_months', label: t('budget:explorer.range.last12Months') },
                                    { value: 'last_year', label: t('budget:explorer.range.lastYear') },
                                    { value: 'custom', label: t('budget:explorer.range.custom') },
                                ]}
                                className="w-full"
                            />
                        </div>
                        {config.preset === 'custom' && (
                            <>
                                <label className="flex flex-col gap-1">
                                    <span className="text-micro font-medium text-muted-foreground">{t('budget:explorer.range.from')}</span>
                                    <input
                                        type="date"
                                        value={config.startDate}
                                        onChange={(e) => set({ startDate: e.target.value })}
                                        className={selectCls}
                                    />
                                </label>
                                <label className="flex flex-col gap-1">
                                    <span className="text-micro font-medium text-muted-foreground">{t('budget:explorer.range.to')}</span>
                                    <input
                                        type="date"
                                        value={config.endDate}
                                        onChange={(e) => set({ endDate: e.target.value })}
                                        className={selectCls}
                                    />
                                </label>
                            </>
                        )}
                        <div className="min-w-[8rem] flex-1">
                            <p className="mb-1 text-micro font-medium text-muted-foreground">{t('budget:explorer.type.label')}</p>
                            <Select
                                value={config.type}
                                onValueChange={(v) => set({ type: v as ReportType })}
                                aria-label={t('budget:explorer.type.label')}
                                options={[
                                    { value: 'expenses', label: t('budget:explorer.type.expenses') },
                                    { value: 'income', label: t('budget:explorer.type.income') },
                                    { value: 'net', label: t('budget:explorer.type.net') },
                                ]}
                                className="w-full"
                            />
                        </div>
                        <div className="min-w-[8rem] flex-1">
                            <p className="mb-1 text-micro font-medium text-muted-foreground">{t('budget:explorer.split.label')}</p>
                            <Select
                                value={config.split}
                                onValueChange={(v) => setSplit(v as Split)}
                                aria-label={t('budget:explorer.split.label')}
                                options={[
                                    { value: 'month', label: t('budget:explorer.split.month') },
                                    { value: 'category', label: t('budget:explorer.split.category') },
                                    { value: 'member', label: t('budget:explorer.split.member') },
                                ]}
                                className="w-full"
                            />
                        </div>
                        <div className="flex items-center gap-2 pb-1">
                            <span className="text-micro font-medium text-muted-foreground">{t('budget:explorer.includeRecurring')}</span>
                            <Switch
                                checked={config.includeRecurring}
                                onChange={() => set({ includeRecurring: !config.includeRecurring })}
                                label={t('budget:explorer.includeRecurring')}
                            />
                        </div>
                    </div>

                    {/* Optional category / member filters as toggle chips */}
                    <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-micro font-medium text-muted-foreground mr-1">{t('budget:explorer.filters.categories')}</span>
                        <button
                            type="button"
                            aria-pressed={config.categories.length === 0}
                            onClick={() => set({ categories: [] })}
                            className={cn(
                                'inline-flex min-h-11 items-center rounded-full border px-2.5 py-1 text-xs transition-colors',
                                config.categories.length === 0
                                    ? 'border-primary bg-primary-soft text-primary-ink'
                                    : 'border-border bg-surface-1 text-muted-foreground hover:text-foreground'
                            )}
                        >
                            {t('budget:explorer.filters.all')}
                        </button>
                        {budgetCategories.map((c) => {
                            const on = config.categories.includes(c);
                            const color = categoryColor(c);
                            return (
                                <button
                                    key={c}
                                    type="button"
                                    aria-pressed={on}
                                    onClick={() => set({ categories: toggleInList(config.categories, c) })}
                                    style={on ? { borderColor: color, backgroundColor: `${color}24` } : undefined}
                                    className={cn(
                                        'inline-flex min-h-11 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors',
                                        on
                                            ? 'text-foreground'
                                            : 'border-border bg-surface-1 text-muted-foreground hover:text-foreground'
                                    )}
                                >
                                    <span
                                        className="h-2 w-2 shrink-0 rounded-full"
                                        style={{ backgroundColor: color }}
                                        aria-hidden="true"
                                    />
                                    {reportCategoryLabel(c, categoryLabel, t('budget:annual.uncategorized'))}
                                </button>
                            );
                        })}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-micro font-medium text-muted-foreground mr-1">{t('budget:explorer.filters.members')}</span>
                        <button
                            type="button"
                            aria-pressed={config.members.length === 0}
                            onClick={() => set({ members: [] })}
                            className={cn(
                                'inline-flex min-h-11 items-center rounded-full border px-2.5 py-1 text-xs transition-colors',
                                config.members.length === 0
                                    ? 'border-primary bg-primary-soft text-primary-ink'
                                    : 'border-border bg-surface-1 text-muted-foreground hover:text-foreground'
                            )}
                        >
                            {t('budget:explorer.filters.allMembers')}
                        </button>
                        {members.map((m) => {
                            const on = config.members.includes(m.id);
                            return (
                                <button
                                    key={m.id}
                                    type="button"
                                    aria-pressed={on}
                                    onClick={() => set({ members: toggleInList(config.members, m.id) })}
                                    className={cn(
                                        'flex min-h-11 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors',
                                        on
                                            ? 'border-primary bg-primary-soft text-primary-ink'
                                            : 'border-border bg-surface-1 text-muted-foreground hover:text-foreground'
                                    )}
                                >
                                    <span className="h-2 w-2 rounded-full" style={{ background: m.color }} />
                                    {m.name}
                                </button>
                            );
                        })}
                    </div>

                    {/* Saved configurations (localStorage, per account, v1) */}
                    <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
                        <span className="text-micro font-medium text-muted-foreground">{t('budget:explorer.presets.label')}</span>
                        <Select
                            value={selectedPreset}
                            onValueChange={(v) => (v ? applyPreset(v) : setSelectedPreset(''))}
                            aria-label={t('budget:explorer.presets.label')}
                            options={presetOptions}
                            className="min-w-[10rem] flex-1"
                        />
                        {naming ? (
                            <>
                                <input
                                    type="text"
                                    value={presetName}
                                    onChange={(e) => setPresetName(e.target.value)}
                                    placeholder={t('budget:explorer.presets.name')}
                                    className="w-40 min-h-11 rounded-input border border-border bg-surface-1 px-2 py-1.5 text-xs text-foreground"
                                />
                                <button
                                    type="button"
                                    onClick={saveCurrent}
                                    className="min-h-11 rounded-input bg-primary-action px-2.5 py-1.5 text-xs font-medium text-primary-foreground"
                                >
                                    {t('common:actions.save')}
                                </button>
                                <button
                                    type="button"
                                    onClick={() => { setNaming(false); setPresetName(''); }}
                                    className="min-h-11 rounded-input px-2 py-1.5 text-xs text-muted-foreground hover:bg-surface-2"
                                >
                                    {t('common:actions.cancel')}
                                </button>
                            </>
                        ) : (
                            <button
                                type="button"
                                onClick={() => setNaming(true)}
                                className="flex min-h-11 items-center gap-1 rounded-input border border-border bg-surface-1 px-2.5 py-1.5 text-xs text-foreground hover:bg-surface-2"
                            >
                                <Bookmark className="h-3.5 w-3.5" />
                                {t('budget:explorer.presets.save')}
                            </button>
                        )}
                        {selectedPreset && (
                            <button
                                type="button"
                                onClick={deletePreset}
                                aria-label={t('budget:explorer.presets.delete')}
                                className="min-h-11 min-w-11 rounded-input p-1.5 text-destructive-ink hover:bg-destructive/10"
                            >
                                <Trash2 className="h-4 w-4" />
                            </button>
                        )}
                    </div>
                </CardContent>
            </Card>

            {/* ── Summary ──────────────────────────────────────────────── */}
            {data && (
                <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                    {summaryItems.map((item) => (
                        <div key={item.label} className="rounded-card border border-border bg-card p-4">
                            <p className="truncate text-xs text-muted-foreground">{item.label}</p>
                            <p className="mt-1 truncate text-lg font-bold tabular-nums text-foreground">{item.value}</p>
                        </div>
                    ))}
                </div>
            )}

            {/* ── Results: ChartCard bars or table ─────────────────────── */}
            <ChartCard
                title={t('budget:explorer.results.title')}
                subtitle={rangeSubtitle}
                action={
                    <button
                        type="button"
                        onClick={() => setShowTable((v) => !v)}
                        // min-h-11: 44 px touch target; -my-2 keeps the header density.
                        className="-my-2 flex min-h-11 shrink-0 items-center gap-1 whitespace-nowrap text-sm font-medium text-primary-ink transition-transform active:scale-95"
                    >
                        {showTable ? <BarChart3 className="h-4 w-4" aria-hidden="true" /> : <Table2 className="h-4 w-4" aria-hidden="true" />}
                        {showTable ? t('budget:explorer.results.chart') : t('budget:explorer.results.table')}
                    </button>
                }
            >
                <ChartErrorBoundary>
                {loading ? (
                    <p className="py-8 text-center text-sm text-muted-foreground">{t('common:states.loading')}</p>
                ) : error ? (
                    <p className="py-8 text-center text-sm text-danger-ink">{error}</p>
                ) : !hasRows ? (
                    <p className="py-8 text-center text-sm text-muted-foreground">{t('budget:explorer.results.empty')}</p>
                ) : showTable ? (
                    <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                            <thead>
                                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                                    <th className="py-2 pr-3 font-medium">{t(`budget:explorer.split.${viewSplit}`)}</th>
                                    {/* Short column headers (explorer.cols.*) so the 5 columns
                                        fit on one line at 390 px — decision 20/11. */}
                                    <th className="py-2 pr-3 text-right font-medium">{t('budget:explorer.cols.total')}</th>
                                    <th className="py-2 pr-3 text-right font-medium">{t('budget:explorer.cols.count')}</th>
                                    <th className="py-2 pr-3 text-right font-medium">{t('budget:explorer.cols.average')}</th>
                                    <th className="py-2 text-right font-medium">{t('budget:explorer.cols.recurring')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {chartData.map((row, i) => (
                                    <tr key={`${row.name}-${i}`} className="border-b border-border/60 last:border-0">
                                        <td className="max-w-[10rem] truncate py-2 pr-3">{row.name}</td>
                                        <td className="py-2 pr-3 text-right tabular-nums">{formatCurrency(row.total, currency)}</td>
                                        <td className="py-2 pr-3 text-right tabular-nums">{data!.rows[i].count}</td>
                                        <td className="py-2 pr-3 text-right tabular-nums">{formatCurrency(data!.rows[i].average, currency)}</td>
                                        <td className="py-2 text-right tabular-nums">{formatCurrency(row.recurring, currency)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                ) : config.split === 'month' ? (
                    // key remounts the chart on split change: recharts cannot
                    // switch a mounted BarChart between layouts safely.
                    // PRESERVED: the key stays on ResponsiveContainer.
                    // role="img" + aria-label: the table toggle above is the
                    // full text alternative for every value.
                    <div role="img" aria-label={t('budget:explorer.results.chartAriaLabel')}>
                        <ResponsiveContainer key={`chart-${config.split}`} width="100%" height={260}>
                            <BarChart data={chartData} stackOffset="sign">
                                <XAxis dataKey="name" tick={{ fontSize: 11 }} interval="preserveStartEnd" minTickGap={24} />
                                <YAxis tick={{ fontSize: 11 }} width={40} />
                                <Tooltip content={<ReportTooltip currency={currency} totalLabel={totalLabel} />} />
                                <Legend wrapperStyle={{ fontSize: 12 }} formatter={renderLegendText} />
                                {hasCategoryBreakdown ? renderCategoryBars(false) : [
                                    <Bar key="recurring" dataKey="recurring" name={t('budget:explorer.results.recurring')} stackId="total" fill={colors.recurring} radius={[0, 0, 0, 0]} isAnimationActive={!reducedMotion} />,
                                    <Bar key="oneOff" dataKey="oneOff" name={t('budget:explorer.results.oneOff')} stackId="total" fill={colors.oneOff} radius={[4, 4, 0, 0]} isAnimationActive={!reducedMotion} />,
                                ]}
                            </BarChart>
                        </ResponsiveContainer>
                    </div>
                ) : (
                    <div role="img" aria-label={t('budget:explorer.results.chartAriaLabel')}>
                        <ResponsiveContainer key={`chart-${config.split}`} width="100%" height={Math.max(240, chartData.length * 34)}>
                            <BarChart data={chartData} layout="vertical" stackOffset="sign" margin={{ left: 8, right: 16 }}>
                                <XAxis type="number" tick={{ fontSize: 11 }} />
                                <YAxis type="category" dataKey="name" width={110} tick={{ fontSize: 11 }} />
                                <Tooltip content={<ReportTooltip currency={currency} totalLabel={totalLabel} />} />
                                {viewSplit !== 'category' && hasCategoryBreakdown && <Legend wrapperStyle={{ fontSize: 12 }} formatter={renderLegendText} />}
                                {viewSplit === 'category' ? (
                                    <Bar dataKey="total" name={totalLabel} radius={[0, 4, 4, 0]} isAnimationActive={!reducedMotion}>
                                        {chartData.map((_, i) => (
                                            <Cell
                                                key={`${String(data!.rows[i].key)}-${i}`}
                                                fill={categoryColor(String(data!.rows[i].key ?? ''))}
                                            />
                                        ))}
                                    </Bar>
                                ) : hasCategoryBreakdown ? renderCategoryBars(true) : (
                                    <Bar dataKey="total" name={totalLabel} fill={colors.oneOff} radius={[0, 4, 4, 0]} isAnimationActive={!reducedMotion} />
                                )}
                            </BarChart>
                        </ResponsiveContainer>
                    </div>
                )}
                </ChartErrorBoundary>
            </ChartCard>
        </div>
    );
};

export default ReportExplorer;
