import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';
import { removePushSubscription } from './pushSubscription';

vi.mock('./api', () => ({
    api: { getToken: vi.fn(), delete: vi.fn() },
}));

const endpoint = 'https://push.test/sub?x=1&y=2';

const stubBrowser = (subscription: { endpoint: string; unsubscribe: () => Promise<boolean> } | null) => {
    const getSubscription = vi.fn(async () => subscription);
    const getRegistration = vi.fn(async () => ({ pushManager: { getSubscription } }));
    vi.stubGlobal('navigator', { serviceWorker: { getRegistration } });
    return { getRegistration, getSubscription };
};

afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('removePushSubscription', () => {
    it('ne fait rien sans service worker', async () => {
        const deleteSpy = vi.spyOn(api, 'delete');
        vi.stubGlobal('navigator', {});
        await expect(removePushSubscription()).resolves.toBeUndefined();
        expect(deleteSpy).not.toHaveBeenCalled();
    });

    it('lance la suppression serveur avec le jeton courant avant de terminer le unsubscribe local', async () => {
        let finishUnsubscribe!: (value: boolean) => void;
        const unsubscribe = vi.fn(() => new Promise<boolean>((resolve) => { finishUnsubscribe = resolve; }));
        stubBrowser({ endpoint, unsubscribe });
        vi.spyOn(api, 'getToken').mockReturnValue('old-token');
        const deleteSpy = vi.spyOn(api, 'delete').mockResolvedValue({ success: true });

        const removal = removePushSubscription();
        await vi.waitFor(() => expect(deleteSpy).toHaveBeenCalledWith(
            `/api/notifications/subscribe?endpoint=${encodeURIComponent(endpoint)}`
        ));
        expect(unsubscribe).toHaveBeenCalledTimes(1);
        expect(api.getToken).toHaveBeenCalled();

        finishUnsubscribe(true);
        await expect(removal).resolves.toBeUndefined();
    });

    it('auth-expired/SSO : unsubscribe local sans appel serveur avec un mauvais jeton', async () => {
        const unsubscribe = vi.fn(async () => true);
        stubBrowser({ endpoint, unsubscribe });
        const deleteSpy = vi.spyOn(api, 'delete');

        await expect(removePushSubscription({ deleteOnServer: false })).resolves.toBeUndefined();
        expect(unsubscribe).toHaveBeenCalledTimes(1);
        expect(deleteSpy).not.toHaveBeenCalled();
    });

    it('sans abonnement, aucune suppression serveur', async () => {
        stubBrowser(null);
        const deleteSpy = vi.spyOn(api, 'delete');
        await expect(removePushSubscription()).resolves.toBeUndefined();
        expect(deleteSpy).not.toHaveBeenCalled();
    });

    it('ne throw jamais, même si le réseau et le navigateur échouent', async () => {
        stubBrowser({ endpoint, unsubscribe: vi.fn(async () => { throw new Error('denied'); }) });
        vi.spyOn(api, 'getToken').mockReturnValue('old-token');
        vi.spyOn(api, 'delete').mockRejectedValue(new Error('offline'));
        await expect(removePushSubscription()).resolves.toBeUndefined();
    });
});
