/**
 * T4 — marqueur de fraîcheur du kiosque, dérivé du dernier contact réussi
 * (WebSocket ou polling). Tant que le contact est récent, le pied de page
 * reste discret (« à jour · il y a X min ») ; passé ~5 min sans contact, le
 * message devient plus visible (« dernière actualisation il y a X min ») pour
 * qu'un écran figé ne puisse pas être pris pour des données vides.
 */

/** Seuil de vétusté : ~5 minutes sans contact réussi. */
export const FRESHNESS_STALE_MS = 5 * 60_000;

export type FreshnessState = 'unknown' | 'fresh' | 'stale';

export interface FreshnessInfo {
    state: FreshnessState;
    /** Minutes écoulées depuis le dernier contact réussi (plancher). */
    minutes: number;
}

/**
 * @param lastSuccessAt timestamp (ms) du dernier chargement réussi, null si
 *        aucun contact n'a encore abouti (le marqueur ne s'affiche pas).
 * @param now timestamp (ms) de référence — l'horloge du kiosque, rafraîchie
 *        chaque minute.
 */
export const freshnessInfo = (lastSuccessAt: number | null, now: number): FreshnessInfo => {
    if (lastSuccessAt === null) return { state: 'unknown', minutes: 0 };
    // Décalage d'horloge éventuel : on ne descend jamais sous zéro.
    const elapsed = Math.max(0, now - lastSuccessAt);
    const minutes = Math.floor(elapsed / 60_000);
    return { state: elapsed >= FRESHNESS_STALE_MS ? 'stale' : 'fresh', minutes };
};
