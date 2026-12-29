import { describe, expect, it } from 'vitest';
import { canUndoTaskDeletion, type TaskUndoSnapshot } from './taskUndo';

const simple = (): TaskUndoSnapshot => ({
    is_completed: false,
    pending_approval: false,
    points: 0,
    frequency: 'Une fois',
    completed_at: null,
    reminder_offset_days: null,
    reminder_overdue: false,
    recurrence_custom_value: null,
    recurrence_custom_unit: null,
});

describe('canUndoTaskDeletion', () => {
    it('allows a pending one-off task without history or reminder', () => {
        expect(canUndoTaskDeletion(simple())).toBe(true);
    });

    it('allows legacy missing optional fields', () => {
        expect(canUndoTaskDeletion({ is_completed: false })).toBe(true);
    });

    it.each([
        ['completed', { is_completed: true }],
        ['completion timestamp', { completed_at: '2026-12-29T08:00:00' }],
        ['pending approval', { pending_approval: true }],
        ['points', { points: 5 }],
        ['recurring', { frequency: 'Hebdomadaire' }],
        ['custom recurrence', { frequency: 'Personnalisé', recurrence_custom_value: 3, recurrence_custom_unit: 'days' }],
        ['dedicated reminder', { reminder_offset_days: 0 }],
        ['overdue reminder', { reminder_overdue: true }],
    ])('keeps confirmation for %s', (_label, patch) => {
        expect(canUndoTaskDeletion({ ...simple(), ...patch })).toBe(false);
    });
});
