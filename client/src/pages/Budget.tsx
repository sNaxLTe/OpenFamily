import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useWebSocketUpdates } from '../hooks/useWebSocketUpdates';
import { useBudgetCategoryColors } from '../hooks/useBudgetCategoryColors';
import { api } from '../lib/api';
import { friendlyApiError } from '../lib/friendlyError';
import { Button, useToast } from '../components/ui';
import { useAuth } from '../contexts/AuthContext';
import { formatCurrency } from '../lib/utils';
import {
    Plus, ChevronLeft, ChevronRight, RefreshCw,
    Trash2, Edit2, TrendingUp, TrendingDown, Wallet, Eye,
    AlertTriangle, Lock, FileText, X
} from 'lucide-react';
import KakeiboView from './budget/KakeiboView';
import KakeiboAnnualView from './budget/KakeiboAnnualView';
import AnnualBudgetView from './budget/AnnualBudgetView';
import ReportExplorer from './budget/ReportExplorer';
import PaperlessPicker, { PaperlessPrefill } from './budget/PaperlessPicker';
import { Sheet, Field, CategorySelect, RecurringCard, type RecurringTransaction } from './budget/budgetParts';
import {
    PieChart, Pie, Cell, BarChart, Bar, XAxis, YAxis, Tooltip,
    ResponsiveContainer, Legend,
} from 'recharts';
import ChartCard from '../components/app/ChartCard';
import { buildHero, mostFrequentCategory } from '../lib/budgetHero';
import type { ReportPrefill } from '../lib/reportPrefill';
import { format, parseISO } from 'date-fns';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { dateLocale } from '../i18n/format';
import { deleteWithUndo } from '../lib/undoDelete';
import { reportCategoryLabel } from '../lib/budgetReportCategories';
import { usePrefersReducedMotion } from '../lib/usePrefersReducedMotion';
import { nextTabIndex } from '../lib/tabListNavigation';
import type {
    BudgetEntryWire as BudgetEntry,
    BudgetLimitWire as BudgetLimit,
    BudgetStatisticsWire as BudgetStatistics,
    ForecastMonthMode as Forecast,
    MonthlyStat,
} from '@openfamily/shared';

// ─── Types ────────────────────────────────────────────────────────────────────

// ─── Constants ────────────────────────────────────────────────────────────────

const toNumber = (v: unknown): number => {
    if (typeof v === 'number') return v;
    if (typeof v === 'string') { const n = parseFloat(v); return isFinite(n) ? n : 0; }
    return 0;
};

// localStorage can throw (quota exceeded, blocked in private mode…): a failed
// preference write must never break the page.
const safeGetItem = (key: string): string | null => {
    try { return localStorage.getItem(key); } catch { return null; }
};
const safeSetItem = (key: string, value: string): void => {
    try { localStorage.setItem(key, value); } catch { /* non-fatal */ }
};

// Chart series colors corrected for WCAG 1.4.11 (>= 3:1 against the card
// background in BOTH themes — verified in lib/contrastRatio.test.ts):
// #10b981 (2.43:1 light) -> #059669 ; #ef4444 already passed (3.61/4.71).
const CHART_INCOME = '#059669';
const CHART_EXPENSES = '#ef4444';

// Recharts colors legend text with the series color by default (unreadable:
// 2.43:1 for the old green). Keep the swatch semantic, use foreground text.
const renderLegendText = (value: unknown) => <span className="text-foreground">{String(value)}</span>;

// Read-only banner (child account). The id lets disabled controls point at the
// explanation via aria-describedby. Text/icon use a darker local amber in the
// light theme: the warning token is 2.30:1 on its own /10 tint (contrastRatio.test.ts).
const ReadOnlyBanner: React.FC<{ id: string; text: string }> = ({ id, text }) => (
    <div className="rounded-card bg-warning/10 border border-warning/30 p-3 flex items-center gap-2">
        <Lock className="w-4 h-4 flex-shrink-0 text-[#7a5c14] dark:text-warning" aria-hidden="true" />
        <p id={id} className="text-sm text-[#7a5c14] dark:text-warning">
            {text}
        </p>
    </div>
);

// ─── Main Component ───────────────────────────────────────────────────────────

