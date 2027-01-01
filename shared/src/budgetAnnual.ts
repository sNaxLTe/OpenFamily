// Wire DTOs of the annual-budget endpoints (fork branch feature/annual-budget,
// features 1, 2, 4, 10 and 11). These interfaces describe what the handlers of
// server/src/routes/budget.ts actually serialize over JSON: they are the
// contract the client codes against, so a field is required only when the
// handler always sends it.
//
// Conventions:
// - Dates are STRINGS on the wire: 'YYYY-MM-DD' for DATE-only values, ISO
//   timestamps for TIMESTAMP columns. (Unlike the Date-typed entity
//   interfaces of types.ts, which describe in-memory entities.)
// - Amounts are numbers: the server normalizes DECIMAL columns through
//   toNumber before serializing.
// - A field an older server — or the in-browser demo mock — may not send
//   stays optional, so the fork client keeps working when rolled back onto
//   the official 1.9.0 images.

/** Recurrence frequency of a recurring series, normalized server-side. */
export type RecurringFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly';

/** One month row of GET /api/budget/statistics/monthly?year=YYYY. */
export interface MonthlyStat {
    month: number; // 1-12
    totalExpenses: number;
    totalIncome: number;
    /** Sent by current servers; absent on older servers and the demo mock. */
    recurringExpenses?: number;
    /** Sent by current servers; absent on older servers and the demo mock. */
    recurringIncome?: number;
    balance: number;
}

/** One budget entry as serialized by GET/POST/PUT /api/budget/entries. */
export interface BudgetEntryWire {
    id: string;
    user_id?: string;
    /** Raw stored category, including legacy values outside the canonical list. */
    category: string;
    amount: number;
    description?: string | null;
    /** 'YYYY-MM-DD' on the wire, not a JavaScript Date. */
    date: string;
    is_expense: boolean;
    assigned_to?: string | null;
    linked_calendar_event_id?: string | null;
    paperless_document_id?: number | null;
    paperless_url?: string | null;
    created_at?: string;
    updated_at?: string;
}

/** One row of GET /api/budget/limits (monthly, annual or unfiltered). */
export interface BudgetLimitWire {
    id: string;
    user_id?: string;
    category: string;
    monthly_limit: number;
    month: number | null;
    year: number;
    created_at?: string;
    updated_at?: string;
}

export interface BudgetCategoryStatWire {
    category: string;
    category_total: number;
}

/** GET /api/budget/statistics?month=M&year=Y (historical month shape). */
export interface BudgetStatisticsWire {
    totalExpenses: number;
    totalIncome: number;
    balance: number;
    byCategory: BudgetCategoryStatWire[];
}

/** GET /api/budget/forecast?month=M&year=Y (historical month shape). */
export interface ForecastMonthMode {
    openingBalance: number;
    oneTimeIncome: number;
    oneTimeExpenses: number;
    dueRecurringIncome: number;
    dueRecurringExpenses: number;
    upcomingRecurringIncome: number;
    upcomingRecurringExpenses: number;
    currentBalance: number;
    forecastBalance: number;
}

/** GET /api/budget/statistics/annual?year=YYYY (feature 1, read-only). */
export interface AnnualStats {
    year: number;
    totalIncome: number;
    totalExpenses: number;
    balance: number;
    savingsRate: number;
    monthlyAverage: number;
    bestMonth: { month: number; balance: number } | null;
    worstMonth: { month: number; balance: number } | null;
    previousYear: { totalIncome: number; totalExpenses: number; balance: number };
}

/**
 * One virtual occurrence of GET /api/budget/recurring/schedule
 * (feature 2, read-only): a recurring_expenses series row normalized by the
 * server, plus the occurrence fields added by expandRecurringTransactions.
 * Occurrences are never materialized in base.
 */
