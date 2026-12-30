import { describe, expect, it } from 'vitest';
import { canUndoTaskDeletion, type TaskUndoSnapshot } from './taskUndo';

const simple = (): TaskUndoSnapshot => ({
    is_completed: false,
    pending_approval: false,
    points: 0,
    frequency: 'Une fois',
    completed_at: null,
    reminder_offset_days: null,
    reminder_time: null,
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

    it('allows the default day-J 08:00 reminder covered by the morning recap', () => {
        expect(canUndoTaskDeletion({
            ...simple(),
            reminder_offset_days: 0,
            reminder_time: '08:00',
        })).toBe(true);
    });

    it('treats a null reminder time as the default 08:00 recap-covered reminder', () => {
        expect(canUndoTaskDeletion({
            ...simple(),
            reminder_offset_days: 0,
            reminder_time: null,
        })).toBe(true);
    });

    it.each([
        ['completed', { is_completed: true }],
        ['completion timestamp', { completed_at: '2026-12-29T08:00:00' }],
        ['pending approval', { pending_approval: true }],
        ['points', { points: 5 }],
        ['recurring', { frequency: 'Hebdomadaire' }],
        ['custom recurrence', { frequency: 'Personnalisé', recurrence_custom_value: 3, recurrence_custom_unit: 'days' }],
        ['dedicated reminder at another time', { reminder_offset_days: 0, reminder_time: '09:00' }],
        ['dedicated reminder on another day', { reminder_offset_days: 1, reminder_time: '08:00' }],
        ['overdue reminder', { reminder_overdue: true }],
    ])('keeps confirmation for %s', (_label, patch) => {
        expect(canUndoTaskDeletion({ ...simple(), ...patch })).toBe(false);
    });
});
