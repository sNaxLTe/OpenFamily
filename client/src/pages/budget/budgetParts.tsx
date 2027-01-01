import React, { useId } from 'react';
import { Calendar, Check, Edit2, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useCategories } from '../../hooks/useCategories';
import { formatCurrency } from '../../lib/utils';
import { intlLocale } from '../../i18n/format';

// One recurring series (or one of its occurrences in the month view). The
// registry mode of GET /api/budget/recurring adds next_occurrence /
// annual_committed / current_occurrence on top of the plain series fields.
export interface RecurringTransaction {
    id: string;
    series_id?: string;
    occurrence_id?: string;
    occurrence_date?: string;
    label: string;
    amount: number;
    category: string;
    debit_day: number;
    start_date: string;
    recurrence_frequency: 'daily' | 'weekly' | 'monthly' | 'yearly';
    recurrence_interval: number;
    recurrence_until?: string | null;
    is_active: boolean;
    is_expense: boolean;
    is_pointed: boolean;
    pointed_at?: string | null;
    linked_calendar_event_id?: string | null;
    reminder_days?: number | null;
    next_occurrence?: string | null;
    annual_committed?: number;
    current_occurrence?: {
        occurrence_id: string;
        occurrence_date: string;
        is_pointed: boolean;
        pointed_at?: string | null;
    } | null;
}

// Form building blocks shared by the Budget page and its annual view, so both
// render exactly the same sheets, fields and category pickers.
//
// The bottom sheet is the common Radix-based component (focus trap, scroll
// lock, focus restoration, history-aware back, overlay presence for the Layout
// shell). Re-exported here so the Budget module keeps its single import point;
// the props are unchanged: open / onClose / title / children / dismissible /
// focusRef.
export { Sheet } from '../../components/ui/Sheet';

export const Field: React.FC<{
    label: string;
    type?: string;
    value: string;
    onChange: (v: string) => void;
    placeholder?: string;
    required?: boolean;
    min?: string;
    max?: string;
    step?: string;
    /** Forwarded to the <input> (e.g. focus the amount at sheet opening). */
    inputRef?: React.Ref<HTMLInputElement>;
    inputMode?: 'decimal' | 'numeric' | 'text';
}> = ({ label, type = 'text', value, onChange, placeholder, required, min, max, step, inputRef, inputMode }) => {
    // useId associates the label with the input (htmlFor/id) without changing
    // the component's API — no id prop to thread through every caller.
    const inputId = useId();
    return (
        <div>
            <label htmlFor={inputId} className="block text-sm font-medium text-foreground mb-1">{label}</label>
            <input
                id={inputId}
                ref={inputRef}
                type={type}
                inputMode={inputMode}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                placeholder={placeholder}
                required={required}
                min={min}
                max={max}
                step={step}
                className="w-full px-3 py-2.5 rounded-xl border border-border bg-surface-1 text-foreground text-base
                           focus:outline-none focus:ring-2 focus:ring-primary/40 focus:border-primary transition"
            />
        </div>
    );
};

export const CategorySelect: React.FC<{ value: string; onChange: (v: string) => void }> = ({ value, onChange }) => {
    const { t } = useTranslation('budget');
    // Same association as Field: label htmlFor + select id, API unchanged.
    const selectId = useId();
    // Family-customizable list (Settings → Categories). If the current value is no
    // longer in the list (legacy row, renamed category), keep it selectable so the
    // form doesn't silently change the entry's category.
    const { categories: familyCategories } = useCategories();
    const list = !value || familyCategories.budget.includes(value)
        ? familyCategories.budget
        : [value, ...familyCategories.budget];
    return (
        <div>
            <label htmlFor={selectId} className="block text-sm font-medium text-foreground mb-1">{t('budget:fields.category')}</label>
            <select
                id={selectId}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-border bg-surface-1 text-foreground text-base
                           focus:outline-none focus:ring-2 focus:ring-primary/40 focus:border-primary transition"
            >
                {list.map((c) => <option key={c} value={c}>{t(`budget:categories.${c}`, { defaultValue: c })}</option>)}
            </select>
        </div>
    );
};

export const CategoryColorDot: React.FC<{ color: string }> = ({ color }) => (
    <span
        aria-hidden="true"
        className="h-2 w-2 shrink-0 rounded-full"
        style={{ backgroundColor: color }}
    />
);

