import { describe, expect, it } from 'vitest';
import { categoryCacheKey } from './categoryCacheKey';

describe('categoryCacheKey', () => {
    it('changes when the same account moves to another family, even with the same role', () => {
        const base = { id: 'account-1', role: 'parent', is_owner: false };
        expect(categoryCacheKey({ ...base, family_owner_id: 'family-a' })).not.toBe(
            categoryCacheKey({ ...base, family_owner_id: 'family-b' }),
        );
    });

    it('changes on logout-independent owner and role transitions', () => {
        const member = { id: 'account-1', family_owner_id: 'family-a', role: 'parent', is_owner: false };
        expect(categoryCacheKey(member)).not.toBe(categoryCacheKey({ ...member, is_owner: true }));
        expect(categoryCacheKey(member)).not.toBe(categoryCacheKey({ ...member, role: 'enfant' }));
    });

    it('keeps a stable key for the same account and family and a legacy fallback', () => {
        const current = { id: 'account-1', family_owner_id: 'family-a', role: 'parent', is_owner: false };
        expect(categoryCacheKey(current)).toBe(categoryCacheKey({ ...current }));
        expect(categoryCacheKey({ id: 'account-1', role: 'parent', is_owner: true })).toBe(
            'account-1:account-1:owner:parent',
        );
    });
});
