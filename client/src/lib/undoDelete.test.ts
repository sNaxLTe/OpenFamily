import { afterEach, describe, expect, it, vi } from 'vitest';
import { deleteWithUndo, UNDO_DELETE_DURATION_MS, type UndoToast } from './undoDelete';

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const flush = async () => {
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
};

describe('deleteWithUndo', () => {
    it('deletes immediately and restores only when the action is tapped', async () => {
        vi.useFakeTimers();
        const calls: string[] = [];
        let toast: UndoToast | undefined;
        const restored = vi.fn();

        await deleteWithUndo({
            remove: async () => { calls.push('remove'); },
            restore: async () => { calls.push('restore'); },
            title: 'Item supprimé',
            actionLabel: 'Annuler',
            showToast: (value) => { toast = value; },
            onRestored: restored,
        });

        expect(calls).toEqual(['remove']);
        expect(toast?.duration).toBe(UNDO_DELETE_DURATION_MS);
        toast?.onAction?.();
        await flush();
        expect(calls).toEqual(['remove', 'restore']);
        expect(restored).toHaveBeenCalledTimes(1);
    });

    it('ignores the action after the five-second window', async () => {
        vi.useFakeTimers();
        const restore = vi.fn(async () => undefined);
        let toast: UndoToast | undefined;

        await deleteWithUndo({
            remove: async () => undefined,
            restore,
            title: 'Item supprimé',
            actionLabel: 'Annuler',
            showToast: (value) => { toast = value; },
        });
        vi.advanceTimersByTime(UNDO_DELETE_DURATION_MS + 1);
        toast?.onAction?.();
        await flush();

        expect(restore).not.toHaveBeenCalled();
    });

    it('does not show a toast when the immediate deletion fails', async () => {
        const showToast = vi.fn();
        await expect(deleteWithUndo({
            remove: async () => { throw new Error('delete failed'); },
            restore: async () => undefined,
            title: 'Item supprimé',
            actionLabel: 'Annuler',
            showToast,
        })).rejects.toThrow('delete failed');
        expect(showToast).not.toHaveBeenCalled();
    });

    it('routes a restore failure to onError', async () => {
        vi.useFakeTimers();
        const onError = vi.fn();
        let toast: UndoToast | undefined;

        await deleteWithUndo({
            remove: async () => undefined,
            restore: async () => { throw new Error('restore failed'); },
            title: 'Item supprimé',
            actionLabel: 'Annuler',
            showToast: (value) => { toast = value; },
            onError,
        });
        toast?.onAction?.();
        await flush();

        expect(onError).toHaveBeenCalledTimes(1);
        expect(onError.mock.calls[0][0]).toEqual(new Error('restore failed'));
    });
});
