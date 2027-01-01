import React, { useCallback, useEffect, useState } from 'react';
import { Download, Pencil, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../../lib/api';
import { useAuth } from '../../contexts/AuthContext';
import type { HolidayState } from '../../hooks/useHolidays';
import type { SchoolHoliday } from '../../lib/holidays';
import { Button, DatePicker, Dialog, Input } from '../ui';

interface HolidaySettingsProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    holidayState: HolidayState;
    onChanged: () => Promise<void> | void;
}

interface RangeForm {
    id: string | null;
    label: string;
    start_date: string;
    end_date: string;
    zone: string;
}

const emptyForm = (zone: string): RangeForm => ({
    id: null,
    label: '',
    start_date: '',
    end_date: '',
    zone,
});

const defaultSchoolYear = (now = new Date()): string => {
    const year = now.getFullYear();
    return now.getMonth() >= 8 ? `${year}-${year + 1}` : `${year - 1}-${year}`;
};

/** Parent-managed school zone/import/manual ranges; children get read-only list. */
const HolidaySettings: React.FC<HolidaySettingsProps> = ({
    open,
    onOpenChange,
    holidayState,
    onChanged,
}) => {
    const { t } = useTranslation(['holidays', 'common']);
    const { user } = useAuth();
    const canManage = Boolean(user?.is_owner) || (user?.role ?? '').toLowerCase() !== 'enfant';
    const [ranges, setRanges] = useState<SchoolHoliday[]>([]);
    const [loading, setLoading] = useState(false);
    const [selectedZone, setSelectedZone] = useState(holidayState.zone);
    const [schoolYear, setSchoolYear] = useState(defaultSchoolYear);
    const [form, setForm] = useState<RangeForm>(() => emptyForm(holidayState.zone));
    const [busy, setBusy] = useState('');
    const [notice, setNotice] = useState('');
    const [error, setError] = useState('');

    const loadRanges = useCallback(async () => {
        setLoading(true);
        try {
            const response = await api.get<{ success: boolean; data: SchoolHoliday[] }>('/api/holidays/school');
            if (response.success) setRanges(response.data);
            setError('');
        } catch (err) {
            setError(err instanceof Error ? err.message : t('holidays:error'));
        } finally {
            setLoading(false);
        }
    }, [t]);

    useEffect(() => {
        if (!open) return;
        setSelectedZone(holidayState.zone);
        setSchoolYear(defaultSchoolYear());
        setForm(emptyForm(holidayState.zone));
        setNotice('');
        setError('');
        void loadRanges();
        // Reset only when the dialog opens, not on each parent refresh.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    const changed = async () => {
        await loadRanges();
        await onChanged();
    };

    const errorText = (err: unknown): string => {
        if (err instanceof ApiError) {
            if (err.status === 502) return t('holidays:upstreamError');
            if (err.status === 403) return t('holidays:readOnly');
            return t('holidays:error');
        }
        return err instanceof Error ? err.message : t('holidays:error');
    };

    const saveZone = async () => {
        if (busy) return;
        setBusy('zone');
        setError('');
        setNotice('');
        try {
            await api.put('/api/holidays/zone', { zone: selectedZone });
            await changed();
            setNotice(t('holidays:zoneUpdated'));
        } catch (err) {
            setError(errorText(err));
        } finally {
            setBusy('');
        }
    };

    const importYear = async () => {
        if (busy) return;
        const normalizedYear = schoolYear.trim();
        const match = /^(\d{4})-(\d{4})$/.exec(normalizedYear);
        if (!match || Number(match[2]) !== Number(match[1]) + 1) {
            setError(t('holidays:invalidSchoolYear'));
            setNotice('');
            return;
        }
        setBusy('import');
        setError('');
        setNotice('');
        try {
            const response = await api.post<{
                success: boolean;
                data: { imported: number; created: number };
            }>('/api/holidays/import', { schoolYear: normalizedYear, zone: selectedZone });
            await changed();
            setNotice(t('holidays:importSuccess', {
                count: response.data.imported,
                created: response.data.created,
            }));
        } catch (err) {
            setError(err instanceof ApiError && err.status === 400
                ? t('holidays:invalidSchoolYear')
                : errorText(err));
        } finally {
            setBusy('');
        }
    };

    const submitRange = async (event: React.FormEvent) => {
        event.preventDefault();
        if (busy) return;
        if (!form.label.trim() || !form.start_date || !form.end_date || form.end_date < form.start_date) {
            setError(t('holidays:invalidRange'));
            setNotice('');
            return;
        }
        setBusy('range');
        setError('');
        setNotice('');
        try {
            const payload = {
                label: form.label.trim(),
                start_date: form.start_date,
                end_date: form.end_date,
                zone: form.zone,
            };
            if (form.id) await api.put(`/api/holidays/school/${form.id}`, payload);
            else await api.post('/api/holidays/school', payload);
            setForm(emptyForm(selectedZone));
            await changed();
            setNotice(t('holidays:saveSuccess'));
        } catch (err) {
            setError(err instanceof ApiError && err.status === 400
                ? t('holidays:invalidRange')
                : errorText(err));
        } finally {
            setBusy('');
        }
    };

    const deleteRange = async (range: SchoolHoliday) => {
        if (busy || !range.id || !window.confirm(t('holidays:confirmDelete'))) return;
        setBusy(range.id);
        setError('');
        setNotice('');
        try {
            await api.delete(`/api/holidays/school/${range.id}`);
            await changed();
            setNotice(t('holidays:deleteSuccess'));
        } catch (err) {
            setError(errorText(err));
        } finally {
            setBusy('');
        }
    };

    return (
        <Dialog
            open={open}
            onOpenChange={onOpenChange}
            title={t('holidays:manage')}
            description={t('holidays:manageDescription')}
            dismissible={false}
            className="sm:max-w-2xl"
        >
            <div className="space-y-5">
                {notice && <p role="status" className="rounded-input bg-success/10 px-3 py-2 text-caption text-success-ink">{notice}</p>}
                {error && <p role="alert" className="rounded-input bg-danger/10 px-3 py-2 text-caption text-danger-ink">{error}</p>}

                <section className="space-y-2">
                    <label htmlFor="holiday-zone" className="block text-label font-medium text-foreground">
                        {t('holidays:zone')}
                    </label>
                    {canManage ? (
                        <div className="flex flex-wrap items-center gap-2">
                            <select
                                id="holiday-zone"
                                value={selectedZone}
                                onChange={(event) => setSelectedZone(event.target.value)}
                                className="input-nexus min-h-11 min-w-28"
                            >
                                {['A', 'B', 'C'].map((zone) => <option key={zone} value={zone}>{zone}</option>)}
                            </select>
                            <Button type="button" variant="secondary" className="min-h-11" onClick={saveZone} disabled={Boolean(busy)}>
                                {t('holidays:save')}
                            </Button>
                        </div>
                    ) : (
                        <p className="text-body font-medium text-foreground">{holidayState.zone}</p>
                    )}
                </section>

                {canManage && (
                    <>
                        <section className="space-y-3 border-t border-border pt-4">
                            <div>
                                <h3 className="text-body font-semibold text-foreground">{t('holidays:officialImport')}</h3>
                                <p className="mt-1 text-caption text-muted-foreground">{t('holidays:importHint')}</p>
                            </div>
                            <div className="flex flex-wrap items-end gap-2">
                                <div className="min-w-40 flex-1">
                                    <label htmlFor="holiday-school-year" className="mb-1 block text-caption font-medium text-foreground">
                                        {t('holidays:schoolYear')}
                                    </label>
                                    <Input
                                        id="holiday-school-year"
                                        value={schoolYear}
                                        onChange={(event) => setSchoolYear(event.target.value)}
                                        placeholder="2026-2027"
                                        pattern="\d{4}-\d{4}"
                                        required
                                        className="min-h-11"
                                    />
                                </div>
                                <Button type="button" className="min-h-11" onClick={importYear} disabled={Boolean(busy)}>
                                    <Download className="mr-2 h-4 w-4" />
                                    {busy === 'import' ? t('holidays:importing') : t('holidays:importYear')}
                                </Button>
                            </div>
                        </section>

                        <section className="space-y-3 border-t border-border pt-4">
                            <div>
                                <h3 className="text-body font-semibold text-foreground">
                                    {form.id ? t('holidays:manualEdit') : t('holidays:manualAdd')}
                                </h3>
                                <p className="mt-1 text-caption text-muted-foreground">{t('holidays:manualHint')}</p>
                            </div>
                            <form onSubmit={submitRange} className="space-y-3">
                                <div>
                                    <label htmlFor="holiday-range-label" className="mb-1 block text-caption font-medium text-foreground">
                                        {t('holidays:label')}
                                    </label>
                                    <Input
                                        id="holiday-range-label"
                                        value={form.label}
                                        onChange={(event) => setForm((previous) => ({ ...previous, label: event.target.value }))}
                                        maxLength={255}
                                        required
                                        className="min-h-11"
                                    />
                                </div>
                                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                                    <div>
                                        <DatePicker
                                            label={t('holidays:startDate')}
                                            value={form.start_date}
                                            onChange={(value) => setForm((previous) => ({ ...previous, start_date: value }))}
                                            className="min-h-11"
                                        />
                                    </div>
                                    <div>
                                        <DatePicker
                                            label={t('holidays:endDate')}
                                            value={form.end_date}
                                            min={form.start_date || undefined}
                                            onChange={(value) => setForm((previous) => ({ ...previous, end_date: value }))}
                                            className="min-h-11"
                                        />
                                    </div>
                                    <div>
                                        <label htmlFor="holiday-range-zone" className="mb-1 block text-caption font-medium text-foreground">
                                            {t('holidays:zone')}
                                        </label>
                                        <select
                                            id="holiday-range-zone"
                                            value={form.zone}
                                            onChange={(event) => setForm((previous) => ({ ...previous, zone: event.target.value }))}
                                            className="input-nexus min-h-11 w-full"
                                        >
                                            {['A', 'B', 'C'].map((zone) => <option key={zone} value={zone}>{zone}</option>)}
                                        </select>
                                    </div>
                                </div>
                                <div className="flex flex-wrap gap-2">
                                    <Button type="submit" variant="secondary" className="min-h-11" disabled={Boolean(busy)}>
                                        <Plus className="mr-2 h-4 w-4" />
                                        {form.id ? t('holidays:save') : t('holidays:add')}
                                    </Button>
                                    {form.id && (
                                        <Button type="button" variant="ghost" className="min-h-11" onClick={() => setForm(emptyForm(selectedZone))}>
                                            {t('common:actions.cancel')}
                                        </Button>
                                    )}
                                </div>
                            </form>
                        </section>
                    </>
                )}

                {!canManage && <p className="text-caption text-muted-foreground">{t('holidays:readOnly')}</p>}

                <section className="space-y-2 border-t border-border pt-4">
                    <h3 className="text-body font-semibold text-foreground">{t('holidays:existingRanges')}</h3>
                    {loading ? (
                        <div className="h-16 rounded-input bg-surface-2" role="status" aria-label={t('common:states.loading')} />
                    ) : ranges.length === 0 ? (
                        <p className="rounded-input border border-dashed border-border px-3 py-4 text-center text-caption text-muted-foreground">
                            {t('holidays:empty')}
                        </p>
                    ) : (
                        <ul className="space-y-2">
                            {ranges.map((range) => (
                                <li key={range.id} className="flex items-center gap-2 rounded-input border border-border px-3 py-2">
                                    <div className="min-w-0 flex-1">
                                        <p className="break-words text-caption font-medium text-foreground">{range.label}</p>
                                        <p className="text-micro text-muted-foreground tabular-nums">
                                            {range.start_date} → {range.end_date} · {range.zone}
                                        </p>
                                    </div>
                                    {canManage && (
                                        <div className="flex shrink-0 items-center">
                                            <button
                                                type="button"
                                                aria-label={t('holidays:edit')}
                                                className="flex min-h-11 min-w-11 items-center justify-center rounded-input text-muted-foreground hover:bg-surface-2"
                                                onClick={() => {
                                                    setForm({
                                                        id: range.id ?? null,
                                                        label: range.label,
                                                        start_date: range.start_date,
                                                        end_date: range.end_date,
                                                        zone: range.zone,
                                                    });
                                                    setSelectedZone(range.zone);
                                                }}
                                            >
                                                <Pencil className="h-4 w-4" />
                                            </button>
                                            <button
                                                type="button"
                                                aria-label={t('holidays:delete')}
                                                className="flex min-h-11 min-w-11 items-center justify-center rounded-input text-muted-foreground hover:bg-danger/10 hover:text-danger"
                                                onClick={() => void deleteRange(range)}
                                            >
                                                <Trash2 className="h-4 w-4" />
                                            </button>
                                        </div>
                                    )}
                                </li>
                            ))}
                        </ul>
                    )}
                </section>
            </div>
        </Dialog>
    );
};

export default HolidaySettings;