export interface ScheduleOccurrence {
    /** Id of the series this occurrence belongs to (= id). */
    series_id: string;
    /** `${series_id}:${occurrence_date}` — stable React key per occurrence. */
    occurrence_id: string;
    /** 'YYYY-MM-DD'. */
    occurrence_date: string;
    /** Series id (same value as series_id). */
    id: string;
    user_id: string;
    label: string;
    amount: number;
    /** Raw stored category: never trimmed or normalized, legacy values included. */
    category: string;
    debit_day: number;
    is_active: boolean;
    is_expense: boolean;
    /** Always false on this endpoint (the pointing logs are not joined). */
    is_pointed: boolean;
    /** 'YYYY-MM-DD', null only if the series row has no start_date. */
    start_date: string | null;
    recurrence_frequency: RecurringFrequency;
    recurrence_interval: number;
    /** 'YYYY-MM-DD', null when the series has no end date. */
    recurrence_until: string | null;
    /** Budget reminder « J-X jours » (feature 3), null when unset. */
    reminder_days: number | null;
    /** Id of the linked all-day calendar event, null when unlinked. */
    linked_calendar_event_id: string | null;
    /** ISO timestamp. */
    created_at: string;
    /** ISO timestamp. */
    updated_at: string;
}

/**
 * One row of GET /api/budget/limits/annual (feature 4): a budget_limits row
 * whose month is NULL (migration annual/0002). monthly_limit holds the ANNUAL
 * amount on these rows — the column name is historical.
 */
export interface AnnualLimit {
    id: string;
    user_id: string;
    /** Raw stored category (VARCHAR(50)): legacy values outside the canonical list exist. */
    category: string;
    monthly_limit: number;
    /** Always null on this endpoint; number | null mirrors the shared mapper. */
    month: number | null;
    year: number;
    /** ISO timestamp. */
    created_at: string;
    /** ISO timestamp. */
    updated_at: string;
}

/** One projected month of GET /api/budget/forecast?months=N (feature 11). */
export interface ForecastMonth {
    /** 'YYYY-MM'. */
    month: string;
    recurring_expenses: number;
    recurring_income: number;
    /** Estimated one-off expenses (monthly average over the variable window). */
    estimated_variable: number;
    /** Estimated one-off income (monthly average over the variable window). */
    estimated_variable_income: number;
    projected_expenses: number;
    projected_income: number;
    monthly_balance: number;
    cumulative_balance: number;
}

/**
 * GET /api/budget/forecast?months=N&variable_months=M&as_of=YYYY-MM-DD
 * (feature 11, read-only, zero migration). The projection mode triggers on
 * the presence of the months param; without it the route keeps its historical
 * month mode, which is a different response shape.
 */
export interface ForecastData {
    /** ISO timestamp of the computation. */
    generated_at: string;
    /** 'YYYY-MM-DD' — the client's local today, sent as as_of. */
    as_of: string;
    /** Number of projected months (1-24). */
    horizon: number;
    /** Length of the one-off averaging window (0-36, 0 = recurring only). */
    variable_months: number;
    /** Realized balance through the end of the as_of month. */
    opening_balance: number;
    months: ForecastMonth[];
    assumptions: {
        base: string;
        variable_window_months: number;
        no_double_count: string;
    };
}

/** Range preset of GET /api/budget/report (feature 10). */
export type ReportRangePreset = 'this_year' | 'last_year' | 'last_12_months' | 'custom';
/** Report type of GET /api/budget/report (feature 10). */
export type ReportType = 'expenses' | 'income' | 'net';
/** Split dimension of GET /api/budget/report (feature 10). */
export type ReportSplit = 'month' | 'category' | 'member';

/** One category share inside a report row (signed, fork-additive). */
export interface ReportCategoryTotal {
    category: string;
    total: number;
}

/** One row of GET /api/budget/report (feature 10, read-only). */
export interface ReportRow {
    /** Bucket key: 'YYYY-MM' (month), raw category, member id, or null (unassigned). */
    key: string | null;
    /** Human label; null for the unassigned member bucket. */
    label: string | null;
    total: number;
    count: number;
    /** total / count, 0 when count is 0. */
    average: number;
    /** Signed recurring part of total (0 when include_recurring=false). */
    recurring_total: number;
    /** Fork-additive; absent when paired with an older server. */
    categories?: ReportCategoryTotal[];
}

/** GET /api/budget/report (feature 10, read-only, zero migration). */
export interface ReportData {
    range: { preset: ReportRangePreset; start_date: string; end_date: string };
    params: {
        type: ReportType;
        split: ReportSplit;
        include_recurring: boolean;
        categories: string[];
        members: string[];
    };
    summary: { total: number; count: number; average: number; recurring_total: number };
    rows: ReportRow[];
}
