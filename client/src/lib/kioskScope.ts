/**
 * K3 — portées des sections rdv / tâches du kiosque : 'today' (défaut),
 * 'week' (7 jours glissants, aujourd'hui inclus → J+6), 'month' (30 jours
 * glissants, aujourd'hui inclus → J+29).
 */

export type KioskScope = 'today' | 'week' | 'month';

export const KIOSK_SCOPES: readonly KioskScope[] = ['today', 'week', 'month'];

/** Nombre de jours glissants couverts par la portée (aujourd'hui inclus). */
export const SCOPE_DAYS: Record<KioskScope, number> = { today: 1, week: 7, month: 30 };

const pad = (n: number) => String(n).padStart(2, '0');
export const ymd = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Dernier jour couvert par la portée (aujourd'hui + days-1). */
export const scopeEndDate = (scope: KioskScope, today: Date): Date => {
    const end = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    end.setDate(end.getDate() + SCOPE_DAYS[scope] - 1);
    return end;
};

/** Plage [start, end] à passer à GET /api/appointments (bornes horaires locales). */
export const scopeApiRange = (scope: KioskScope, today: Date): { start: string; end: string } => {
    const end = scopeEndDate(scope, today);
    return {
        start: `${ymd(today)}T00:00:00`,
        end: `${ymd(end)}T23:59:59`,
    };
};

/** Les dates d'échéance (YYYY-MM-DD) couvertes par la portée, ordre croissant. */
export const scopeDueDates = (scope: KioskScope, today: Date): string[] => {
    const days = SCOPE_DAYS[scope];
    const out: string[] = [];
    for (let i = 0; i < days; i++) {
        const d = new Date(today.getFullYear(), today.getMonth(), today.getDate());
        d.setDate(d.getDate() + i);
        out.push(ymd(d));
    }
    return out;
};

/**
 * Une tâche est dans la portée si : en retard (échéance passée — toujours
 * incluse), sans échéance (considérée comme "à faire maintenant"), ou à
 * échéance dans la fenêtre glissante de la portée. Les tâches cochées sont
 * exclues.
 */
export const taskInScope = (
    task: { due_date?: string | null; is_completed?: boolean },
    scope: KioskScope,
    today: Date
): boolean => {
    if (task.is_completed) return false;
    const due = task.due_date?.slice(0, 10);
    if (!due) return true; // sans échéance → toujours affichée
    if (due < ymd(today)) return true; // en retard → toujours incluse
    return scopeDueDates(scope, today).includes(due);
};

export interface DayGroup<T> {
    date: string; // YYYY-MM-DD
    items: T[];
}

/** Regroupe par jour (YYYY-MM-DD) trié croissant — rendu semaine/mois du kiosque. */
export const groupByDay = <T>(items: T[], getDate: (item: T) => string): Array<DayGroup<T>> => {
    const map = new Map<string, T[]>();
    for (const item of items) {
        const d = getDate(item).slice(0, 10);
        const arr = map.get(d) ?? [];
        arr.push(item);
        map.set(d, arr);
    }
    return [...map.entries()]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([date, arr]) => ({ date, items: arr }));
};
