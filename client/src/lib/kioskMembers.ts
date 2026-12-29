/**
 * T4 — filtre global « membres » du kiosque + redondance d'identité
 * (pastille couleur + prénom). Helpers purs, sans React, testables.
 *
 * Règles (source de vérité lot T4) :
 * - sélection vide = tout afficher (comportement actuel) ;
 * - rdv / tâches / planning filtrés par participants / assignés ;
 * - tâche NON assignée : TOUJOURS visible (elle ne doit jamais disparaître) ;
 * - rdv multi-membres : visible si AU MOINS UN membre filtré y participe (ANY) ;
 * - horloge / repas / courses / notes : jamais filtrés (gérés dans la page).
 */

/** Prénom = premier mot du nom complet — lisible à distance sur l'écran mural. */
export const firstName = (name: string): string => name.trim().split(/\s+/)[0] ?? '';

/** Le filtre n'est actif que si au moins un membre est sélectionné. */
export const memberFilterActive = (selectedIds: string[]): boolean => selectedIds.length > 0;

/** Bascule un id de membre dans la sélection (un interrupteur par membre, réglages). */
export const toggleMember = (selectedIds: string[], id: string): string[] =>
    selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id];

export interface AppointmentMemberLike {
    family_member_ids?: string[];
    family_members_data?: Array<{ id: string }>;
}

/**
 * Rdv visible si la sélection est vide, ou si AU MOINS UN de ses participants
 * est sélectionné (ANY, jamais ALL). `family_member_ids` est prioritaire,
 * repli sur `family_members_data` (même pattern que resolveEventColor).
 */
export const appointmentVisible = (appt: AppointmentMemberLike, selectedIds: string[]): boolean => {
    if (selectedIds.length === 0) return true;
    const ids = new Set(selectedIds);
    const participants = appt.family_member_ids ?? appt.family_members_data?.map((m) => m.id) ?? [];
    return participants.some((id) => ids.has(id));
};

export interface TaskAssigneeLike {
    assigned_to?: string[] | null;
    assigned_to_members?: Array<{ id: string }>;
}

/**
 * Tâche visible si : sélection vide → oui ; NON assignée → TOUJOURS oui ;
 * sinon au moins un assigné sélectionné.
 */
export const taskVisible = (task: TaskAssigneeLike, selectedIds: string[]): boolean => {
    if (selectedIds.length === 0) return true;
    const assignees = task.assigned_to ?? task.assigned_to_members?.map((member) => member.id) ?? [];
    if (assignees.length === 0) return true; // non assignée → toujours visible
    const ids = new Set(selectedIds);
    return assignees.some((id) => ids.has(id));
};

export interface PlanningEntryMemberLike {
    family_member_name: string;
    participants?: Array<{ id: string }>;
}

/**
 * Horaire « qui est où » visible si au moins un participant est sélectionné.
 * Vieux payload sans ids de participants : repli sur le NOM du membre
 * historique, comparé aux noms des membres sélectionnés (passés via
 * `members`, la liste Family rechargée par la page).
 */
export const planningEntryVisible = (
    entry: PlanningEntryMemberLike,
    selectedIds: string[],
    members: Array<{ id: string; name: string }> = []
): boolean => {
    if (selectedIds.length === 0) return true;
    const ids = new Set(selectedIds);
    const participants = entry.participants ?? [];
    if (participants.length > 0) return participants.some((p) => ids.has(p.id));
    const selectedNames = new Set(members.filter((m) => ids.has(m.id)).map((m) => m.name));
    return selectedNames.has(entry.family_member_name);
};