const Budget: React.FC = () => {
    const { t } = useTranslation(['budget', 'kakeibo', 'common']);
    const categoryLabel = (v: string) => t(`budget:categories.${v}`, { defaultValue: v });
    const recurringCategoryLabel = (v: string) => reportCategoryLabel(
        v, categoryLabel, t('budget:annual.uncategorized'),
    );
    const { showToast } = useToast();
    // WCAG 2.3.3: no chart animation when the OS asks for reduced motion.
    const reducedMotion = usePrefersReducedMotion();
    const { user } = useAuth();
    const navigate = useNavigate();
    const currency = user?.currency || 'EUR';
    const canEdit = Boolean(user?.is_owner) || (user?.role ?? '').toLowerCase() !== 'enfant';

    // E1: four tabs — Budget (classic + analytics merged), Récurrents,
    // Kakeibo, Explorateur. Persisted per browser; the old 'classic' and
    // 'analytics' values both land on 'budget'.
    type BudgetMode = 'budget' | 'kakeibo' | 'explorer' | 'recurring';
    const [mode, setMode] = useState<BudgetMode>(() => {
        const saved = safeGetItem('openfamily.budgetMode');
        return saved === 'kakeibo' || saved === 'explorer' || saved === 'recurring'
            ? saved
            : 'budget';
    });
    const switchMode = (next: BudgetMode) => {
        setMode(next);
        safeSetItem('openfamily.budgetMode', next);
    };

    // APG Tabs pattern for the mode tablist (the app's components/ui/Tabs.tsx
    // cannot be reused here: its fixed pill classes and uncontrolled value
    // would change the pills and the localStorage wiring). Roving tabindex:
    // only the selected tab is tabbable. ArrowLeft/ArrowRight (wrap-around) and
    // Home/End select AND focus the target tab — automatic activation, the same
    // default as Radix Tabs; click activation is unchanged (onClick below).
    // Enter/Space keep working natively on the focused button. The persistence
    // (openfamily.budgetMode) goes through switchMode, untouched.
    const MODE_TABS: BudgetMode[] = ['budget', 'recurring', 'kakeibo', 'explorer'];
    const tabRefs = useRef<Partial<Record<BudgetMode, HTMLButtonElement | null>>>({});
    const onTabListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        const next = nextTabIndex(MODE_TABS.indexOf(mode), MODE_TABS.length, event.key);
        if (next === null) return; // not a navigation key: let the event through
        event.preventDefault();
        const nextMode = MODE_TABS[next];
        switchMode(nextMode);
        tabRefs.current[nextMode]?.focus();
    };

    // T3: drill-down prefill handed to the Report Explorer. Set when a month of
    // the annual 12-month chart or a category of the annual limits list is
    // tapped (AnnualBudgetView). The drill-down only ever fires from the annual
    // view (mode 'budget'), so switching to 'explorer' mounts ReportExplorer
    // fresh and it merges the prefill into its config at mount — before the
    // first render/fetch. It then clears this copy via onPrefillConsumed so a
    // later manual tab switch starts from the default config again.
    const [explorerPrefill, setExplorerPrefill] = useState<ReportPrefill | null>(null);
    const handleExplorerDrillDown = (prefill: ReportPrefill) => {
        setExplorerPrefill(prefill);
        switchMode('explorer');
    };

    const [currentMonth, setCurrentMonth] = useState(new Date().getMonth() + 1);
    const [currentYear, setCurrentYear] = useState(new Date().getFullYear());

    // Month (default) or year view of the Budget page (feature 1). The choice
    // sticks per browser; the default stays "month".
    type ViewMode = 'month' | 'year';
    const [view, setView] = useState<ViewMode>(() =>
        safeGetItem('openfamily.budgetView') === 'year' ? 'year' : 'month'
    );
    const switchView = (next: ViewMode) => {
        setView(next);
        safeSetItem('openfamily.budgetView', next);
        // The analytics and recurring-registry tabs are month-oriented; the
        // annual view replaces them.
        if (next === 'year') {
            setMode((m) => {
                const nextMode = m === 'recurring' ? 'budget' : m;
                if (nextMode !== m) safeSetItem('openfamily.budgetMode', nextMode);
                return nextMode;
            });
        }
    };
    // In year view, only the annual blocks are shown (the explorer has its own range).
    const showAnnual = view === 'year' && mode !== 'kakeibo' && mode !== 'explorer' && mode !== 'recurring';

    const [forecast, setForecast] = useState<Forecast | null>(null);
    const [recurring, setRecurring] = useState<RecurringTransaction[]>([]);
    // Registry of recurring series ("Récurrents" tab, post-version n°2), loaded
    // only while that tab is open — never a systematic request.
    const [series, setSeries] = useState<RecurringTransaction[]>([]);
    const [seriesLoading, setSeriesLoading] = useState(false);
    const [seriesSearch, setSeriesSearch] = useState('');
    const [seriesCategory, setSeriesCategory] = useState('');
    const [showEndedSeries, setShowEndedSeries] = useState(false);
    const [entries, setEntries] = useState<BudgetEntry[]>([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(false);

    const [stats, setStats] = useState<BudgetStatistics | null>(null);
    const [monthly, setMonthly] = useState<MonthlyStat[]>([]);
    const [limits, setLimits] = useState<BudgetLimit[]>([]);
    const { colorFor: categoryColor } = useBudgetCategoryColors([
        ...(stats?.byCategory.map((stat) => stat.category) ?? []),
        ...series.map((serie) => serie.category),
        ...recurring.map((transaction) => transaction.category),
    ]);

    const [sheetTransaction, setSheetTransaction] = useState(false);
    // E3 (finding 1): /budget?new=1 opens the FULL transaction sheet directly,
    // amount focused. The param is purged so back/refresh never reopens it.
    const [searchParams, setSearchParams] = useSearchParams();
    const amountInputRef = useRef<HTMLInputElement>(null);
    const [sheetLimit, setSheetLimit] = useState(false);
    const [editingRecurring, setEditingRecurring] = useState<RecurringTransaction | null>(null);
    const [editingEntry, setEditingEntry] = useState<BudgetEntry | null>(null);

    const [transactionForm, setTransactionForm] = useState({
        description: '',
        amount: '',
        category: 'Autre',
        date: format(new Date(), 'yyyy-MM-dd'),
        is_expense: true,
        recurrence_frequency: 'none' as 'none' | RecurringTransaction['recurrence_frequency'],
        recurrence_interval: '1',
        recurrence_until: '',
        // Feature 13: Paperless document linked to this one-time entry (null = none).
        paperless_document_id: null as number | null,
    });
    // Feature 13 UI state: is Paperless configured server-side, and the picker sheet.
    const [paperlessAvailable, setPaperlessAvailable] = useState(false);
    const [sheetPaperless, setSheetPaperless] = useState(false);
    const [paperlessTitle, setPaperlessTitle] = useState('');
    const [limitForm, setLimitForm] = useState({ category: 'Alimentation', monthly_limit: '' });
    const [formError, setFormError] = useState('');
    const [transactionAddToCalendar, setTransactionAddToCalendar] = useState(false);

    // Local-date formatting: toISOString() shifts to UTC and can drop the first
    // or last day of the month depending on the user's timezone.
    const startOfMonth = useCallback(() =>
        format(new Date(currentYear, currentMonth - 1, 1), 'yyyy-MM-dd'),
        [currentYear, currentMonth]
    );
    const endOfMonth = useCallback(() =>
        format(new Date(currentYear, currentMonth, 0), 'yyyy-MM-dd'),
        [currentYear, currentMonth]
    );

    const loadAll = useCallback(async () => {
        setLoadError(false);
        try {
            const [forecastRes, recurringRes, entriesRes, statsRes, monthlyRes, limitsRes] = await Promise.all([
                api.get<{ success: boolean; data: Forecast }>(
                    `/api/budget/forecast?month=${currentMonth}&year=${currentYear}&as_of=${format(new Date(), 'yyyy-MM-dd')}`
                ),
                api.get<{ success: boolean; data: RecurringTransaction[] }>(
                    `/api/budget/recurring?month=${currentMonth}&year=${currentYear}`
                ),
                api.get<{ success: boolean; data: BudgetEntry[] }>(
                    `/api/budget/entries?start_date=${startOfMonth()}&end_date=${endOfMonth()}`
                ),
                api.get<{ success: boolean; data: BudgetStatistics }>(
                    `/api/budget/statistics?month=${currentMonth}&year=${currentYear}`
                ),
                api.get<{ success: boolean; data: MonthlyStat[] }>(
                    `/api/budget/statistics/monthly?year=${currentYear}`
                ),
                api.get<{ success: boolean; data: BudgetLimit[] }>(
                    `/api/budget/limits?month=${currentMonth}&year=${currentYear}`
                ),
            ]);
            if (forecastRes.success) setForecast(forecastRes.data);
            if (recurringRes.success) setRecurring(recurringRes.data.map((r) => ({
                ...r,
                amount: toNumber(r.amount),
                debit_day: toNumber(r.debit_day),
                recurrence_interval: toNumber(r.recurrence_interval) || 1,
            })));
            if (entriesRes.success) setEntries(entriesRes.data.map((e) => ({
                ...e,
                amount: toNumber(e.amount),
            })));
            if (statsRes.success) setStats(statsRes.data);
            if (monthlyRes.success) setMonthly(monthlyRes.data);
            if (limitsRes.success) setLimits(limitsRes.data.map((l) => ({ ...l, monthly_limit: toNumber(l.monthly_limit) })));
        } catch (err) {
            console.error('Budget load error', err);
            setLoadError(true);
        } finally {
            setLoading(false);
        }
    }, [currentMonth, currentYear, startOfMonth, endOfMonth]);

    // Feature 13: ask the server once whether Paperless is configured (the
    // endpoint leaks no URL/token); the "Depuis Paperless" button stays hidden
    // otherwise. Only parents get the button, so only they need the status.
    useEffect(() => {
        if (!canEdit) return;
        let cancelled = false;
        api.get<{ success: boolean; data: { configured: boolean } }>('/api/budget/paperless/status')
            .then((r) => { if (!cancelled && r.success) setPaperlessAvailable(Boolean(r.data.configured)); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [canEdit]);

    // Registry mode of GET /api/budget/recurring (no month/year): one entry per
    // series, with next_occurrence / annual_committed / current_occurrence.
    const loadSeries = useCallback(async () => {
        setSeriesLoading(true);
        try {
            const res = await api.get<{ success: boolean; data: RecurringTransaction[] }>(
                `/api/budget/recurring?as_of=${format(new Date(), 'yyyy-MM-dd')}`
            );
            if (res.success) {
                setSeries(res.data.map((r) => ({
                    ...r,
                    amount: toNumber(r.amount),
                    debit_day: toNumber(r.debit_day),
                    recurrence_interval: toNumber(r.recurrence_interval) || 1,
                    annual_committed: r.annual_committed != null ? toNumber(r.annual_committed) : undefined,
                })));
            }
        } catch (err) {
            console.error('Recurring registry load error', err);
        } finally {
            setSeriesLoading(false);
        }
    }, []);

    // Reload after a local mutation; the registry as well when its tab is open.
    const refreshBudget = useCallback(() => {
        void loadAll();
        if (mode === 'recurring') void loadSeries();
    }, [loadAll, loadSeries, mode]);

    useEffect(() => { void loadAll(); }, [loadAll]);

    // E3 (finding 1): quick entry = the full form opened directly, with the
    // P1 defaults: empty amount focused, category = most frequent of the
    // whole history (GET /api/budget/entries without range = all entries),
    // date = today. Parents only, like the FAB.
    const openQuickEntry = useCallback(() => {
        setEditingRecurring(null);
        setEditingEntry(null);
        setTransactionAddToCalendar(false);
        setReminderDays('');
        setPaperlessTitle('');
        setTransactionForm({
            description: '',
            amount: '',
            category: 'Autre',
            date: format(new Date(), 'yyyy-MM-dd'),
            is_expense: true,
            recurrence_frequency: 'none',
            recurrence_interval: '1',
            recurrence_until: '',
            paperless_document_id: null,
        });
        setFormError('');
        setSheetTransaction(true);
        // The sheet focuses `focusRef` at opening; the category default is
        // fetched async (whole history) and applied when it lands.
        api.get<{ success: boolean; data: { category: string; is_expense?: boolean }[] }>('/api/budget/entries')
            .then((r) => {
                if (r.success) {
                    setTransactionForm((f) => ({ ...f, category: mostFrequentCategory(r.data, f.category) }));
                }
            })
            .catch(() => { /* keep fallback */ });
    }, []);

    // Deep link /budget?new=1 (FAB + home card) -> full form directly; the
    // param is purged with replace so back/refresh never reopens it.
    useEffect(() => {
        if (searchParams.get('new') !== '1') return;
        setSearchParams({}, { replace: true });
        if (canEdit) openQuickEntry();
    }, [searchParams, setSearchParams, canEdit, openQuickEntry]);
    // Load the registry only when its tab is opened (or refreshed by a WS push).
    useEffect(() => {
        if (mode === 'recurring') void loadSeries();
    }, [mode, loadSeries]);
    useWebSocketUpdates('budget', refreshBudget);

    const navigateMonth = (dir: -1 | 1) => {
        let m = currentMonth + dir;
        let y = currentYear;
        if (m < 1) { m = 12; y -= 1; }
        if (m > 12) { m = 1; y += 1; }
        setCurrentMonth(m);
        setCurrentYear(y);
    };

    const navigateYear = (dir: -1 | 1) => {
        setCurrentYear((y) => y + dir);
    };

    // Budget reminder ("J-X days") of the recurring series being edited
    // (feature 3, mechanism B). Empty string = no budget reminder.
    const [reminderDays, setReminderDays] = useState('');

    const handleTogglePoint = async (r: RecurringTransaction) => {
        if (!r.occurrence_date) return;

        const newValue = !r.is_pointed;
        setRecurring((prev) => prev.map((x) => {
            const sameOccurrence = x.occurrence_id && r.occurrence_id
                ? x.occurrence_id === r.occurrence_id
                : x.id === r.id && x.occurrence_date === r.occurrence_date;

            return sameOccurrence ? { ...x, is_pointed: newValue } : x;
        }));
        // Registry tab: the card is a series flattened with its current-month
        // occurrence — point the SAME occurrence, updated in place.
        setSeries((prev) => prev.map((x) => {
            const cur = x.current_occurrence;
            return r.occurrence_id && cur && cur.occurrence_id === r.occurrence_id
                ? { ...x, current_occurrence: { ...cur, is_pointed: newValue } }
                : x;
        }));

        try {
            await api.post(`/api/budget/recurring/${r.series_id ?? r.id}/point`, {
                occurrence_date: r.occurrence_date,
                is_pointed: newValue,
            });
        } catch {
            refreshBudget();
        }
    };

    const openNewTransaction = () => {
        setEditingRecurring(null);
        setEditingEntry(null);
        setTransactionAddToCalendar(false);
        setReminderDays('');
        setPaperlessTitle('');
        setTransactionForm({
            description: '',
            amount: '',
            category: 'Autre',
            date: format(new Date(), 'yyyy-MM-dd'),
            is_expense: true,
            recurrence_frequency: 'none',
            recurrence_interval: '1',
            recurrence_until: '',
            paperless_document_id: null,
        });
        setFormError('');
        setSheetTransaction(true);
    };

    const openEditRecurring = (r: RecurringTransaction) => {
        setEditingRecurring(r);
        setEditingEntry(null);
        setTransactionAddToCalendar(Boolean(r.linked_calendar_event_id));
        setReminderDays(r.reminder_days != null ? String(r.reminder_days) : '');
        setTransactionForm({
            description: r.label,
            amount: r.amount.toString(),
            category: r.category,
            date: r.start_date,
            is_expense: r.is_expense,
            recurrence_frequency: r.recurrence_frequency,
            recurrence_interval: r.recurrence_interval.toString(),
            recurrence_until: r.recurrence_until ?? '',
            paperless_document_id: null,
        });
        setFormError('');
        setSheetTransaction(true);
    };

    const openEditEntry = (entry: BudgetEntry) => {
        setEditingRecurring(null);
        setEditingEntry(entry);
        setTransactionAddToCalendar(Boolean(entry.linked_calendar_event_id));
        setPaperlessTitle(entry.paperless_document_id ? `#${entry.paperless_document_id}` : '');
        setTransactionForm({
            description: entry.description || '',
            amount: entry.amount.toString(),
            category: entry.category,
            date: entry.date.split('T')[0],
            is_expense: entry.is_expense,
            recurrence_frequency: 'none',
            recurrence_interval: '1',
            recurrence_until: '',
            paperless_document_id: entry.paperless_document_id ?? null,
        });
        setFormError('');
        setSheetTransaction(true);
    };

    // Feature 13: a Paperless document was picked — prefill amount / date /
    // description (ALL stay editable; category and expense/income direction
    // are NEVER deduced, the user keeps choosing them).
    const handlePaperlessSelect = (prefill: PaperlessPrefill) => {
        setSheetPaperless(false);
        setPaperlessTitle(prefill.title || `#${prefill.document_id}`);
        setTransactionForm((f) => ({
            ...f,
            amount: prefill.suggested_amount != null ? prefill.suggested_amount.toString() : f.amount,
            date: prefill.suggested_date ?? f.date,
            description: f.description || prefill.suggested_description,
            paperless_document_id: prefill.document_id,
        }));
    };

    const handleSaveTransaction = async (e: React.FormEvent) => {
        e.preventDefault();
        setFormError('');

        const amount = parseFloat(transactionForm.amount.replace(',', '.'));
        if (!isFinite(amount) || amount <= 0) {
            setFormError(t('budget:errors.amountInvalid'));
            return;
        }

        if (!transactionForm.date) {
            setFormError(t('budget:errors.startDateRequired'));
            return;
        }

        const isRecurring = transactionForm.recurrence_frequency !== 'none';
        const interval = parseInt(transactionForm.recurrence_interval, 10);

        if (isRecurring && (!Number.isInteger(interval) || interval < 1 || interval > 365)) {
            setFormError(t('budget:errors.intervalInvalid'));
            return;
        }

        if (
            isRecurring &&
            transactionForm.recurrence_until &&
            transactionForm.recurrence_until < transactionForm.date
        ) {
            setFormError(t('budget:errors.repeatUntilInvalid'));
            return;
        }

        // Feature 3, mechanism B: the J-X reminder can be set at creation too
        // — same rule as the server: integer 0-365, empty = none.
        const rawReminder = reminderDays.trim();
        const parsedReminder = rawReminder === '' ? null : parseInt(rawReminder, 10);
        if (
            isRecurring &&
            parsedReminder !== null &&
            (!Number.isInteger(parsedReminder) || parsedReminder < 0 || parsedReminder > 365)
        ) {
            setFormError(t('budget:errors.reminderInvalid'));
            return;
        }

        // Existing one-time and recurring rows stay in their current storage model.
        // New entries can choose either model from the same form.
        if (editingEntry && isRecurring) {
            setFormError(t('budget:errors.editRecurrenceType'));
            return;
        }
        if (editingRecurring && !isRecurring) {
            setFormError(t('budget:errors.editRecurrenceType'));
            return;
        }

        try {
            if (isRecurring) {
                const payload = {
                    label: transactionForm.description.trim() || transactionForm.category,
                    amount,
                    category: transactionForm.category,
                    start_date: transactionForm.date,
                    recurrence_frequency: transactionForm.recurrence_frequency,
                    recurrence_interval: interval,
                    recurrence_until: transactionForm.recurrence_until || null,
                    is_expense: transactionForm.is_expense,
                    add_to_calendar: transactionAddToCalendar,
                    // Accepted at creation since the polish lot (server validates too).
                    reminder_days: parsedReminder,
                };

                if (editingRecurring) {
                    const seriesId = editingRecurring.series_id ?? editingRecurring.id;
                    await api.put(`/api/budget/recurring/${seriesId}`, payload);
                    // Feature 3, mechanism B: the budget reminder "J-X days"
                    // lives on its own endpoint and coexists with the calendar
                    // link (mechanism A). Empty field = reminder cleared.
                    const previousReminder = editingRecurring.reminder_days ?? null;
                    if (
                        parsedReminder !== previousReminder &&
                        (parsedReminder === null ||
                            (Number.isInteger(parsedReminder) && parsedReminder >= 0 && parsedReminder <= 365))
                    ) {
                        await api.put(`/api/budget/recurring/${seriesId}/reminder`, {
                            reminder_days: parsedReminder,
                        });
                    }
                } else {
                    await api.post('/api/budget/recurring', payload);
                }
            } else {
                const payload = {
                    category: transactionForm.category,
                    amount,
                    description: transactionForm.description,
                    date: transactionForm.date,
                    is_expense: transactionForm.is_expense,
                    assigned_to: editingEntry?.assigned_to ?? null,
                    add_to_calendar: transactionAddToCalendar,
                    // Feature 13: the server derives paperless_url itself.
                    paperless_document_id: transactionForm.paperless_document_id,
                };

                if (editingEntry) {
                    await api.put(`/api/budget/entries/${editingEntry.id}`, payload);
                } else {
                    await api.post('/api/budget/entries', payload);
                }
            }

            setSheetTransaction(false);
            refreshBudget();
            showToast({
                title: isRecurring ? t('budget:toast.recurringSaved') : t('budget:toast.entrySaved'),
                description: !isRecurring && transactionForm.paperless_document_id
                    ? t('budget:toast.paperlessLinked')
                    : undefined,
            });
        } catch (err) {
            setFormError(friendlyApiError(err, t, 'budget:errors.save'));
        }
    };

    const handleDeleteRecurring = async (id: string) => {
        if (!confirm(t('budget:confirm.deleteRecurring'))) return;
        try {
            await api.delete(`/api/budget/recurring/${id}`);
            refreshBudget();
            showToast({ title: t('budget:toast.recurringDeleted') });
        } catch (err) {
            showToast({ title: friendlyApiError(err, t, 'budget:errors.generic') });
        }
    };

    const handleDeleteEntry = async (id: string) => {
        const entry = entries.find((item) => item.id === id);
        if (!entry) return;

        // Deleting an entry also deletes its linked calendar appointment:
        // that cascade keeps its explicit confirmation. A simple entry gets
        // the T2 immediate-delete + five-second restore path.
        if (entry.linked_calendar_event_id) {
            if (!confirm(t('budget:confirm.deleteEntry'))) return;
            try {
                await api.delete(`/api/budget/entries/${id}`);
                refreshBudget();
                showToast({ title: t('budget:toast.entryDeleted') });
            } catch (err) {
                showToast({ title: friendlyApiError(err, t, 'budget:errors.generic') });
            }
            return;
        }

        try {
            await deleteWithUndo({
                remove: async () => {
                    await api.delete(`/api/budget/entries/${id}`);
                    refreshBudget();
                },
                restore: () => api.post('/api/budget/entries', {
                    category: entry.category,
                    amount: entry.amount,
                    description: entry.description ?? '',
                    date: entry.date.slice(0, 10),
                    is_expense: entry.is_expense,
                    assigned_to: entry.assigned_to ?? null,
                    add_to_calendar: false,
                    paperless_document_id: entry.paperless_document_id ?? null,
                }),
                title: t('budget:toast.entryDeleted'),
                actionLabel: t('common:actions.undo'),
                showToast,
                onRestored: refreshBudget,
                onError: (err) => {
                    showToast({ title: friendlyApiError(err, t, 'budget:errors.restoreEntry') });
                    refreshBudget();
                },
            });
        } catch (err) {
            showToast({ title: friendlyApiError(err, t, 'budget:errors.generic') });
        }
    };

    const openLimitSheet = (category?: string) => {
        const existing = category ? limits.find((l) => l.category === category) : undefined;
        setLimitForm({
            category: category || 'Alimentation',
            monthly_limit: existing ? existing.monthly_limit.toString() : '',
        });
        setFormError('');
        setSheetLimit(true);
    };

    const handleSaveLimit = async (e: React.FormEvent) => {
        e.preventDefault();
        setFormError('');
        const limit = parseFloat(limitForm.monthly_limit.replace(',', '.'));
        if (!isFinite(limit) || limit < 0) { setFormError(t('budget:errors.limitInvalid')); return; }
        try {
            await api.post('/api/budget/limits', {
                category: limitForm.category,
                monthly_limit: limit,
                month: currentMonth,
                year: currentYear,
            });
            setSheetLimit(false);
            refreshBudget();
            showToast({ title: t('budget:toast.limitSaved') });
        } catch (err) {
            setFormError(friendlyApiError(err, t, 'budget:errors.save'));
        }
    };

    // Spending per category this month, including recurring expense occurrences.
    const spentByCategory = React.useMemo(() => {
        const map: Record<string, number> = {};
        for (const e of entries) {
            if (e.is_expense) map[e.category] = (map[e.category] || 0) + e.amount;
        }
        for (const r of recurring) {
            if (r.is_expense) map[r.category] = (map[r.category] || 0) + r.amount;
        }
        return map;
    }, [entries, recurring]);

    const limitAlerts = limits
        .map((l) => ({ ...l, spent: spentByCategory[l.category] || 0 }))
        .filter((l) => l.monthly_limit > 0 && l.spent >= l.monthly_limit * 0.8);

    const expenses = entries.filter((e) => e.is_expense);
    const incomes = entries.filter((e) => !e.is_expense);
    const pointedCount = recurring.filter((r) => r.is_pointed).length;

    // Registry tab (post-version n°2): a series is "ended" when inactive or
    // when its recurrence_until is in the past. Default view = active only,
    // sorted by amount descending, with text + category filters.
    const todayStr = format(new Date(), 'yyyy-MM-dd');
    const seriesEnded = (s: RecurringTransaction) =>
        !s.is_active || Boolean(s.recurrence_until && s.recurrence_until < todayStr);
    const activeSeriesCount = series.filter((s) => !seriesEnded(s)).length;
    // The server computes each value from the same real occurrence expansion
    // as the annual schedule. Inactive and income series contribute zero;
    // a series ending during the year keeps its occurrences up to that date.
    const committedTotal = series
        .reduce((sum, s) => sum + (s.annual_committed ?? 0), 0);
    const seriesCategories = Array.from(new Set(series.map((s) => s.category))).sort();
    const visibleSeries = series
        .filter((s) => showEndedSeries || !seriesEnded(s))
        .filter((s) => !seriesCategory || s.category === seriesCategory)
        .filter((s) => {
            const q = seriesSearch.trim().toLowerCase();
            return !q || s.label.toLowerCase().includes(q);
        })
        .sort((a, b) => b.amount - a.amount);

    if (loading) {
        return (
            <div className="flex h-full items-center justify-center min-h-[50vh]" role="status" aria-live="polite">
                <div className="flex flex-col items-center gap-4">
                    <div className="spinner-brand" />
                    <p className="text-muted-foreground font-medium animate-pulse">{t('budget:loading')}</p>
                </div>
            </div>
        );
    }

    if (loadError) {
        return (
            <div className="mx-auto max-w-2xl pb-24 xl:max-w-6xl">
                <div className="m-4 rounded-xl bg-danger/10 border border-danger/20 px-4 py-3 text-sm text-[#b03a44] dark:text-danger" role="alert">
                    {t('budget:errors.load')}
                </div>
            </div>
        );
    }

    // E2: one hero = balance + forecast merged (pure helper, unit-tested).
    const hero = buildHero(forecast);

    // Monthly evolution chart rows, shared by the SVG bars and their
    // screen-reader table alternative (same mapping, single source).
    const monthlyChartRows = monthly.map((m) => ({
        month: format(new Date(currentYear, m.month - 1), 'MMM', { locale: dateLocale() }),
        expenses: m.totalExpenses,
        income: m.totalIncome,
    }));

    return (
        // One column on a phone. On a wide screen the sections are set in two
        // columns and the page takes the room it is given, instead of a narrow
        // strip down the middle.
        <div className="mx-auto max-w-2xl pb-24 xl:max-w-6xl">

            {/* E1 tab bar: Budget / Récurrents / Kakeibo / Explorateur (4 tabs) */}
            <div className="sticky top-0 z-10 border-b border-border bg-background/80 py-2 backdrop-blur-md">
                <div className="flex flex-wrap gap-1 rounded-input border border-border bg-surface-2 p-1" role="tablist" aria-label={t('budget:tabs.label')} onKeyDown={onTabListKeyDown}>
                    <button
                        type="button"
                        role="tab"
                        id="budget-tab-budget"
                        aria-controls="budget-panel-budget"
                        aria-selected={mode === 'budget'}
                        tabIndex={mode === 'budget' ? 0 : -1}
                        ref={(el) => { tabRefs.current.budget = el; }}
                        onClick={() => switchMode('budget')}
                        className={`flex-1 min-h-11 whitespace-nowrap rounded-input px-3 py-1.5 text-sm font-medium transition ${
                            mode === 'budget' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                        }`}
                    >
                        {t('budget:tabs.budget')}
                    </button>
                    <button
                        type="button"
                        role="tab"
                        id="budget-tab-recurring"
                        aria-controls="budget-panel-recurring"
                        aria-selected={mode === 'recurring'}
                        tabIndex={mode === 'recurring' ? 0 : -1}
                        ref={(el) => { tabRefs.current.recurring = el; }}
                        onClick={() => switchMode('recurring')}
                        className={`flex-1 min-h-11 whitespace-nowrap rounded-input px-3 py-1.5 text-sm font-medium transition ${
                            mode === 'recurring' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                        }`}
                    >
                        {t('budget:recurringTab')}
                    </button>
                    <button
                        type="button"
                        role="tab"
                        id="budget-tab-kakeibo"
                        aria-controls="budget-panel-kakeibo"
                        aria-selected={mode === 'kakeibo'}
                        tabIndex={mode === 'kakeibo' ? 0 : -1}
                        ref={(el) => { tabRefs.current.kakeibo = el; }}
                        onClick={() => switchMode('kakeibo')}
                        className={`flex-1 min-h-11 whitespace-nowrap rounded-input px-3 py-1.5 text-sm font-medium transition ${
                            mode === 'kakeibo' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                        }`}
                    >
                        {t('kakeibo:mode.kakeibo')}
                    </button>
                    <button
                        type="button"
                        role="tab"
                        id="budget-tab-explorer"
                        aria-controls="budget-panel-explorer"
                        aria-selected={mode === 'explorer'}
                        tabIndex={mode === 'explorer' ? 0 : -1}
                        ref={(el) => { tabRefs.current.explorer = el; }}
                        onClick={() => switchMode('explorer')}
                        className={`flex-1 min-h-11 whitespace-nowrap rounded-input px-3 py-1.5 text-sm font-medium transition ${
                            mode === 'explorer' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                        }`}
                    >
                        {t('budget:explorer.tab')}
                    </button>
                </div>
            </div>


            {/* Finding 2: dynamic lines (Mois/Année + month/year selector) only on the
                tabs that use them (Budget, Kakeibo) — the tab bar above never moves. */}
            {(mode === 'budget' || mode === 'kakeibo') && (
            <>
            {/* Toggle Mois / Année (feature 1 ; default month) */}
            {/* G1: px-4 retiré — le <main> du Layout padde déjà (sinon double padding, 326px au lieu de 358px) */}
            <div className="pt-2">
                <div className="flex w-full gap-1 rounded-input border border-border bg-surface-2 p-1">
                    <button
                        type="button"
                        onClick={() => switchView('month')}
                        aria-pressed={view === 'month'}
                        className={`flex-1 min-h-11 whitespace-nowrap rounded-input px-3 py-1.5 text-sm font-medium transition ${
                            view === 'month' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                        }`}
                    >
                        {t('budget:view.month')}
                    </button>
                    <button
                        type="button"
                        onClick={() => switchView('year')}
                        aria-pressed={view === 'year'}
                        className={`flex-1 min-h-11 whitespace-nowrap rounded-input px-3 py-1.5 text-sm font-medium transition ${
                            view === 'year' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                        }`}
                    >
                        {t('budget:view.year')}
                    </button>
                </div>
            </div>
            <div className="flex items-center justify-between py-1.5">
                <button
                    onClick={() => (view === 'month' ? navigateMonth(-1) : navigateYear(-1))}
                    aria-label={t('budget:prevMonth')}
                    // min-h-11/min-w-11: real 44 px target; -m-2 keeps the row density.
                    className="-m-2 flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-surface-2 active:scale-95 transition-all"
                >
                    <ChevronLeft className="w-5 h-5" aria-hidden="true" />
                </button>
                <span className="text-lg font-semibold capitalize tabular-nums">
                    {view === 'month'
                        ? format(new Date(currentYear, currentMonth - 1), 'MMMM yyyy', { locale: dateLocale() })
                        : `${currentYear}`}
                </span>
                <button
                    onClick={() => (view === 'month' ? navigateMonth(1) : navigateYear(1))}
                    aria-label={t('budget:nextMonth')}
                    className="-m-2 flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-surface-2 active:scale-95 transition-all"
                >
                    <ChevronRight className="w-5 h-5" aria-hidden="true" />
                </button>
            </div>
            </>
            )}

            {/* APG tabpanels: one per mode tab, wired by aria-controls /
                aria-labelledby. Panels stay mounted and use the hidden
                attribute; every inner condition below is kept byte-identical,
                so mount/unmount behaviour (report fetch, series loading,
                display:none month container) is exactly as before. Shared
                controls that serve two tabs (the Mois/Année toggle + month
                navigation, and the add button) stay outside the panels. */}
            <div role="tabpanel" id="budget-panel-explorer" aria-labelledby="budget-tab-explorer" hidden={mode !== 'explorer'}>
            {/* Report explorer (feature 10): read-only, its own range controls */}
            {mode === 'explorer' && (
                <div className="pt-4">
                    <ReportExplorer
                        currency={currency}
                        categoryLabel={categoryLabel}
                        prefill={explorerPrefill}
                        onPrefillConsumed={() => setExplorerPrefill(null)}
                    />
                </div>
            )}
            </div>

            <div role="tabpanel" id="budget-panel-recurring" aria-labelledby="budget-tab-recurring" hidden={mode !== 'recurring'}>
            {/* Recurring series registry (post-version n°2): one card per series —
                active and ended — with next occurrence and pointing of the
                current-month occurrence. Read-only for children, like the rest. */}
            {mode === 'recurring' && (
                <div className="pt-4 space-y-3">
                    {/* Same read-only banner as the month view (task: reuse on
                        the Récurrents tab). Distinct id: the month container
                        stays mounted (display:none), so ids must not collide. */}
                    {!canEdit && (
                        <ReadOnlyBanner id="budget-readonly-recurring" text={t('budget:readOnly')} />
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs bg-surface-2 text-muted-foreground px-2 py-1 rounded-full tabular-nums">
                            {t('budget:recurring.registry.activeCount', { number: activeSeriesCount })}
                        </span>
                        <span className="text-xs bg-info/10 text-info px-2 py-1 rounded-full font-medium tabular-nums">
                            {t('budget:recurring.registry.committed', { amount: formatCurrency(committedTotal, currency) })}
                        </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        <input
                            type="search"
                            value={seriesSearch}
                            onChange={(e) => setSeriesSearch(e.target.value)}
                            placeholder={t('budget:recurring.registry.searchPlaceholder')}
                            aria-label={t('budget:recurring.registry.searchPlaceholder')}
                            className="min-h-11 min-w-40 flex-1 px-3 rounded-xl border border-border bg-surface-1 text-foreground text-base placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/40 focus:border-primary transition"
                        />
                        <select
                            value={seriesCategory}
                            onChange={(e) => setSeriesCategory(e.target.value)}
                            aria-label={t('budget:fields.category')}
                            className="min-h-11 px-3 rounded-xl border border-border bg-surface-1 text-foreground text-base focus:outline-none focus:ring-2 focus:ring-primary/40 focus:border-primary transition"
                        >
                            <option value="">{t('budget:recurring.registry.allCategories')}</option>
                            {seriesCategories.map((c) => (
                                <option key={c} value={c}>{recurringCategoryLabel(c)}</option>
                            ))}
                        </select>
                        <button
                            type="button"
                            onClick={() => setShowEndedSeries((v) => !v)}
                            aria-pressed={showEndedSeries}
                            className={`min-h-11 px-3 rounded-xl border text-sm font-medium transition ${
                                showEndedSeries
                                    ? 'bg-card text-foreground border-primary shadow-sm'
                                    : 'bg-surface-1 text-muted-foreground border-border hover:text-foreground'
                            }`}
                        >
                            {t('budget:recurring.registry.showEnded')}
                        </button>
                    </div>

                    {seriesLoading && series.length === 0 ? (
                        <div className="rounded-card border border-dashed border-border p-6 text-center">
                            <p className="text-sm text-muted-foreground">{t('budget:loading')}</p>
                        </div>
                    ) : series.length === 0 ? (
                        <div className="rounded-card border border-dashed border-border p-6 text-center space-y-2">
                            <RefreshCw className="w-8 h-8 text-muted-foreground mx-auto opacity-40" />
                            <p className="text-sm font-medium text-foreground">{t('budget:recurring.registry.emptyTitle')}</p>
                            <p className="text-sm text-muted-foreground">{t('budget:recurring.registry.emptyText')}</p>
                            {canEdit && (
                                <button
                                    type="button"
                                    onClick={openNewTransaction}
                                    className="mt-1 inline-flex items-center gap-1.5 rounded-xl bg-primary-action px-4 py-2.5 text-sm font-medium text-primary-foreground active:scale-95 transition-transform"
                                >
                                    <Plus className="w-4 h-4" />
                                    {t('common:actions.add')}
                                </button>
                            )}
                        </div>
                    ) : visibleSeries.length === 0 ? (
                        <div className="rounded-card border border-dashed border-border p-6 text-center">
                            <p className="text-sm text-muted-foreground">{t('budget:recurring.registry.noMatch')}</p>
                        </div>
                    ) : (
                        <div className="space-y-2">
                            {visibleSeries.map((s) => {
                                const current = s.current_occurrence ?? null;
                                const flattened: RecurringTransaction = {
                                    ...s,
                                    occurrence_id: current?.occurrence_id,
                                    occurrence_date: current?.occurrence_date,
                                    is_pointed: current?.is_pointed ?? false,
                                    pointed_at: current?.pointed_at ?? null,
                                };
                                return (
                                    <RecurringCard
                                        key={s.id}
                                        r={flattened}
                                        currency={currency}
                                        canEdit={canEdit}
                                        categoryLabel={recurringCategoryLabel}
                                        categoryColor={categoryColor}
                                        onTogglePoint={handleTogglePoint}
                                        onEdit={openEditRecurring}
                                        onDelete={handleDeleteRecurring}
                                        nextOccurrence={s.next_occurrence}
                                        ended={seriesEnded(s)}
                                        endDate={s.recurrence_until ?? null}
                                    />
                                );
                            })}
                        </div>
                    )}
                </div>
            )}
            </div>

            <div role="tabpanel" id="budget-panel-kakeibo" aria-labelledby="budget-tab-kakeibo" hidden={mode !== 'kakeibo'}>
            {mode === 'kakeibo' && view === 'year' && (
                <div className="pt-3 xl:mx-auto xl:max-w-3xl">
                    <KakeiboAnnualView
                        year={currentYear}
                        canEdit={canEdit}
                        currency={currency}
                        categoryLabel={categoryLabel}
                    />
                </div>
            )}

            {mode === 'kakeibo' && view === 'month' && (
                <div className="pt-3 xl:mx-auto xl:max-w-3xl">
                    <KakeiboView
                        month={currentMonth}
                        year={currentYear}
                        canEdit={canEdit}
                        currency={currency}
                        categoryLabel={categoryLabel}
                        reloadKey={entries.length + recurring.length}
                    />
                </div>
            )}
            </div>

            {/* Shared add button (serves the Budget month view and the
                Récurrents tab): kept OUTSIDE the tabpanels because it belongs
                to two tabs; its condition is byte-identical to before. */}
            {((mode === 'budget' && !showAnnual) || mode === 'recurring') && canEdit && (
                // G1: px-4 retiré — le <main> du Layout padde déjà (FAB pleine largeur = 358px comme « Nouvelle tâche »)
                <div className="pt-4">
                    {/* F1: same Button component + format as Tasks' "Nouvelle tâche" */}
                    <Button
                        type="button"
                        // G1①: pleine largeur, centré — même style que « Nouvelle tâche »
                        className="w-full"
                        // E3: on the Budget tab the FAB opens the quick entry
                        // through the /budget?new=1 deep link; on Récurrents it
                        // keeps opening the full form (series creation).
                        onClick={() => (mode === 'budget' ? setSearchParams({ new: '1' }) : openNewTransaction())}
                    >
                        <Plus className="w-4 h-4 mr-2" />
                        {t('common:actions.add')}
                    </Button>
                </div>
            )}

            <div role="tabpanel" id="budget-panel-budget" aria-labelledby="budget-tab-budget" hidden={mode !== 'budget'}>
            {/* Annual view of the classic tab (feature 1 + 2 + 4) */}
            {showAnnual && (
                <AnnualBudgetView
                    year={currentYear}
                    currency={currency}
                    canEdit={canEdit}
                    categoryLabel={categoryLabel}
                    onDrillDown={handleExplorerDrillDown}
                />
            )}


            <div className="pt-4 [&>*]:mb-3 [&>*]:break-inside-avoid xl:columns-2 xl:gap-6" style={{ display: mode === 'budget' && !showAnnual ? undefined : 'none' }}>

                {/* Bannière lecture seule (enfant) — l'id sert de cible
                    aria-describedby aux contrôles désactivés. */}
                {!canEdit && (
                    <ReadOnlyBanner id="budget-readonly-note" text={t('budget:readOnly')} />
                )}

                {/* Alertes de plafond */}
                {limitAlerts.length > 0 && (
                    <div className="rounded-card bg-danger/10 border border-danger/20 p-3 space-y-1.5">
                        <div className="flex items-center gap-2">
                            <AlertTriangle className="w-4 h-4 text-danger flex-shrink-0" aria-hidden="true" />
                            {/* On the danger/10 tint the danger token is 4.03:1 (< 4.5):
                                light theme uses a darker local red (contrastRatio.test.ts). */}
                            <p className="text-sm font-medium text-[#b03a44] dark:text-danger">{t('budget:alerts.title')}</p>
                        </div>
                        {limitAlerts.map((l) => (
                            <p key={l.id} className="text-xs text-[#b03a44] dark:text-danger pl-6 tabular-nums">
                                {categoryLabel(l.category)} : {formatCurrency(l.spent, currency)} / {formatCurrency(l.monthly_limit, currency)}
                                {l.spent >= l.monthly_limit ? t('budget:alerts.over') : t('budget:alerts.warn')}
                            </p>
                        ))}
                    </div>
                )}


                {/* E2 hero: solde + prévision fusionnés en UNE carte (buildHero) */}
                <div className={`rounded-card p-5 ${hero.balancePositive ? 'bg-success/10' : 'bg-danger/10'}`}>
                    <div className="flex items-center gap-2 mb-1">
                        <Wallet className={`w-4 h-4 ${hero.balancePositive ? 'text-success' : 'text-danger'}`} />
                        <span className="text-sm font-medium text-muted-foreground">{t('budget:balance.current')}</span>
                    </div>
                    <p className={`text-4xl font-bold tracking-tight tabular-nums ${hero.balancePositive ? 'text-success-ink' : 'text-danger-ink'}`}>
                        {formatCurrency(hero.balance, currency)}
                    </p>
                    <p className="text-xs text-muted-foreground mt-1 tabular-nums">
                        {t('budget:balance.opening', {
                            amount: formatCurrency(hero.opening, currency),
                        })}
                    </p>
                    {hero.forecast !== null && (
                        <div className={`mt-3 flex items-center gap-2 rounded-input border px-3 py-2 ${hero.forecastPositive ? 'border-info/20 bg-info/5' : 'border-peach/20 bg-peach/5'}`}>
                            {/* text-lg bold = normal text (4.5:1): the peach token is
                                2.48:1 on its /5 tint — darker local peach in light theme
                                (contrastRatio.test.ts); dark keeps the token. */}
                            <Eye className={`w-4 h-4 shrink-0 ${hero.forecastPositive ? 'text-info' : 'text-[#9c5520] dark:text-peach'}`} aria-hidden="true" />
                            <span className="text-xs font-medium text-muted-foreground">{t('budget:forecast.title')}</span>
                            <span className={`ml-auto text-lg font-bold tabular-nums ${hero.forecastPositive ? 'text-info' : 'text-[#9c5520] dark:text-peach'}`}>
                                {formatCurrency(hero.forecast, currency)}
                            </span>
                        </div>
                    )}
                    {hero.forecast !== null && (
                        <p className="text-xs text-muted-foreground mt-1 tabular-nums">
                            {t('budget:forecast.subtitle', {
                                income: formatCurrency(hero.upcomingIncome, currency),
                                expenses: formatCurrency(hero.upcomingExpenses, currency),
                            })}
                        </p>
                    )}
                    <p className="text-xs text-muted-foreground mt-1 tabular-nums">
                        {t('budget:balance.pointed', { count: pointedCount })}
                        {' '}· {t('budget:balance.expenses', { count: expenses.length })}
                    </p>
                </div>

                    {/* Répartition par catégorie */}
                    <ChartCard
                        title={t('budget:charts.expensesByCategory')}
                        subtitle={format(new Date(currentYear, currentMonth - 1), 'MMMM yyyy', { locale: dateLocale() })}
                    >
                        {stats && stats.byCategory.length > 0 ? (
                            <>
                                {/* role="img" + aria-label: the SVG is announced as one
                                    image; the sr-only table below carries every value. */}
                                <div
                                    role="img"
                                    aria-label={t('budget:charts.pieAriaLabel', {
                                        month: format(new Date(currentYear, currentMonth - 1), 'MMMM yyyy', { locale: dateLocale() }),
                                        categories: stats.byCategory.length,
                                    })}
                                >
                                    {/* The Recharts sectors carry a hardcoded role="img"
                                        without any accessible name (axe svg-img-alt): the
                                        whole SVG is hidden from the AT tree — the container
                                        label above and the sr-only table below carry the
                                        alternative (pointer tooltips are unaffected).
                                        rootTabIndex=-1 removes the pie root's default tab
                                        stop (rootTabIndex defaults to 0) so the hidden
                                        subtree contains no tabbable element, which axe
                                        aria-hidden-focus would otherwise flag. Verified
                                        with axe-core 4.14 on the exact DOM. */}
                                    <div aria-hidden="true">
                                        <ResponsiveContainer width="100%" height={240}>
                                            <PieChart>
                                                <Pie
                                                    data={stats.byCategory}
                                                    dataKey="category_total"
                                                    nameKey="category"
                                                    cx="50%"
                                                    cy="50%"
                                                    outerRadius={80}
                                                    label={(e: any) => categoryLabel(e.category)}
                                                    rootTabIndex={-1}
                                                    isAnimationActive={!reducedMotion}
                                                >
                                                    {stats.byCategory.map((stat) => (
                                                        <Cell key={stat.category} fill={categoryColor(stat.category)} />
                                                    ))}
                                                </Pie>
                                                <Tooltip formatter={(v: number) => formatCurrency(v, currency)} />
                                            </PieChart>
                                        </ResponsiveContainer>
                                    </div>
                                </div>
                                {/* Screen-reader alternative: every slice as a table row. */}
                                <table className="sr-only">
                                    <caption>{t('budget:charts.expensesByCategory')}</caption>
                                    <thead>
                                        <tr>
                                            <th scope="col">{t('budget:fields.category')}</th>
                                            <th scope="col">{t('budget:charts.amountColumn')}</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {stats.byCategory.map((stat) => (
                                            <tr key={stat.category}>
                                                <th scope="row">{categoryLabel(stat.category)}</th>
                                                <td>{formatCurrency(toNumber(stat.category_total), currency)}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </>
                        ) : (
                            <p className="text-sm text-muted-foreground text-center py-8">{t('budget:charts.noExpenses')}</p>
                        )}
                    </ChartCard>

                    {/* Évolution mensuelle */}
                    <ChartCard title={t('budget:charts.yearEvolution')} subtitle={`${currentYear}`}>
                        <div
                            role="img"
                            aria-label={t('budget:charts.barAriaLabel', { year: currentYear })}
                        >
                            <ResponsiveContainer width="100%" height={240}>
                                <BarChart data={monthlyChartRows}>
                                    <XAxis dataKey="month" tick={{ fontSize: 11 }} interval="preserveStartEnd" minTickGap={24} />
                                    <YAxis tick={{ fontSize: 11 }} width={40} />
                                    <Tooltip formatter={(v: number) => formatCurrency(v, currency)} />
                                    <Legend wrapperStyle={{ fontSize: 12 }} formatter={renderLegendText} />
                                    <Bar dataKey="income" name={t('budget:charts.income')} fill={CHART_INCOME} radius={[4, 4, 0, 0]} isAnimationActive={!reducedMotion} />
                                    <Bar dataKey="expenses" name={t('budget:charts.expenses')} fill={CHART_EXPENSES} radius={[4, 4, 0, 0]} isAnimationActive={!reducedMotion} />
                                </BarChart>
                            </ResponsiveContainer>
                        </div>
                        {/* Screen-reader alternative: every month as a table row. */}
                        <table className="sr-only">
                            <caption>{t('budget:charts.yearEvolution')}</caption>
                            <thead>
                                <tr>
                                    <th scope="col">{t('budget:charts.monthColumn')}</th>
                                    <th scope="col">{t('budget:charts.income')}</th>
                                    <th scope="col">{t('budget:charts.expenses')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {monthlyChartRows.map((row) => (
                                    <tr key={row.month}>
                                        <th scope="row">{row.month}</th>
                                        <td>{formatCurrency(row.income, currency)}</td>
                                        <td>{formatCurrency(row.expenses, currency)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </ChartCard>

                    {/* Plafonds par catégorie */}
                    <ChartCard
                        title={t('budget:limits.title')}
                        subtitle={t('budget:limits.subtitle')}
                        action={canEdit ? (
                            <button
                                onClick={() => openLimitSheet()}
                                // min-h-11: 44 px touch target; -my-2 keeps the header density.
                                className="-my-2 flex min-h-11 shrink-0 items-center gap-1 whitespace-nowrap text-sm font-medium text-primary-ink transition-transform active:scale-95"
                            >
                                <Plus className="h-4 w-4 shrink-0" aria-hidden="true" /> {t('budget:limits.define')}
                            </button>
                        ) : undefined}
                    >
                        {limits.length === 0 ? (
                            <p className="text-sm text-muted-foreground text-center py-6">
                                {t('budget:limits.none')}
                            </p>
                        ) : (
                            <div className="space-y-3">
                                {limits.map((l) => {
                                    const spent = spentByCategory[l.category] || 0;
                                    const ratio = l.monthly_limit > 0 ? Math.min(spent / l.monthly_limit, 1) : 0;
                                    const over = spent >= l.monthly_limit && l.monthly_limit > 0;
                                    const warn = ratio >= 0.8 && !over;
                                    return (
                                        <button
                                            key={l.id}
                                            onClick={() => canEdit && openLimitSheet(l.category)}
                                            className="w-full text-left"
                                            disabled={!canEdit}
                                            // Disabled for a child: point at the visible
                                            // read-only explanation instead of a bare dead control.
                                            aria-describedby={!canEdit ? 'budget-readonly-note' : undefined}
                                        >
                                            <div className="flex items-center justify-between text-sm mb-1">
                                                <span className="font-medium">{categoryLabel(l.category)}</span>
                                                {/* warn: the warning token is 2.50:1 on card —
                                                    darker local amber in light theme. */}
                                                <span className={`tabular-nums ${over ? 'text-danger-ink font-semibold' : warn ? 'text-[#7a5c14] dark:text-warning' : 'text-muted-foreground'}`}>
                                                    {formatCurrency(spent, currency)} / {formatCurrency(l.monthly_limit, currency)}
                                                </span>
                                            </div>
                                            <div className="h-2 rounded-full bg-surface-2 overflow-hidden">
                                                {/* Graphical object (3:1 vs track): the warning
                                                    token was 2.16:1 — local amber #b45309 (4.17:1). */}
                                                <div
                                                    className={`h-full rounded-full transition-all ${over ? 'bg-danger/100' : warn ? 'bg-[#b45309]' : 'bg-success/100'}`}
                                                    style={{ width: `${ratio * 100}%` }}
                                                />
                                            </div>
                                        </button>
                                    );
                                })}
                            </div>
                    )}
                </ChartCard>

                {/* Dépenses ponctuelles */}
                <section>
                    <div className="flex items-center justify-between mb-2 mt-4">
                        <div className="flex items-center gap-2">
                            <TrendingDown className="w-4 h-4 text-danger" aria-hidden="true" />
                            <h2 className="font-semibold text-base">{t('budget:sections.expenses')}</h2>
                            {expenses.length > 0 && (
                                // text-xs on the danger/10 tint: token was 4.03:1 — darker local red.
                                <span className="text-xs bg-danger/10 text-[#b03a44] dark:text-danger px-2 py-0.5 rounded-full font-medium tabular-nums">
                                    -{formatCurrency(expenses.reduce((s, e) => s + e.amount, 0), currency)}
                                </span>
                            )}
                        </div>
                    </div>

                    {expenses.length === 0 ? (
                        <div className="rounded-card border border-dashed border-border p-5 text-center">
                            <p className="text-sm text-muted-foreground">{t('budget:empty.expenses')}</p>
                        </div>
                    ) : (
                        <div className="space-y-2">
                            {expenses.map((entry) => (
                                <EntryRow
                                    key={entry.id}
                                    entry={entry}
                                    currency={currency}
                                    canEdit={canEdit}
                                    onEdit={openEditEntry}
                                    onDelete={handleDeleteEntry}
                                />
                            ))}
                        </div>
                    )}
                </section>

                {/* Revenus */}
                <section>
                    <div className="flex items-center justify-between mb-2 mt-4">
                        <div className="flex items-center gap-2">
                            <TrendingUp className="w-4 h-4 text-success" aria-hidden="true" />
                            <h2 className="font-semibold text-base">{t('budget:sections.income')}</h2>
                            {incomes.length > 0 && (
                                // text-xs on the success/10 tint: token was 3.53:1 — darker local green.
                                <span className="text-xs bg-success/10 text-[#3d7049] dark:text-success px-2 py-0.5 rounded-full font-medium tabular-nums">
                                    +{formatCurrency(incomes.reduce((s, e) => s + e.amount, 0), currency)}
                                </span>
                            )}
                        </div>
                    </div>

                    {incomes.length === 0 ? (
                        <div className="rounded-card border border-dashed border-border p-5 text-center">
                            <p className="text-sm text-muted-foreground">{t('budget:empty.income')}</p>
                        </div>
                    ) : (
                        <div className="space-y-2">
                            {incomes.map((entry) => (
                                <EntryRow
                                    key={entry.id}
                                    entry={entry}
                                    currency={currency}
                                    canEdit={canEdit}
                                    onEdit={openEditEntry}
                                    onDelete={handleDeleteEntry}
                                />
                            ))}
                        </div>
                    )}
                </section>

            </div>
            </div>

            {/* Unified Budget entry sheet */}
            <Sheet
                open={sheetTransaction}
                dismissible={false}
                focusRef={amountInputRef}
                onClose={() => setSheetTransaction(false)}
                title={
                    editingRecurring || editingEntry
                        ? t('budget:sheets.edit')
                        : t('budget:sheets.new')
                }
            >
                <form onSubmit={handleSaveTransaction} className="space-y-4">
                    {formError && (
                        <div className="rounded-xl bg-danger/10 border border-danger/20 px-3 py-2 text-sm text-[#b03a44] dark:text-danger">
                            {formError}
                        </div>
                    )}

                    <div>
                        <label htmlFor="tx-amount" className="block text-sm font-medium text-foreground mb-1">
                            {t('budget:fields.amount', { currency })}
                        </label>
                        <input
                            id="tx-amount"
                            ref={amountInputRef}
                            type="text"
                            inputMode="decimal"
                            autoComplete="off"
                            value={transactionForm.amount}
                            onChange={(e) => setTransactionForm((f) => ({ ...f, amount: e.target.value }))}
                            placeholder="0.00"
                            required
                            className="w-full px-3 py-2.5 rounded-xl border border-border bg-surface-1 text-foreground text-2xl font-semibold focus:outline-none focus:ring-2 focus:ring-primary/40 focus:border-primary transition"
                        />
                    </div>

                    <CategorySelect
                        value={transactionForm.category}
                        onChange={(v) => setTransactionForm((f) => ({ ...f, category: v }))}
                    />

                    <Field
                        label={
                            transactionForm.recurrence_frequency === 'none'
                                ? t('budget:fields.date')
                                : t('budget:fields.startDate')
                        }
                        type="date"
                        value={transactionForm.date}
                        onChange={(v) => setTransactionForm((f) => ({ ...f, date: v }))}
                        required
                    />

                    <div>
                        {/* Group label for the expense/income toggle: a <label> with no
                            control is an orphan label — use a labelled group instead. */}
                        <span id="tx-type-label" className="block text-sm font-medium text-foreground mb-1">
                            {t('budget:fields.type')}
                        </span>
                        <div className="flex rounded-xl overflow-hidden border border-border" role="group" aria-labelledby="tx-type-label">
                            <button
                                type="button"
                                onClick={() => setTransactionForm((f) => ({ ...f, is_expense: true }))}
                                aria-pressed={transactionForm.is_expense}
                                className={`flex-1 min-h-11 py-2.5 text-sm font-medium transition-colors ${
                                    transactionForm.is_expense
                                        // white on the danger token: 4.81:1 light (ok) but
                                        // 2.9:1 on the dark token — dark text in dark theme.
                                        ? 'bg-danger/100 text-white dark:text-[#18181a]'
                                        : 'bg-surface-1 text-muted-foreground'
                                }`}
                            >
                                {t('budget:toggle.expense')}
                            </button>
                            <button
                                type="button"
                                onClick={() => setTransactionForm((f) => ({ ...f, is_expense: false }))}
                                aria-pressed={!transactionForm.is_expense}
                                className={`flex-1 min-h-11 py-2.5 text-sm font-medium transition-colors ${
                                    !transactionForm.is_expense
                                        // white on the success token was 4.11:1 (< 4.5):
                                        // darker local green in light, dark text on the
                                        // light dark-theme token (contrastRatio.test.ts).
                                        ? 'bg-[#3d7049] text-white dark:bg-success dark:text-[#18181a]'
                                        : 'bg-surface-1 text-muted-foreground'
                                }`}
                            >
                                {t('budget:toggle.income')}
                            </button>
                        </div>
                    </div>

                    <div className="flex gap-3 pt-2">
                        <button
                            type="button"
                            onClick={() => setSheetTransaction(false)}
                            className="flex-1 min-h-11 py-3 rounded-xl border border-border text-foreground font-medium active:scale-95 transition-transform"
                        >
                            {t('common:actions.cancel')}
                        </button>
                        <button
                            type="submit"
                            className="flex-1 min-h-11 py-3 rounded-xl bg-primary-action text-primary-foreground font-medium active:scale-95 transition-transform"
                        >
                            {editingRecurring || editingEntry
                                ? t('common:actions.save')
                                : t('common:actions.add')}
                        </button>
                    </div>
                    {/* Secondaires : sobres et directement visibles (finding 1),
                        jamais derrière une double révélation */}
                    <div className="space-y-4 rounded-xl border border-border bg-surface-2/40 p-3">
                        <p className="text-micro font-medium uppercase tracking-wide text-muted-foreground">
                            {t('budget:sheets.secondary')}
                        </p>
                <Field
                    label={t('budget:fields.description')}
                    value={transactionForm.description}
                    onChange={(v) => setTransactionForm((f) => ({ ...f, description: v }))}
                    placeholder={t('budget:fields.descriptionPlaceholder')}
                />

                {/* Feature 13: prefill from a Paperless document (one-time entries
                    only; hidden when the server has no Paperless configured) */}
                {!editingRecurring && paperlessAvailable && (
                    <div className="flex flex-wrap items-center gap-2">
                        <button
                            type="button"
                            onClick={() => setSheetPaperless(true)}
                            className="flex min-h-11 items-center gap-1.5 rounded-xl border border-primary/40 bg-primary/10 px-3 py-2 text-sm font-medium text-primary-ink active:scale-95 transition-transform"
                        >
                            <FileText className="h-4 w-4" />
                            {t('budget:paperless.fromPaperless')}
                        </button>
                        {transactionForm.paperless_document_id !== null && (
                            <span className="flex items-center gap-1 rounded-full bg-surface-2 px-2 py-1 text-xs text-foreground">
                                <FileText className="h-3 w-3 shrink-0 text-primary" />
                                <span className="max-w-[10rem] truncate">
                                    {paperlessTitle || `#${transactionForm.paperless_document_id}`}
                                </span>
                                <button
                                    type="button"
                                    aria-label={t('budget:paperless.unlink')}
                                    title={t('budget:paperless.unlink')}
                                    onClick={() => {
                                        setTransactionForm((f) => ({ ...f, paperless_document_id: null }));
                                        setPaperlessTitle('');
                                    }}
                                    className="-m-3.5 flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-danger/10"
                                >
                                    <X className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
                                </button>
                            </span>
                        )}
                    </div>
                )}

                <div>
                    <label htmlFor="tx-repeat" className="block text-sm font-medium text-foreground mb-1">
                        {t('budget:fields.repeat')}
                    </label>
                    <select
                        id="tx-repeat"
                        value={transactionForm.recurrence_frequency}
                        onChange={(e) => setTransactionForm((f) => ({
                            ...f,
                            recurrence_frequency: e.target.value as typeof f.recurrence_frequency,
                        }))}
                        className="w-full px-3 py-2.5 rounded-xl border border-border bg-surface-1 text-foreground text-base
                                   focus:outline-none focus:ring-2 focus:ring-primary/40 focus:border-primary transition"
                    >
                        {!editingRecurring && (
                            <option value="none">{t('budget:recurring.frequency.none')}</option>
                        )}
                        {!editingEntry && (
                            <>
                                <option value="daily">{t('budget:recurring.frequency.daily')}</option>
                                <option value="weekly">{t('budget:recurring.frequency.weekly')}</option>
                                <option value="monthly">{t('budget:recurring.frequency.monthly')}</option>
                                <option value="yearly">{t('budget:recurring.frequency.yearly')}</option>
                            </>
                        )}
                    </select>
                </div>

                {transactionForm.recurrence_frequency !== 'none' && (
                    <>
                        <div>
                            <label htmlFor="tx-interval" className="block text-sm font-medium text-foreground mb-1">
                                {t('budget:fields.every')}
                            </label>
                            <div className="flex items-center gap-3">
                                <input
                                    id="tx-interval"
                                    type="number"
                                    value={transactionForm.recurrence_interval}
                                    onChange={(e) => setTransactionForm((f) => ({
                                        ...f,
                                        recurrence_interval: e.target.value,
                                    }))}
                                    min="1"
                                    max="365"
                                    step="1"
                                    required
                                    className="w-24 px-3 py-2.5 rounded-xl border border-border bg-surface-1 text-foreground text-base
                                               focus:outline-none focus:ring-2 focus:ring-primary/40 focus:border-primary transition"
                                />
                                <span className="text-sm text-muted-foreground">
                                    {t(`budget:recurring.units.${transactionForm.recurrence_frequency}`, {
                                        count: parseInt(transactionForm.recurrence_interval, 10) || 1,
                                    })}
                                </span>
                            </div>
                        </div>

                        <Field
                            label={t('budget:fields.repeatUntil')}
                            type="date"
                            value={transactionForm.recurrence_until}
                            onChange={(v) => setTransactionForm((f) => ({
                                ...f,
                                recurrence_until: v,
                            }))}
                            min={transactionForm.date}
                        />
                    </>
                )}

                <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-border bg-surface-2/40 p-3">
                    <input
                        type="checkbox"
                        checked={transactionAddToCalendar}
                        onChange={(e) => setTransactionAddToCalendar(e.target.checked)}
                        className="mt-0.5 h-4 w-4 rounded border-border text-primary focus:ring-primary"
                    />
                    <span>
                        <span className="block text-sm font-medium">
                            {t('budget:fields.addToCalendar')}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                            {t('budget:fields.addToCalendarHint')}
                        </span>
                    </span>
                </label>

                {/* Rappels de la série récurrente (feature 3) : les deux
                    mécanismes coexistent — A = rappels de l'événement de
                    calendrier lié (case ci-dessus), B = rappel budget J-X. */}
                {transactionForm.recurrence_frequency !== 'none' && (
                    <div className="space-y-3 rounded-xl border border-border bg-surface-2/40 p-3">
                        <p className="text-sm font-medium">{t('budget:reminders.title')}</p>
                        {editingRecurring?.linked_calendar_event_id && (
                            <p className="text-xs text-muted-foreground">
                                {t('budget:reminders.calendarLinked')}{' '}
                                <button
                                    type="button"
                                    onClick={() => { setSheetTransaction(false); navigate('/calendar'); }}
                                    className="text-primary-ink underline"
                                >
                                    {t('budget:reminders.calendarLink')}
                                </button>
                            </p>
                        )}
                        <Field
                            label={t('budget:reminders.budgetLabel')}
                            type="number"
                            value={reminderDays}
                            onChange={setReminderDays}
                            placeholder={t('budget:reminders.budgetPlaceholder')}
                            min="0"
                            max="365"
                            step="1"
                        />
                        <p className="text-xs text-muted-foreground">{t('budget:reminders.budgetHint')}</p>
                    </div>
                )}

                    </div>
                </form>
            </Sheet>

            {/* Sheet : sélection d'un document Paperless (feature 13) */}
            <Sheet
                open={sheetPaperless}
                onClose={() => setSheetPaperless(false)}
                title={t('budget:paperless.sheetTitle')}
            >
                <PaperlessPicker onSelect={handlePaperlessSelect} />
            </Sheet>

            {/* Sheet : plafond de catégorie */}
            <Sheet
                open={sheetLimit}
                dismissible={false}
                onClose={() => setSheetLimit(false)}
                title={t('budget:sheets.limit')}
            >
                <form onSubmit={handleSaveLimit} className="space-y-4">
                    {formError && (
                        <div className="rounded-xl bg-danger/10 border border-danger/20 px-3 py-2 text-sm text-[#b03a44] dark:text-danger">
                            {formError}
                        </div>
                    )}
                    <CategorySelect
                        value={limitForm.category}
                        onChange={(v) => setLimitForm((f) => ({ ...f, category: v }))}
                    />
                    <Field
                        label={t('budget:fields.limit', { currency })}
                        type="number"
                        value={limitForm.monthly_limit}
                        onChange={(v) => setLimitForm((f) => ({ ...f, monthly_limit: v }))}
                        placeholder="0.00"
                        step="0.01"
                        min="0"
                        required
                    />
                    <p className="text-xs text-muted-foreground">
                        {t('budget:fields.limitHint')}
                    </p>
                    <div className="flex gap-3 pt-2">
                        <button
                            type="button"
                            onClick={() => setSheetLimit(false)}
                            className="flex-1 min-h-11 py-3 rounded-xl border border-border text-foreground font-medium active:scale-95 transition-transform"
                        >
                            {t('common:actions.cancel')}
                        </button>
                        <button
                            type="submit"
                            className="flex-1 min-h-11 py-3 rounded-xl bg-primary-action text-primary-foreground font-medium active:scale-95 transition-transform"
                        >
                            {t('common:actions.save')}
                        </button>
                    </div>
                </form>
            </Sheet>

        </div>
    );
};

// ─── Entry Row ────────────────────────────────────────────────────────────────

const EntryRow: React.FC<{
    entry: BudgetEntry;
    currency: string;
    canEdit?: boolean;
    onEdit: (e: BudgetEntry) => void;
    onDelete: (id: string) => void;
}> = ({ entry, currency, canEdit = true, onEdit, onDelete }) => {
    const { t } = useTranslation('budget');
    const categoryLabel = (v: string) => t(`categories.${v}`, { defaultValue: v });
    // parseISO treats date-only strings ("yyyy-MM-dd") as local midnight,
    // avoiding the previous-day shift that new Date() (UTC midnight) causes.
    const dateStr = format(parseISO(entry.date), 'dd MMM', { locale: dateLocale() });
    return (
        <div className="flex items-center gap-3 bg-surface-1 border border-border rounded-card p-3.5 shadow-sm">
            <div className="flex-1 min-w-0">
                <p className="font-medium text-base truncate">
                    {entry.description || categoryLabel(entry.category)}
                </p>
                {/* On a narrow phone the date goes under the category, both whole. */}
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2">
                    {entry.description && (
                        <>
                            <span className="whitespace-nowrap text-xs text-muted-foreground">{categoryLabel(entry.category)}</span>
                            <span className="text-xs text-muted-foreground">·</span>
                        </>
                    )}
                    <span className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">{dateStr}</span>
                </div>
            </div>
            {/* text-base bold = normal text (4.5:1). Income: the success token is 3.94:1
                on card — darker local green in light theme. Expense: the danger
                token is only 4.31:1 on the page background (bg-surface-1 generates
                no CSS rule, so the row shows --background) — the danger-ink token
                passes in both themes (contrastRatio.test.ts). */}
            <span className={`text-base font-bold flex-shrink-0 tabular-nums ${entry.is_expense ? 'text-danger-ink' : 'text-[#3d7049] dark:text-success'}`}>
                {entry.is_expense ? '-' : '+'}{formatCurrency(entry.amount, currency)}
            </span>
            {/* Feature 13: 📄 badge on Paperless-linked entries — opens the
                document (URL stored server-side) in a new tab */}
            {entry.paperless_url && (
                <a
                    href={entry.paperless_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={t('budget:paperless.openDocument')}
                    aria-label={t('budget:paperless.openDocument')}
                    // Real 44 px target (min-h-11/min-w-11); -m-2.5 keeps the
                    // row density instead of growing the badge visually.
                    className="-m-2.5 flex min-h-11 min-w-11 flex-shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary transition-colors hover:bg-primary/20"
                >
                    <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                </a>
            )}
            {/* F3: edit/delete franchement espacés (donnée financière) ;
                min-h-11/min-w-11 = vraie cible 44 px, -m-3 garde la densité */}
            {canEdit && (
                <div className="flex items-center gap-3 flex-shrink-0 border-l border-border pl-3 ml-1">
                    <button
                        onClick={() => onEdit(entry)}
                        aria-label={t('common:actions.edit')}
                        className="-m-3 flex min-h-11 min-w-11 items-center justify-center rounded-lg hover:bg-surface-2 transition-colors"
                    >
                        <Edit2 className="w-3.5 h-3.5 text-muted-foreground" aria-hidden="true" />
                    </button>
                    <button
                        onClick={() => onDelete(entry.id)}
                        aria-label={t('common:actions.delete')}
                        className="-m-3 flex min-h-11 min-w-11 items-center justify-center rounded-lg hover:bg-danger/10 transition-colors"
                    >
                        {/* text-danger/60 composited to 2.44:1 — full token (4.61:1). */}
                        <Trash2 className="w-3.5 h-3.5 text-danger" aria-hidden="true" />
                    </button>
                </div>
            )}
        </div>
    );
};

export default Budget;
