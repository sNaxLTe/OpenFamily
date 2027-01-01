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
    {
        // Lot V: weekly planning entries can be suspended during school
        // holidays and/or public holidays. Defaults preserve the exact current
        // behaviour for every existing row and for older clients.
        id: 'snax/0002-planning-holiday-scope',
        statements: [
            `ALTER TABLE schedule_entries
             ADD COLUMN IF NOT EXISTS holiday_scope VARCHAR(16) NOT NULL DEFAULT 'always'
             CHECK (holiday_scope IN ('always', 'term_only', 'holidays_only'))`,
            `ALTER TABLE schedule_entries
             ADD COLUMN IF NOT EXISTS skip_public_holidays BOOLEAN NOT NULL DEFAULT false`,
        ],
    },
    {
        // Lot V: family-scoped school holiday ranges and the family's school
        // zone. Manual ranges and official imports share this table; the
        // unique key makes repeated imports idempotent without deleting manual
        // entries. Dates are inclusive naive calendar days.
        id: 'snax/0003-school-holidays',
        statements: [
            `CREATE TABLE IF NOT EXISTS school_holidays (
                id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
                user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                start_date DATE NOT NULL,
                end_date DATE NOT NULL,
                label VARCHAR(255) NOT NULL,
                zone VARCHAR(1) NOT NULL CHECK (zone IN ('A', 'B', 'C')),
                created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                CONSTRAINT school_holidays_dates_check CHECK (end_date >= start_date),
                CONSTRAINT school_holidays_unique UNIQUE (user_id, start_date, end_date, label, zone)
            )`,
            `CREATE INDEX IF NOT EXISTS idx_school_holidays_user_dates
             ON school_holidays(user_id, zone, start_date, end_date)`,
            `ALTER TABLE users
             ADD COLUMN IF NOT EXISTS school_zone VARCHAR(1) NOT NULL DEFAULT 'B'
             CHECK (school_zone IN ('A', 'B', 'C'))`,
        ],
    },
    {
        // Page Récurrentes: one real-day journal entry per task and family
        // calendar day. user_id records WHO checked the task; family scoping
        // comes through task_id → tasks.user_id. No occurrence is materialized.
        id: 'snax/0004-task-completions',
        statements: [
            `CREATE TABLE IF NOT EXISTS task_completions (
                task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
                user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                completed_date DATE NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                CONSTRAINT task_completions_task_date_unique UNIQUE (task_id, completed_date)
            )`,
            `CREATE INDEX IF NOT EXISTS idx_task_completions_task_date
             ON task_completions(task_id, completed_date)`,
        ],
    },
    {
        // Lot W (W6): optional estimated duration for a task. NULL preserves
        // the exact behaviour of every existing row and older client.
        id: 'snax/0005-tasks-estimated-minutes',
        statements: [
            `ALTER TABLE tasks
             ADD COLUMN IF NOT EXISTS estimated_minutes INTEGER
             CHECK (estimated_minutes IS NULL OR estimated_minutes BETWEEN 1 AND 480)`,
        ],
    },
    {
        // Budget category color overrides are a family-wide setting, stored
        // separately from custom_categories so older category saves cannot
        // strip them. NULL means automatic colors, exactly as before.
        id: 'snax/0006-budget-category-colors',
        statements: [
            'ALTER TABLE users ADD COLUMN IF NOT EXISTS custom_category_colors TEXT',
        ],
    },
    {
        // A notification carries the in-app path it should open, so the bell
        // can lead to the exact target (one birthday, one occurrence of a
        // recurring appointment) instead of a generic page. NULL keeps the
        // exact current behaviour for every existing row and for senders that
        // do not choose a path: the client falls back to the type-based route.
        id: 'snax/0007-notifications-url',
        statements: [
            'ALTER TABLE notifications ADD COLUMN IF NOT EXISTS url TEXT',
        ],
    },
];
