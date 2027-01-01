import { api } from './api';

interface RemovePushSubscriptionOptions {
    /**
     * Delete the server row while the current token is still valid. False on
     * auth-expired/SSO paths where that old token is no longer available.
     */
    deleteOnServer?: boolean;
}

/**
 * Removes the browser-wide push subscription on logout/account change.
 *
 * The server deletion is started BEFORE the first await of the local
 * unsubscribe: ApiClient captures the current Authorization token synchronously
 * when fetch starts. The caller may then clear the local session without
 * invalidating that in-flight request. Deletion is best-effort; local
 * unsubscription plus the worker's exact identity check are the fail-closed
 * fallback when the network or the old token is unavailable.
 *
 * This function never throws: logout must always complete.
 */
export const removePushSubscription = async ({
    deleteOnServer = true,
}: RemovePushSubscriptionOptions = {}): Promise<void> => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;

    try {
        // getRegistration(), unlike ready, does not wait forever when this
        // browser has no active worker (native shell, demo, first visit).
        const registration = await navigator.serviceWorker.getRegistration();
        const subscription = await registration?.pushManager.getSubscription();
        if (!subscription) return;

        const endpoint = subscription.endpoint;
        if (deleteOnServer && api.getToken()) {
            void api.delete(`/api/notifications/subscribe?endpoint=${encodeURIComponent(endpoint)}`)
                .catch(() => undefined);
        }

        try {
            await subscription.unsubscribe();
        } catch {
            // Permission revoked / browser failure: the worker still refuses
            // to display pushes without the matching active identity.
        }
    } catch {
        // No service worker, no PushManager, or storage unavailable.
    }
};
