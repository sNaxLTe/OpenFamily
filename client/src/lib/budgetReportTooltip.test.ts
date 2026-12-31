import { describe, expect, it } from 'vitest';
import { buildReportTooltipModel } from './budgetReportTooltip';

describe('buildReportTooltipModel', () => {
    it('uses the authoritative row total once for stacked category segments', () => {
        const model = buildReportTooltipModel([
            { dataKey: 'cat0', name: 'Logement', value: 200, color: '#111111', payload: { total: '300' } },
            { dataKey: 'cat1', name: 'Alimentation', value: '100', color: '#222222', payload: { total: '300' } },
        ]);
        expect(model.total).toBe(300);
        expect(model.showTotal).toBe(true);
        expect(model.entries).toEqual([
            { key: 'cat0-0', name: 'Logement', value: 200, color: '#111111' },
            { key: 'cat1-1', name: 'Alimentation', value: 100, color: '#222222' },
        ]);
    });

    it('does not duplicate a footer when the only Bar already represents total', () => {
        const model = buildReportTooltipModel([
            { dataKey: 'total', name: 'Total dépenses', value: 300, payload: { total: 300 } },
        ]);
        expect(model.total).toBe(300);
        expect(model.showTotal).toBe(false);
        expect(model.entries).toHaveLength(1);
    });

    it('keeps a total footer for one visible category segment', () => {
        const model = buildReportTooltipModel([
            { dataKey: 'cat0', name: 'Loisirs', value: 40, payload: { total: 40 } },
        ]);
        expect(model.showTotal).toBe(true);
        expect(model.total).toBe(40);
    });

    it('preserves a signed Net total and handles missing payloads safely', () => {
        const net = buildReportTooltipModel([
            { dataKey: 'cat0', name: 'Revenus', value: 100, payload: { total: -45 } },
            { dataKey: 'cat1', name: 'Dépenses', value: -145, payload: { total: -45 } },
        ]);
        expect(net.total).toBe(-45);
        expect(net.showTotal).toBe(true);
        expect(buildReportTooltipModel([])).toEqual({ entries: [], total: null, showTotal: false });
        expect(buildReportTooltipModel([{ dataKey: 'cat0', value: 10, payload: {} }])).toMatchObject({
            total: null,
            showTotal: false,
        });
    });
});
