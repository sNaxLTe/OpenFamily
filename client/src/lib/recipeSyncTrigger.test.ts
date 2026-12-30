import { describe, expect, it, vi } from 'vitest';
import { findConnectedMealieIntegration, triggerMealieSyncInBackground } from './recipeSyncTrigger';

const integrations = [
    { id: 'tandoor', type: 'tandoor', status: 'connected' },
    { id: 'mealie-error', type: 'mealie', status: 'error' },
    { id: 'mealie-ok', type: 'mealie', status: 'connected' },
];

describe('recipeSyncTrigger', () => {
    it('finds only a connected Mealie integration', () => {
        expect(findConnectedMealieIntegration(integrations)?.id).toBe('mealie-ok');
        expect(findConnectedMealieIntegration(integrations.slice(0, 2))).toBeUndefined();
    });

    it('skips child accounts, missing integrations and disconnected integrations', async () => {
        const post = vi.fn();
        const onSynced = vi.fn();
        await triggerMealieSyncInBackground({ integrations, canManage: false, post, onSynced });
        await triggerMealieSyncInBackground({ integrations: [], canManage: true, post, onSynced });
        await triggerMealieSyncInBackground({ integrations: integrations.slice(0, 2), canManage: true, post, onSynced });
        expect(post).not.toHaveBeenCalled();
        expect(onSynced).not.toHaveBeenCalled();
    });

    it('fires in background and refreshes only after a non-skipped success', async () => {
        const post = vi.fn().mockResolvedValue({ success: true, data: { imported: 2, errors: 0 } });
        const onSynced = vi.fn();
        await triggerMealieSyncInBackground({ integrations, canManage: true, post, onSynced });
        expect(post).toHaveBeenCalledWith('mealie-ok');
        expect(onSynced).toHaveBeenCalledTimes(1);

        post.mockResolvedValue({ success: true, data: { skipped: true } });
        onSynced.mockClear();
        await triggerMealieSyncInBackground({ integrations, canManage: true, post, onSynced });
        expect(onSynced).not.toHaveBeenCalled();
    });

    it('swallows failures and prevents a duplicate pending request', async () => {
        let release!: () => void;
        const post = vi.fn().mockImplementation(() => new Promise((resolve) => {
            release = () => resolve({ success: true, data: {} });
        }));
        const onSynced = vi.fn();
        const first = triggerMealieSyncInBackground({ integrations, canManage: true, post, onSynced });
        const second = triggerMealieSyncInBackground({ integrations, canManage: true, post, onSynced });
        expect(post).toHaveBeenCalledTimes(1);
        release();
        await Promise.all([first, second]);
        expect(onSynced).toHaveBeenCalledTimes(1);

        post.mockRejectedValue(new Error('offline'));
        await expect(triggerMealieSyncInBackground({ integrations, canManage: true, post, onSynced })).resolves.toBeUndefined();
    });
});
