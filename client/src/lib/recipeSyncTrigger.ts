export interface RecipeSyncIntegration {
    id: string;
    type: string;
    status?: string | null;
}

export interface RecipeSyncResponse {
    success: boolean;
    data?: { skipped?: boolean };
}

interface TriggerMealieSyncArgs {
    integrations: readonly RecipeSyncIntegration[];
    canManage: boolean;
    post: (integrationId: string) => Promise<RecipeSyncResponse>;
    onSynced: () => void | Promise<void>;
}

const pendingIntegrations = new Set<string>();

export const findConnectedMealieIntegration = (
    integrations: readonly RecipeSyncIntegration[],
): RecipeSyncIntegration | undefined =>
    integrations.find((integration) => integration.type === 'mealie' && integration.status === 'connected');

/**
 * Fire-and-forget Mealie sync shared by Repas and Recettes. Missing,
 * disconnected, child-account and already-pending cases are silent no-ops.
 * The server remains the authority for the six-hour throttle.
 */
export const triggerMealieSyncInBackground = async ({
    integrations,
    canManage,
    post,
    onSynced,
}: TriggerMealieSyncArgs): Promise<void> => {
    if (!canManage) return;
    const integration = findConnectedMealieIntegration(integrations);
    if (!integration || pendingIntegrations.has(integration.id)) return;

    pendingIntegrations.add(integration.id);
    try {
        const response = await post(integration.id);
        if (response.success && !response.data?.skipped) await onSynced();
    } catch {
        // Automatic sync is deliberately silent: existing recipes stay usable.
    } finally {
        pendingIntegrations.delete(integration.id);
    }
};
