import { describe, expect, it } from 'vitest';
import {
    memberFilterPillStyle,
    readTaskMemberFilter,
    taskMatchesMemberFilter,
    taskMemberFilterKey,
    toggleMemberFilter,
    UNASSIGNED_MEMBER_FILTER,
    writeTaskMemberFilter,
    type MemberFilterStorage,
} from './taskMemberFilter';

const storage = (initial: Record<string, string> = {}): MemberFilterStorage & { values: Record<string, string> } => ({
    values: { ...initial },
    getItem(key) { return this.values[key] ?? null; },
    setItem(key, value) { this.values[key] = value; },
});

describe('task member filter', () => {
    it('keeps everyone visible when the selection is empty', () => {
        expect(taskMatchesMemberFilter({ assigned_to: ['a'] }, [])).toBe(true);
        expect(taskMatchesMemberFilter({ assigned_to: [] }, [])).toBe(true);
    });

    it('uses OR across members and masks unassigned tasks under a member pill', () => {
        const selected = ['a', 'b'];
        expect(taskMatchesMemberFilter({ assigned_to: ['b', 'c'] }, selected)).toBe(true);
        expect(taskMatchesMemberFilter({ assigned_to: ['c'] }, selected)).toBe(false);
        expect(taskMatchesMemberFilter({ assigned_to: [] }, selected)).toBe(false);
    });

    it('shows unassigned tasks only through their dedicated pill', () => {
        expect(taskMatchesMemberFilter({ assigned_to: [] }, [UNASSIGNED_MEMBER_FILTER])).toBe(true);
        expect(taskMatchesMemberFilter({ assigned_to: ['a'] }, [UNASSIGNED_MEMBER_FILTER])).toBe(false);
        expect(taskMatchesMemberFilter({ assigned_to: [] }, ['a', UNASSIGNED_MEMBER_FILTER])).toBe(true);
        expect(taskMatchesMemberFilter({ assigned_to: ['a'] }, ['a', UNASSIGNED_MEMBER_FILTER])).toBe(true);
    });

    it('toggles pills without duplicates', () => {
        expect(toggleMemberFilter([], 'a')).toEqual(['a']);
        expect(toggleMemberFilter(['a'], 'a')).toEqual([]);
        expect(toggleMemberFilter(['a'], 'b')).toEqual(['a', 'b']);
    });

    it('persists per account and reads missing or invalid values as empty=all', () => {
        const mem = storage();
        writeTaskMemberFilter(mem, 'u1', ['a', 'a', UNASSIGNED_MEMBER_FILTER]);
        expect(mem.values[taskMemberFilterKey('u1')]).toBe(JSON.stringify(['a', UNASSIGNED_MEMBER_FILTER]));
        expect(readTaskMemberFilter(mem, 'u1')).toEqual(['a', UNASSIGNED_MEMBER_FILTER]);
        expect(readTaskMemberFilter(mem, 'u2')).toEqual([]);
        expect(readTaskMemberFilter(storage({ [taskMemberFilterKey('u1')]: '{bad json' }), 'u1')).toEqual([]);
        expect(readTaskMemberFilter(storage({ [taskMemberFilterKey('u1')]: '{"member":"a"}' }), 'u1')).toEqual([]);
    });

    it('uses ~14% at rest and ~30% plus border when selected', () => {
        const resting = memberFilterPillStyle('#DC4A60', false, false);
        const selected = memberFilterPillStyle('#DC4A60', false, true);
        expect(resting.backgroundColor.endsWith('24')).toBe(true);
        expect(selected.backgroundColor.endsWith('4d')).toBe(true);
        expect(selected.borderColor).toBe('#DC4A60');
    });
});
