// Fork-specific schema changes (sNaxLTe/OpenFamily). Same rules as
// coreMigrations in registry.ts: entries are appended at the end, never
// inserted, edited or removed once shipped. Kept in their own list and
// namespace ('snax/') so the upstream registry merges cleanly.
import type { Migration } from './runner';

export const forkMigrations: readonly Migration[] = [
    {
        // Lot M (vague 1). M1: recipes created by a sync carry their origin in
        // recipes.source ('mealie'), and deleting one records a tombstone in
        // recipe_sync_deletions so the next sync does not bring it back.
        // M2: the sync refreshes the tags of the recipes it owns.
        id: 'snax/0001-recipe-sync-source',
        statements: [
            'ALTER TABLE recipes ADD COLUMN IF NOT EXISTS source VARCHAR(16)',
            `CREATE TABLE IF NOT EXISTS recipe_sync_deletions (
                id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
                user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                source VARCHAR(16) NOT NULL,
                name VARCHAR(255) NOT NULL,
                deleted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                CONSTRAINT recipe_sync_deletions_key UNIQUE (user_id, source, name)
            )`,
            'CREATE INDEX IF NOT EXISTS idx_recipe_sync_deletions_user ON recipe_sync_deletions(user_id, source)',
        ],
    },
];
