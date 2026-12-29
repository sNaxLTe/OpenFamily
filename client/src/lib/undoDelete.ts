export const UNDO_DELETE_DURATION_MS = 5_000;

export interface UndoToast {
    title: string;
    description?: string;
    actionLabel?: string;
    onAction?: () => void;
    duration?: number;
}

export interface UndoDeleteOptions {
    /** Immediate server-side deletion. A rejection aborts before any toast. */
    remove: () => Promise<unknown>;
    /** Re-creates the deleted item through its existing create/upsert route. */
    restore: () => Promise<unknown>;
    title: string;
    actionLabel: string;
    showToast: (toast: UndoToast) => void;
    onRestored?: () => void | Promise<void>;
    onError?: (error: unknown) => void;
    durationMs?: number;
}

/**
 * Delete now, then offer a single restore action for a bounded time.
 * Deliberately NOT a delayed delete: the server deletion has already happened
 * when the toast appears, as required by Lot T2.
 */
export async function deleteWithUndo(options: UndoDeleteOptions): Promise<void> {
    const durationMs = options.durationMs ?? UNDO_DELETE_DURATION_MS;
    await options.remove();

    let active = true;
    const timer = setTimeout(() => {
        active = false;
    }, durationMs);

    options.showToast({
        title: options.title,
        actionLabel: options.actionLabel,
        duration: durationMs,
        onAction: () => {
            if (!active) return;
            active = false;
            clearTimeout(timer);
            void Promise.resolve()
                .then(() => options.restore())
                .then(() => options.onRestored?.())
                .catch((error: unknown) => options.onError?.(error));
        },
    });
}
