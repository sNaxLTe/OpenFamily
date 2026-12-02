/**
 * Round 1 — multi-assignés : toutes les personnes d'un horaire planning,
 * pas seulement la première. `participants` (API) est prioritaire ; repli
 * sur le membre historique (family_member_name/color) pour les vieux
 * payloads.
 */

export interface PlanningMember {
    id: string;
    name: string;
    color: string;
}

export interface PlanningEntryLike {
    family_member_name: string;
    family_member_color: string;
    participants?: PlanningMember[];
}

export const planningMembers = (entry: PlanningEntryLike): PlanningMember[] =>
    entry.participants && entry.participants.length > 0
        ? entry.participants
        : [{ id: 'primary', name: entry.family_member_name, color: entry.family_member_color }];
