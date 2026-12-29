export interface AppointmentDeepLinkKey {
    id: string;
    occurrence_id?: string;
}

/**
 * Resolve /calendar?edit= against raw masters AND expanded occurrences.
 * Exact occurrence keys win; the raw id is only a fallback. Unknown ids stay
 * unresolved so the caller can wait for an in-flight expanded request.
 */
export function findAppointmentByEditId<T extends AppointmentDeepLinkKey>(
    candidates: readonly T[],
    editId: string
): T | undefined {
    return candidates.find((item) => (item.occurrence_id ?? item.id) === editId)
        ?? candidates.find((item) => item.id === editId);
}

export interface AppointmentDeepLinkResolution<T> {
    appointment: T | undefined;
    purge: boolean;
}

/**
 * Keep an unresolved link while initial expanded lists are in flight. Once they
 * have all settled, an unknown id is invalid: purge it so a later refresh cannot
 * unexpectedly open an editor if that id ever appears in another loaded window.
 */
export function resolveAppointmentDeepLink<T extends AppointmentDeepLinkKey>(
    candidates: readonly T[],
    editId: string,
    initialListsLoaded: boolean
): AppointmentDeepLinkResolution<T> {
    const appointment = findAppointmentByEditId(candidates, editId);
    return { appointment, purge: !appointment && initialListsLoaded };
}
