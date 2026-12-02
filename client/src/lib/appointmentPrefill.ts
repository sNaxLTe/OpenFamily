/**
 * H1 — prefill d'un rendez-vous par autocomplétion (lot B3) : la DATE du
 * formulaire ne doit JAMAIS être écrasée, seules les HORAIRES (HH:mm) du rdv
 * suggéré sont reprises.
 */

const dateOf = (value: string): string => value.replace(' ', 'T').split('T')[0]?.slice(0, 10) ?? '';
const timeOf = (value: string): string => value.replace(' ', 'T').split('T')[1]?.slice(0, 5) ?? '';

/**
 * Renvoie `prevValue` avec son heure remplacée par celle de `suggestedValue`,
 * sa date étant conservée telle quelle.
 *
 * - `suggestedValue` absent ou sans heure → `prevValue` inchangé.
 * - `prevValue` sans date (formulaire sans date choisie) → la date de
 *   `fallbackDate` est utilisée si fournie, sinon celle du rdv suggéré
 *   (comportement historique conservé pour ce cas limite).
 */
export const prefillTimeKeepDate = (
    prevValue: string,
    suggestedValue?: string | null,
    fallbackDate = ''
): string => {
    if (!suggestedValue) return prevValue;
    const suggTime = timeOf(suggestedValue);
    if (!suggTime) return prevValue;
    const prevDate = dateOf(prevValue);
    const date = prevDate || fallbackDate || dateOf(suggestedValue);
    if (!date) return prevValue;
    return `${date}T${suggTime}`;
};
