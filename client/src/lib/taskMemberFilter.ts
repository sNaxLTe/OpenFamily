import { softLabelStyle, type SoftLabelStyle } from './eventColor';

export const UNASSIGNED_MEMBER_FILTER = '__unassigned__';
export const taskMemberFilterKey = (userId: string) => `openfamily.taskMemberFilter.${userId}`;

export interface MemberFilterTask {
    assigned_to?: string[] | null;
}

export interface MemberFilterStorage {
    getItem: (key: string) => string | null;
    setItem: (key: string, value: string) => void;
}

/** Empty selection means everyone; otherwise membership is a multi-select OR. */
export function taskMatchesMemberFilter(task: MemberFilterTask, selectedIds: readonly string[]): boolean {
    if (selectedIds.length === 0) return true;
    const assigned = task.assigned_to ?? [];
    if (assigned.length === 0) return selectedIds.includes(UNASSIGNED_MEMBER_FILTER);
    return assigned.some((id) => selectedIds.includes(id));
}

export function toggleMemberFilter(selectedIds: readonly string[], id: string): string[] {
    return selectedIds.includes(id)
        ? selectedIds.filter((value) => value !== id)
        : [...selectedIds, id];
}

export function readTaskMemberFilter(storage: MemberFilterStorage, userId: string | undefined): string[] {
    if (!userId) return [];
    try {
        const raw = storage.getItem(taskMemberFilterKey(userId));
        if (!raw) return [];
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return [...new Set(parsed.filter((value): value is string => typeof value === 'string' && value.length > 0))];
    } catch {
        return [];
    }
}

export function writeTaskMemberFilter(
    storage: MemberFilterStorage,
    userId: string | undefined,
    selectedIds: readonly string[],
): void {
    if (!userId) return;
    try {
        storage.setItem(taskMemberFilterKey(userId), JSON.stringify([...new Set(selectedIds)]));
    } catch {
        /* Private mode or full storage: the filter simply remains session-local. */
    }
}

export type MemberPillStyle = SoftLabelStyle & { borderColor: string };

/** Unselected = color at ~14%; selected = softLabelStyle (~30%) + colored border. */
export function memberFilterPillStyle(color: string, isDark: boolean, selected: boolean): MemberPillStyle {
    const soft = softLabelStyle(color, isDark);
    if (selected) return { ...soft, borderColor: color };
    const backgroundColor = soft.backgroundColor.endsWith('4d')
        ? `${soft.backgroundColor.slice(0, -2)}24`
        : soft.backgroundColor;
    return { ...soft, backgroundColor, borderColor: 'transparent' };
}
