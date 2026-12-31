export interface CategoryCacheUser {
    id: string;
    is_owner?: boolean;
    role?: string;
    family_owner_id?: string | null;
}

/**
 * Identity of the family-scoped category cache. The account id alone is not
 * enough: the same member can join/leave a family without changing account.
 * Older servers without family_owner_id keep the previous account-scoped
 * fallback; current servers always send the stable owner id.
 */
export const categoryCacheKey = (user: CategoryCacheUser): string =>
    [
        user.id,
        user.family_owner_id ?? user.id,
        user.is_owner ? 'owner' : 'member',
        user.role ?? '',
    ].join(':');