// Recurring series card used by the "Récurrents" registry tab. The category
// colour is required so the visible name and its shared colour stay in sync.
export const RecurringCard: React.FC<{
    r: RecurringTransaction;
    currency: string;
    canEdit: boolean;
    categoryLabel: (v: string) => string;
    categoryColor: (v: string) => string;
    onTogglePoint: (r: RecurringTransaction) => void;
    onEdit: (r: RecurringTransaction) => void;
    onDelete: (id: string) => void;
    nextOccurrence?: string | null; // registry: next occurrence date
    ended?: boolean;                // registry: ended series → greyed card
    endDate?: string | null;        // registry: recurrence_until, displayed when ended
}> = ({ r, currency, canEdit, categoryLabel, categoryColor, onTogglePoint, onEdit, onDelete, nextOccurrence, ended, endDate }) => {
    const { t } = useTranslation('budget');
    return (
        /* Pointed/ended rows keep their distinction WITHOUT row opacity:
           opacity-60/50 composited every text inside below WCAG AA
           (measured 2.44:1). The state is carried by the line-through +
           muted label/amount, the filled checkbox and the missing
           border/shadow — never by colour alone. */
        <div
            className={`flex items-start gap-3 rounded-card p-4 transition-all
                ${r.is_pointed ? 'bg-surface-1' : 'bg-surface-1 border border-border shadow-sm'}
                ${ended ? 'saturate-50' : ''}`}
        >
            <button
                type="button"
                onClick={() => onTogglePoint(r)}
                disabled={!canEdit || !r.occurrence_date}
                // Real 44x44 px hit box: the drawn circle moved to the inner
                // span and the negative margins (-m-4, top -6px) keep the
                // circle and the whole card layout at their exact previous
                // position (the old w-7 h-7 -m-2 button only LOOKED like it
                // had a large target — negative margins are not clickable).
                className="group -m-4 -mt-1.5 flex min-h-11 min-w-11 flex-shrink-0 items-center justify-center rounded-full transition-all active:scale-90 disabled:opacity-50"
                title={r.is_pointed ? t('budget:recurring.markOff') : t('budget:recurring.markOn')}
                aria-label={r.is_pointed ? t('budget:recurring.markOff') : t('budget:recurring.markOn')}
            >
                <span
                    className={`flex h-7 w-7 items-center justify-center rounded-full border-2 transition-all
                        ${r.is_pointed ? 'bg-success/100 border-success' : 'border-border group-hover:border-success/50'}`}
                >
                    {r.is_pointed && <Check className="w-4 h-4 text-white" strokeWidth={3} />}
                </span>
            </button>

            {/* Two lines at every width: what and how much, then
                when and how often with the actions. Side by side,
                the details were squeezed into one-letter columns
                on a phone. */}
            <div className="flex-1 min-w-0">
                <div className="flex items-start justify-between gap-3">
                    <p className={`min-w-0 break-words font-medium text-base ${r.is_pointed || ended ? 'line-through text-muted-foreground' : ''}`}>
                        {r.label}
                    </p>
                    <span className={`whitespace-nowrap text-base font-bold ${
                        r.is_pointed || ended
                            ? 'text-muted-foreground'
                            : r.is_expense
                                ? 'text-danger-ink'
                                : 'text-success-ink'
                    }`}>
                        {r.is_expense ? '-' : '+'}{formatCurrency(r.amount, currency)}
                    </span>
                </div>
                <div className="mt-1 flex items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                        <span className="flex min-w-0 items-center gap-1.5">
                            <CategoryColorDot color={categoryColor(r.category)} />
                            <span className="truncate">{categoryLabel(r.category)}</span>
                        </span>
                        <span aria-hidden>·</span>
                        <span className="flex items-center gap-1 whitespace-nowrap">
                            <Calendar className="w-3 h-3" />
                            {r.occurrence_date
                                ? new Date(`${r.occurrence_date}T00:00:00`).toLocaleDateString(intlLocale(), {
                                    month: 'short',
                                    day: 'numeric',
                                })
                                : `${t('budget:recurring.dayPrefix')} ${r.debit_day}`}
                        </span>
                        <span aria-hidden>·</span>
                        <span className="whitespace-nowrap">
                            {t(`budget:recurring.frequency.${r.recurrence_frequency}`)}
                        </span>
                        {nextOccurrence && (
                            <>
                                <span aria-hidden>·</span>
                                <span className="whitespace-nowrap">
                                    {t('budget:recurring.registry.nextOn', {
                                        date: new Date(`${nextOccurrence}T00:00:00`).toLocaleDateString(intlLocale(), {
                                            day: 'numeric',
                                            month: 'short',
                                            year: 'numeric',
                                        }),
                                    })}
                                </span>
                            </>
                        )}
                        {ended && endDate && (
                            <>
                                <span aria-hidden>·</span>
                                <span className="whitespace-nowrap font-medium">
                                    {t('budget:recurring.registry.endedOn', {
                                        date: new Date(`${endDate}T00:00:00`).toLocaleDateString(intlLocale(), {
                                            day: 'numeric',
                                            month: 'short',
                                            year: 'numeric',
                                        }),
                                    })}
                                </span>
                            </>
                        )}
                    </div>
                    {canEdit && (
                        <div className="-mr-1.5 flex flex-shrink-0 items-center">
                            <button
                                onClick={() => onEdit(r)}
                                title={t('common:actions.edit')}
                                aria-label={t('common:actions.edit')}
                                className="flex min-h-11 min-w-11 items-center justify-center rounded-lg hover:bg-surface-2 transition-colors"
                            >
                                <Edit2 className="w-3.5 h-3.5 text-muted-foreground" />
                            </button>
                            <button
                                onClick={() => onDelete(r.series_id ?? r.id)}
                                title={t('common:actions.delete')}
                                aria-label={t('common:actions.delete')}
                                className="flex min-h-11 min-w-11 items-center justify-center rounded-lg hover:bg-danger/10 transition-colors"
                            >
                                <Trash2 className="w-3.5 h-3.5 text-danger" />
                            </button>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};
