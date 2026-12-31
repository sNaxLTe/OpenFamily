export interface ReportTooltipPayloadEntry {
    dataKey?: string | number;
    name?: string | number;
    value?: number | string;
    color?: string;
    payload?: { total?: number | string | null };
}

export interface ReportTooltipModel {
    entries: Array<{
        key: string;
        name: string;
        value: number;
        color?: string;
    }>;
    total: number | null;
    showTotal: boolean;
}

/**
 * Normalise Recharts' payload and expose the authoritative report-row total.
 * The total is never recomputed from visible segments: hidden/zero segments
 * and signed Net values must keep the server's semantics. A single Bar that
 * already represents `total` does not get a duplicate footer.
 */
export const buildReportTooltipModel = (
    payload: readonly ReportTooltipPayloadEntry[],
): ReportTooltipModel => {
    const entries = payload.map((entry, index) => {
        const numericValue = Number(entry.value);
        return {
            key: `${String(entry.dataKey ?? entry.name ?? 'segment')}-${index}`,
            name: String(entry.name ?? entry.dataKey ?? ''),
            value: Number.isFinite(numericValue) ? numericValue : 0,
            ...(entry.color ? { color: entry.color } : {}),
        };
    });
    const rawTotal = payload[0]?.payload?.total;
    const numericTotal = typeof rawTotal === 'number'
        ? rawTotal
        : typeof rawTotal === 'string' && rawTotal.trim() !== ''
            ? Number(rawTotal)
            : Number.NaN;
    const total = Number.isFinite(numericTotal) ? numericTotal : null;
    const showTotal = total !== null && (
        payload.length > 1 || String(payload[0]?.dataKey ?? '') !== 'total'
    );
    return { entries, total, showTotal };
};
