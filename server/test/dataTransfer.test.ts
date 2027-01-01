import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app, query, registerWithPassword, resetState, startSuite, stopSuite } from './helpers';

// Portable family export/import (routes /api/data/export + /api/data/import).
//
// Format 2.1 (this fork): the export carries the fork columns and tables that
// 2.0 omitted — budget_entries.paperless_document_id (paperless_url is NEVER
// carried: re-derived server-side on import), recurring_expenses.reminder_days,
// tasks.recurrence_anchor / recurrence_custom_value / recurrence_custom_unit /
// reminder_offset_days / reminder_time / reminder_overdue, recipes.source,
// shopping_items.store_id, users.timezone in family_settings, and the tables
// kakeibo_annual_notes, lists, list_items, shopping_stores,
// recipe_sync_deletions. Annual budget limits (month = NULL) are split into
// their own `annual_budget_limits` key so the monthly rows of `budget_limits`
// stay importable by an official image.
//
// The import accepts 1.0 / 2.0 / 2.1. The new keys and columns are read
// whenever they are present, whatever the file version (a 1.0/2.0 file simply
// does not carry them); only the budget_limits split is version-gated: 2.1
// reads `budget_limits` (monthly rows) + `annual_budget_limits` (annual rows),
// while 1.0/2.0 keep the exact old behaviour (single budget_limits key
// imported as-is, no transform).
//
// Import semantics note: rows keep their `id` and are inserted with
// ON CONFLICT DO NOTHING (upstream behaviour, unchanged). Importing an
// export into another family OF THE SAME DATABASE therefore skips every row
// whose id still exists (the source family's rows) — the real portability
// scenario is export from instance A → import into a fresh instance B, which
// the tests simulate by deleting family A after the export (see wipeFamilyA).
//
// These tests are meant to be run by the parent session (shared test database):
//   cd server && npx vitest run test/dataTransfer.test.ts

beforeAll(startSuite);
afterAll(stopSuite);

const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const get = (path: string, token: string) => request(app).get(path).set(as(token));
const post = (path: string, body: unknown, token: string) =>
    request(app).post(path).set(as(token)).send(body as object);

const PAPERLESS_BASE = 'http://paperless.test:8000';
const PAPERLESS_PUBLIC = 'https://paperless.example.com';
const PAPERLESS_TOKEN = 'test-token';

const uuid = () => crypto.randomUUID();

interface Account { token: string; user: { id: string } }

let ownerA: Account;

beforeEach(async () => {
    await resetState();
    ownerA = await registerWithPassword('a@example.org');
    process.env.PAPERLESS_URL = PAPERLESS_BASE;
    process.env.PAPERLESS_TOKEN = PAPERLESS_TOKEN;
    process.env.PAPERLESS_PUBLIC_URL = PAPERLESS_PUBLIC;
});

afterEach(() => {
    delete process.env.PAPERLESS_URL;
    delete process.env.PAPERLESS_TOKEN;
    delete process.env.PAPERLESS_PUBLIC_URL;
});

// ─── Seed of family A: one row of every fork-specific shape ──────────────────

interface SeedIds {
    memberId: string;
    taskId: string;
    recipeId: string;
    recurringId: string;
    entryId: string;
    storeId: string;
    listId: string;
}

const seedFamilyA = async (ownerId: string, token: string): Promise<SeedIds> => {
    const member = await query(
        `INSERT INTO family_members (user_id, name, color, role)
         VALUES ($1, 'Kid', '#16A34A', 'Enfant') RETURNING id`,
        [ownerId]
    );
    const memberId = member.rows[0].id as string;

    // Task with every fork recurrence/reminder column set.
    const task = await query(
        `INSERT INTO tasks (
             user_id, title, description, due_date, frequency, assigned_to, points, category,
             recurrence_anchor, recurrence_custom_value, recurrence_custom_unit,
             reminder_offset_days, reminder_time, reminder_overdue
         ) VALUES ($1, 'Sortir les poubelles', 'Le mardi soir', '2026-03-15 09:00:00',
                   'Personnalisé', $2::jsonb, 5, 'Maison',
                   'completion', 10, 'days', 3, '09:30', true)
         RETURNING id`,
        [ownerId, JSON.stringify([memberId])]
    );

    // Recipe owned by the Mealie sync (snax/0001) + its deletion tombstone.
    const recipe = await query(
        `INSERT INTO recipes (user_id, name, category, description, ingredients, instructions, tags, source)
         VALUES ($1, 'Gratin dauphinois', 'Plat', 'Gratin crémeux',
                 '["250 g pâtes", "200 g lardons"]'::jsonb, '["Faire cuire 10 minutes"]'::jsonb,
                 '["famille"]'::jsonb, 'mealie')
         RETURNING id`,
        [ownerId]
    );
    await query(
        `INSERT INTO recipe_sync_deletions (user_id, source, name)
         VALUES ($1, 'mealie', 'Soupe oubliée')`,
        [ownerId]
    );

    // Recurring expense with a budget reminder (annual/0001).
    const recurring = await query(
        `INSERT INTO recurring_expenses (
             user_id, label, amount, category, debit_day, is_expense,
             start_date, recurrence_frequency, recurrence_interval, reminder_days
         ) VALUES ($1, 'Loyer', 800, 'Maison', 5, true, '2026-01-05', 'monthly', 1, 5)
         RETURNING id`,
        [ownerId]
    );

    // Budget entry linked to a Paperless document THROUGH THE API, so the
    // stored paperless_url is the server-derived one.
    const entryRes = await post('/api/budget/entries', {
        category: 'Courses',
        amount: 42.5,
        description: 'Facture épicerie',
        date: '2026-03-01',
        is_expense: true,
        paperless_document_id: 42,
    }, token);
    expect(entryRes.status).toBe(200);
    expect(entryRes.body.data.paperless_document_id).toBe(42);
    expect(entryRes.body.data.paperless_url).toBe(`${PAPERLESS_PUBLIC}/documents/42`);
    const entryId = entryRes.body.data.id as string;

    // One monthly limit and one annual limit (month = NULL, annual/0002).
    await query(
        `INSERT INTO budget_limits (user_id, category, monthly_limit, month, year)
         VALUES ($1, 'Courses', 300, 3, 2026)`,
        [ownerId]
    );
    await query(
        `INSERT INTO budget_limits (user_id, category, monthly_limit, month, year)
         VALUES ($1, 'Courses', 3000, NULL, 2026)`,
        [ownerId]
    );

    // Shopping store (annual/0010) + an item in that store tab.
    const store = await query(
        `INSERT INTO shopping_stores (user_id, name, icon, position)
         VALUES ($1, 'Lidl', '🛒', 1) RETURNING id`,
        [ownerId]
    );
    const storeId = store.rows[0].id as string;
    await query(
        `INSERT INTO shopping_items (user_id, name, category, quantity, unit, store_id)
         VALUES ($1, 'Lait', 'Frais', 2, 'L', $2)`,
        [ownerId, storeId]
    );

    // List (annual/0009) + one checked item.
    const list = await query(
        `INSERT INTO lists (user_id, name, icon, created_by)
         VALUES ($1, 'Valise', '🎒', $2) RETURNING id`,
        [ownerId, memberId]
    );
    const listId = list.rows[0].id as string;
    await query(
        `INSERT INTO list_items (list_id, text, category, checked, checked_by, checked_at, position, created_by)
         VALUES ($1, 'Maillot de bain', 'Vêtements', true, $2, '2026-03-01T10:00:00Z', 1, $2)`,
        [listId, memberId]
    );

    // End-of-year Kakeibo note (annual/0004) and the family timezone (core/0011).
    await query(
        `INSERT INTO kakeibo_annual_notes (user_id, year, notes)
         VALUES ($1, 2026, 'Bilan positif : 1200 € épargnés')`,
        [ownerId]
    );
    await query(`UPDATE users SET timezone = 'Europe/Paris' WHERE id = $1`, [ownerId]);

    return {
        memberId,
        taskId: task.rows[0].id as string,
        recipeId: recipe.rows[0].id as string,
        recurringId: recurring.rows[0].id as string,
        entryId,
        storeId,
        listId,
    };
};

const exportFamilyA = async (token: string): Promise<any> => {
    const res = await get('/api/data/export', token);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    return res.body.data;
};

// A portable export keeps the rows' primary keys and the import inserts with
// ON CONFLICT DO NOTHING (upstream semantics, unchanged). Importing family
// A's export into family B OF THE SAME DATABASE would therefore silently skip
// every row whose id still exists — family A's own rows. The real scenario is
// export from instance A → import into a FRESH instance B, so the tests
// simulate it by deleting family A (ON DELETE CASCADE removes all its rows)
// after the export and before the import. The export file itself is already
// captured and unaffected.
const wipeFamilyA = async (): Promise<void> => {
    await query('DELETE FROM users WHERE id = $1', [ownerA.user.id]);
};

const importInto = async (file: unknown, token: string) =>
    post('/api/data/import', file, token);

// ─── Export shape ────────────────────────────────────────────────────────────

describe('export portable 2.1', () => {
    it('exporte la version 2.1 avec les nouvelles clés, colonnes fork et limites séparées', async () => {
        const ids = await seedFamilyA(ownerA.user.id, ownerA.token);
        const data = await exportFamilyA(ownerA.token);

        expect(data.format).toBe('openfamily-portable');
        expect(data.version).toBe('2.1');

        // New top-level keys.
        for (const key of [
            'annual_budget_limits', 'kakeibo_annual_notes', 'lists', 'list_items',
            'shopping_stores', 'recipe_sync_deletions',
        ]) {
            expect(data[key], `clé ${key}`).toBeDefined();
        }
        expect(data.annual_budget_limits).toHaveLength(1);
        expect(data.kakeibo_annual_notes).toHaveLength(1);
        expect(data.lists).toHaveLength(1);
        expect(data.list_items).toHaveLength(1);
        expect(data.shopping_stores).toHaveLength(1);
        expect(data.recipe_sync_deletions).toHaveLength(1);

        // Limits split: monthly rows only in budget_limits, annual rows only
        // in annual_budget_limits.
        expect(data.budget_limits).toHaveLength(1);
        expect(data.budget_limits.every((r: any) => r.month !== null && r.month !== undefined)).toBe(true);
        expect(data.annual_budget_limits.every((r: any) => r.month === null)).toBe(true);

        // family_settings carries the IANA timezone.
        expect(data.family_settings.timezone).toBe('Europe/Paris');

        // Fork columns on the exported rows.
        const task = data.tasks.find((t: any) => t.id === ids.taskId);
        expect(task.recurrence_anchor).toBe('completion');
        expect(task.recurrence_custom_value).toBe(10);
        expect(task.recurrence_custom_unit).toBe('days');
        expect(task.reminder_offset_days).toBe(3);
        expect(task.reminder_time).toBe('09:30');
        expect(task.reminder_overdue).toBe(true);

        const recipe = data.recipes.find((r: any) => r.id === ids.recipeId);
        expect(recipe.source).toBe('mealie');

        const recurring = data.recurring_expenses.find((r: any) => r.id === ids.recurringId);
        expect(recurring.reminder_days).toBe(5);

        const item = data.shopping_items.find((i: any) => i.store_id === ids.storeId);
        expect(item).toBeDefined();

        // Feature 13: the document id travels, the URL does NOT.
        const entry = data.budget_entries.find((e: any) => e.id === ids.entryId);
        expect(entry.paperless_document_id).toBe(42);
        expect('paperless_url' in entry).toBe(false);

        // Technical exclusions are documented in the file itself.
        expect(data.exclusions).toContain('paperless_document_urls_re_derived_on_import');
        expect(data.exclusions).toContain('reminder_idempotence_logs');
        expect(data.exclusions).toContain('annual_reminder_outbox_and_push_outbox_delivery_state');
    });
});

// ─── Full round-trip A → export → B → import ─────────────────────────────────

describe('round-trip 2.1 famille A → export → famille B → import', () => {
    it('restitue chaque champ fork à l identique dans la famille cible', async () => {
        const ids = await seedFamilyA(ownerA.user.id, ownerA.token);
        const data = await exportFamilyA(ownerA.token);
        await wipeFamilyA();

        const ownerB = await registerWithPassword('b@example.org');
        const res = await importInto(data, ownerB.token);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.data.version).toBe('2.1');

        const B = ownerB.user.id;

        // Family member (ids are preserved, ownership re-keyed to B).
        const members = (await query('SELECT * FROM family_members WHERE user_id = $1', [B])).rows;
        expect(members).toHaveLength(1);
        expect(members[0].id).toBe(ids.memberId);
        expect(members[0].name).toBe('Kid');

        // Task: every fork column, field by field.
        const tasks = (await query('SELECT * FROM tasks WHERE user_id = $1', [B])).rows;
        expect(tasks).toHaveLength(1);
        const t = tasks[0];
        expect(t.id).toBe(ids.taskId);
        expect(t.title).toBe('Sortir les poubelles');
        expect(t.description).toBe('Le mardi soir');
        expect(t.due_date).toBe('2026-03-15T09:00:00');
        expect(t.frequency).toBe('Personnalisé');
        expect(t.recurrence_anchor).toBe('completion');
        expect(t.recurrence_custom_value).toBe(10);
        expect(t.recurrence_custom_unit).toBe('days');
        expect(t.reminder_offset_days).toBe(3);
        expect(t.reminder_time).toBe('09:30');
        expect(t.reminder_overdue).toBe(true);
        expect(t.assigned_to).toEqual([ids.memberId]);
        expect(t.points).toBe(5);
        expect(t.category).toBe('Maison');

        // Recipe + sync tombstone.
        const recipes = (await query('SELECT * FROM recipes WHERE user_id = $1', [B])).rows;
        expect(recipes).toHaveLength(1);
        expect(recipes[0].name).toBe('Gratin dauphinois');
        expect(recipes[0].source).toBe('mealie');
        expect(recipes[0].ingredients).toEqual(['250 g pâtes', '200 g lardons']);
        expect(recipes[0].instructions).toEqual(['Faire cuire 10 minutes']);
        expect(recipes[0].tags).toEqual(['famille']);

        const tombstones = (await query('SELECT * FROM recipe_sync_deletions WHERE user_id = $1', [B])).rows;
        expect(tombstones).toHaveLength(1);
        expect(tombstones[0].source).toBe('mealie');
        expect(tombstones[0].name).toBe('Soupe oubliée');

        // Recurring expense with its reminder offset.
        const recurring = (await query('SELECT * FROM recurring_expenses WHERE user_id = $1', [B])).rows;
        expect(recurring).toHaveLength(1);
        expect(recurring[0].label).toBe('Loyer');
        expect(Number(recurring[0].amount)).toBe(800);
        expect(recurring[0].debit_day).toBe(5);
        expect(recurring[0].start_date).toBe('2026-01-05');
        expect(recurring[0].recurrence_frequency).toBe('monthly');
        expect(recurring[0].reminder_days).toBe(5);

        // Budget entry: document id kept, URL re-derived by the target server.
        const entries = (await query('SELECT * FROM budget_entries WHERE user_id = $1', [B])).rows;
        expect(entries).toHaveLength(1);
        expect(entries[0].category).toBe('Courses');
        expect(Number(entries[0].amount)).toBe(42.5);
        expect(entries[0].date).toBe('2026-03-01');
        expect(entries[0].paperless_document_id).toBe(42);
        expect(entries[0].paperless_url).toBe(`${PAPERLESS_PUBLIC}/documents/42`);

        // Both kinds of limits.
        const limits = (await query(
            'SELECT * FROM budget_limits WHERE user_id = $1 ORDER BY month NULLS LAST', [B]
        )).rows;
        expect(limits).toHaveLength(2);
        expect(limits[0].month).toBe(3);
        expect(Number(limits[0].monthly_limit)).toBe(300);
        expect(limits[0].year).toBe(2026);
        expect(limits[1].month).toBeNull();
        expect(Number(limits[1].monthly_limit)).toBe(3000);
        expect(limits[1].year).toBe(2026);

        // Shopping store + item link.
        const stores = (await query('SELECT * FROM shopping_stores WHERE user_id = $1', [B])).rows;
        expect(stores).toHaveLength(1);
        expect(stores[0].id).toBe(ids.storeId);
        expect(stores[0].name).toBe('Lidl');
        expect(stores[0].icon).toBe('🛒');
        expect(stores[0].position).toBe(1);
        const shopItems = (await query('SELECT * FROM shopping_items WHERE user_id = $1', [B])).rows;
        expect(shopItems).toHaveLength(1);
        expect(shopItems[0].name).toBe('Lait');
        expect(Number(shopItems[0].quantity)).toBe(2);
        expect(shopItems[0].unit).toBe('L');
        expect(shopItems[0].store_id).toBe(ids.storeId);

        // List + item, with member references intact.
        const lists = (await query('SELECT * FROM lists WHERE user_id = $1', [B])).rows;
        expect(lists).toHaveLength(1);
        expect(lists[0].id).toBe(ids.listId);
        expect(lists[0].name).toBe('Valise');
        expect(lists[0].icon).toBe('🎒');
        expect(lists[0].created_by).toBe(ids.memberId);
        const listItems = (await query(
            `SELECT li.* FROM list_items li JOIN lists l ON l.id = li.list_id WHERE l.user_id = $1`,
            [B]
        )).rows;
        expect(listItems).toHaveLength(1);
        expect(listItems[0].text).toBe('Maillot de bain');
        expect(listItems[0].category).toBe('Vêtements');
        expect(listItems[0].checked).toBe(true);
        expect(listItems[0].checked_by).toBe(ids.memberId);
        expect(listItems[0].checked_at).not.toBeNull();
        expect(listItems[0].position).toBe(1);
        expect(listItems[0].created_by).toBe(ids.memberId);

        // Kakeibo annual note.
        const notes = (await query('SELECT * FROM kakeibo_annual_notes WHERE user_id = $1', [B])).rows;
        expect(notes).toHaveLength(1);
        expect(notes[0].year).toBe(2026);
        expect(notes[0].notes).toBe('Bilan positif : 1200 € épargnés');

        // Family timezone on the target owner.
        const user = (await query('SELECT timezone FROM users WHERE id = $1', [B])).rows[0];
        expect(user.timezone).toBe('Europe/Paris');
    });

    it('double import idempotent : aucun doublon, compteurs à zéro', async () => {
        await seedFamilyA(ownerA.user.id, ownerA.token);
        const data = await exportFamilyA(ownerA.token);
        await wipeFamilyA();

        const ownerB = await registerWithPassword('b@example.org');
        const first = await importInto(data, ownerB.token);
        expect(first.status).toBe(200);

        const countRows = async () => {
            const B = ownerB.user.id;
            const tables = [
                'family_members', 'tasks', 'recipes', 'recipe_sync_deletions',
                'recurring_expenses', 'budget_entries', 'budget_limits',
                'shopping_stores', 'shopping_items', 'lists', 'kakeibo_annual_notes',
            ];
            const counts: Record<string, number> = {};
            for (const table of tables) {
                const r = await query(`SELECT COUNT(*)::int AS n FROM ${table} WHERE user_id = $1`, [B]);
                counts[table] = r.rows[0].n;
            }
            const items = await query(
                `SELECT COUNT(*)::int AS n FROM list_items li
                 JOIN lists l ON l.id = li.list_id WHERE l.user_id = $1`,
                [B]
            );
            counts.list_items = items.rows[0].n;
            return counts;
        };

        const before = await countRows();
        // Non-vacuous: the first import must actually have inserted the rows.
        expect(before.family_members).toBe(1);
        expect(before.tasks).toBe(1);
        expect(before.budget_limits).toBe(2);
        expect(before.lists).toBe(1);
        expect(before.list_items).toBe(1);
        expect(before.shopping_stores).toBe(1);
        expect(before.kakeibo_annual_notes).toBe(1);
        const second = await importInto(data, ownerB.token);
        expect(second.status).toBe(200);
        expect(second.body.success).toBe(true);
        const after = await countRows();
        expect(after).toEqual(before);

        // Every re-insert hit a conflict and was skipped.
        const imported = second.body.data.imported;
        for (const key of [
            'family_members', 'tasks', 'recipes', 'recipe_sync_deletions',
            'recurring_expenses', 'budget_entries', 'budget_limits',
            'shopping_stores', 'shopping_items', 'lists', 'list_items',
            'kakeibo_annual_notes',
        ]) {
            expect(imported[key] ?? 0, `compteur ${key}`).toBe(0);
        }
    });
});

// ─── Feature 13: paperless_url is never taken from the file ─────────────────

describe('paperless à l import', () => {
    it('ignore le paperless_url du fichier et re-dérive depuis la config du serveur cible', async () => {
        await seedFamilyA(ownerA.user.id, ownerA.token);
        const data = await exportFamilyA(ownerA.token);
        await wipeFamilyA();

        // Tamper: inject arbitrary URLs into the file.
        for (const entry of data.budget_entries) {
            entry.paperless_url = 'https://evil.example/steal';
        }
        data.budget_entries.push({
            id: uuid(),
            user_id: ownerA.user.id,
            category: 'Courses',
            amount: 10,
            description: 'Autre facture',
            date: '2026-03-02',
            is_expense: true,
            paperless_document_id: 77,
            paperless_url: 'https://evil.example/77',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
        });

        const ownerC = await registerWithPassword('c@example.org');
        const res = await importInto(data, ownerC.token);
        expect(res.status).toBe(200);

        const entries = (await query(
            'SELECT * FROM budget_entries WHERE user_id = $1 ORDER BY date', [ownerC.user.id]
        )).rows;
        expect(entries).toHaveLength(2);
        expect(entries[0].paperless_document_id).toBe(42);
        expect(entries[0].paperless_url).toBe(`${PAPERLESS_PUBLIC}/documents/42`);
        expect(entries[1].paperless_document_id).toBe(77);
        expect(entries[1].paperless_url).toBe(`${PAPERLESS_PUBLIC}/documents/77`);
        for (const entry of entries) {
            expect(entry.paperless_url).not.toContain('evil.example');
        }
    });

    it('garde paperless_document_id mais laisse paperless_url NULL quand Paperless n est pas configuré sur la cible', async () => {
        // Source family had Paperless configured; the target does not.
        await query(
            `INSERT INTO budget_entries (user_id, category, amount, description, date, is_expense, paperless_document_id, paperless_url)
             VALUES ($1, 'Courses', 42.5, 'Facture', '2026-03-01', true, 42, 'https://old.example/documents/42')`,
            [ownerA.user.id]
        );
        const data = await exportFamilyA(ownerA.token);
        await wipeFamilyA();
        delete process.env.PAPERLESS_URL;
        delete process.env.PAPERLESS_TOKEN;
        delete process.env.PAPERLESS_PUBLIC_URL;

        const ownerD = await registerWithPassword('d@example.org');
        const res = await importInto(data, ownerD.token);
        expect(res.status).toBe(200);

        const entries = (await query('SELECT * FROM budget_entries WHERE user_id = $1', [ownerD.user.id])).rows;
        expect(entries).toHaveLength(1);
        expect(entries[0].paperless_document_id).toBe(42);
        expect(entries[0].paperless_url).toBeNull();
    });

    it('ignore un paperless_document_id invalide sans faire échouer l import', async () => {
        const file = {
            format: 'openfamily-portable',
            version: '2.1',
            budget_entries: [
                { id: uuid(), category: 'X', amount: 10, date: '2026-01-01', is_expense: true, paperless_document_id: -3 },
                { id: uuid(), category: 'X', amount: 11, date: '2026-01-02', is_expense: true, paperless_document_id: 'abc' },
                { id: uuid(), category: 'X', amount: 12, date: '2026-01-03', is_expense: true, paperless_document_id: 0 },
                { id: uuid(), category: 'X', amount: 13, date: '2026-01-04', is_expense: true, paperless_document_id: 7 },
            ],
        };
        const owner = await registerWithPassword('invalidpaperless@example.org');
        const res = await importInto(file, owner.token);
        expect(res.status).toBe(200);

        const entries = (await query(
            'SELECT * FROM budget_entries WHERE user_id = $1 ORDER BY date', [owner.user.id]
        )).rows;
        expect(entries).toHaveLength(4);
        expect(entries[0].paperless_document_id).toBeNull();
        expect(entries[0].paperless_url).toBeNull();
        expect(entries[1].paperless_document_id).toBeNull();
        expect(entries[2].paperless_document_id).toBeNull();
        expect(entries[3].paperless_document_id).toBe(7);
        expect(entries[3].paperless_url).toBe(`${PAPERLESS_PUBLIC}/documents/7`);
    });
});

// ─── Legacy imports ─────────────────────────────────────────────────────────

describe('import legacy', () => {
    it('importe un export 2.0 sans les nouvelles clés en conservant l ancien comportement', async () => {
        await seedFamilyA(ownerA.user.id, ownerA.token);
        const data = await exportFamilyA(ownerA.token);
        await wipeFamilyA();

        // Rebuild what a 2.0 file looked like: no new keys, no fork columns,
        // and ALL limits (monthly + annual) in the single budget_limits key,
        // like the old SELECT * export produced.
        const legacy = JSON.parse(JSON.stringify(data));
        legacy.version = '2.0';
        delete legacy.annual_budget_limits;
        delete legacy.kakeibo_annual_notes;
        delete legacy.lists;
        delete legacy.list_items;
        delete legacy.shopping_stores;
        delete legacy.recipe_sync_deletions;
        delete legacy.family_settings.timezone;
        legacy.budget_limits = [...data.budget_limits, ...data.annual_budget_limits];
        for (const t of legacy.tasks) {
            delete t.recurrence_anchor;
            delete t.recurrence_custom_value;
            delete t.recurrence_custom_unit;
            delete t.reminder_offset_days;
            delete t.reminder_time;
            delete t.reminder_overdue;
        }
        for (const r of legacy.recipes) delete r.source;
        for (const s of legacy.shopping_items) delete s.store_id;
        for (const r of legacy.recurring_expenses) delete r.reminder_days;
        for (const e of legacy.budget_entries) delete e.paperless_document_id;

        const ownerL = await registerWithPassword('legacy@example.org');
        const res = await importInto(legacy, ownerL.token);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        const L = ownerL.user.id;

        // Old behaviour on limits: the single key is imported as-is, so the
        // annual row (month NULL) comes through too.
        const limits = (await query(
            'SELECT * FROM budget_limits WHERE user_id = $1 ORDER BY month NULLS LAST', [L]
        )).rows;
        expect(limits).toHaveLength(2);
        expect(limits[0].month).toBe(3);
        expect(limits[1].month).toBeNull();

        // Fork columns absent from the file take their database defaults.
        const tasks = (await query('SELECT * FROM tasks WHERE user_id = $1', [L])).rows;
        expect(tasks).toHaveLength(1);
        expect(tasks[0].recurrence_anchor).toBeNull();
        expect(tasks[0].recurrence_custom_value).toBeNull();
        expect(tasks[0].recurrence_custom_unit).toBeNull();
        expect(tasks[0].reminder_offset_days).toBeNull();
        expect(tasks[0].reminder_time).toBeNull();
        expect(tasks[0].reminder_overdue).toBe(false);

        const recipes = (await query('SELECT source FROM recipes WHERE user_id = $1', [L])).rows;
        expect(recipes[0].source).toBeNull();

        const shopItems = (await query('SELECT store_id FROM shopping_items WHERE user_id = $1', [L])).rows;
        expect(shopItems[0].store_id).toBeNull();

        const recurring = (await query('SELECT reminder_days FROM recurring_expenses WHERE user_id = $1', [L])).rows;
        expect(recurring[0].reminder_days).toBeNull();

        const entries = (await query('SELECT paperless_document_id FROM budget_entries WHERE user_id = $1', [L])).rows;
        expect(entries[0].paperless_document_id).toBeNull();

        // New tables: nothing imported.
        for (const table of ['lists', 'shopping_stores', 'kakeibo_annual_notes', 'recipe_sync_deletions']) {
            const r = await query(`SELECT COUNT(*)::int AS n FROM ${table} WHERE user_id = $1`, [L]);
            expect(r.rows[0].n, table).toBe(0);
        }

        // Timezone untouched (absent from the file).
        const user = (await query('SELECT timezone FROM users WHERE id = $1', [L])).rows[0];
        expect(user.timezone).toBeNull();
    });

    it('accepte toujours un export 1.0 minimal', async () => {
        const file = {
            format: 'openfamily-portable',
            version: '1.0',
            family_members: [{ id: uuid(), name: 'Mamie' }],
        };
        const owner = await registerWithPassword('v10@example.org');
        const res = await importInto(file, owner.token);
        expect(res.status).toBe(200);
        const members = (await query('SELECT * FROM family_members WHERE user_id = $1', [owner.user.id])).rows;
        expect(members).toHaveLength(1);
        expect(members[0].name).toBe('Mamie');
    });

    it('refuse une version non supportée', async () => {
        const owner = await registerWithPassword('future@example.org');
        const res = await importInto({ format: 'openfamily-portable', version: '3.0' }, owner.token);
        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
    });
});

// ─── Monthly + annual limits under 2.1 ──────────────────────────────────────

describe('limites mensuelles et annuelles en 2.1', () => {
    it('lit les deux clés budget_limits et annual_budget_limits', async () => {
        const file = {
            format: 'openfamily-portable',
            version: '2.1',
            budget_limits: [
                { id: uuid(), category: 'Courses', monthly_limit: 300, month: 3, year: 2026 },
                // Strict 2.1 contract: an annual row does not belong in the
                // monthly key and is ignored there.
                { id: uuid(), category: 'Bad', monthly_limit: 10, month: null, year: 2026 },
                { id: uuid(), category: 'Bad', monthly_limit: 10, month: 13, year: 2026 },
            ],
            annual_budget_limits: [
                { id: uuid(), category: 'Courses', monthly_limit: 3000, year: 2026 },
            ],
        };
        const owner = await registerWithPassword('limits@example.org');
        const res = await importInto(file, owner.token);
        expect(res.status).toBe(200);

        const limits = (await query(
            'SELECT * FROM budget_limits WHERE user_id = $1 ORDER BY month NULLS LAST', [owner.user.id]
        )).rows;
        expect(limits).toHaveLength(2);
        expect(limits[0].category).toBe('Courses');
        expect(limits[0].month).toBe(3);
        expect(Number(limits[0].monthly_limit)).toBe(300);
        expect(limits[1].category).toBe('Courses');
        expect(limits[1].month).toBeNull();
        expect(Number(limits[1].monthly_limit)).toBe(3000);

        // Re-import: the unique indexes (monthly + partial annual) make it a no-op.
        const again = await importInto(file, owner.token);
        expect(again.status).toBe(200);
        expect(again.body.data.imported.budget_limits ?? 0).toBe(0);
        const after = (await query('SELECT COUNT(*)::int AS n FROM budget_limits WHERE user_id = $1', [owner.user.id])).rows[0].n;
        expect(after).toBe(2);
    });
});

// ─── Family timezone ────────────────────────────────────────────────────────

describe('timezone dans family_settings', () => {
    it('canonise un fuseau IANA valide et ignore un fuseau invalide', async () => {
        const owner = await registerWithPassword('tz@example.org');

        const valid = await importInto({
            format: 'openfamily-portable',
            version: '2.1',
            family_settings: { timezone: 'europe/paris' },
        }, owner.token);
        expect(valid.status).toBe(200);
        let row = (await query('SELECT timezone FROM users WHERE id = $1', [owner.user.id])).rows[0];
        expect(row.timezone).toBe('Europe/Paris');

        const invalid = await importInto({
            format: 'openfamily-portable',
            version: '2.1',
            family_settings: { timezone: 'Mars/Olympus_Mons' },
        }, owner.token);
        expect(invalid.status).toBe(200);
        row = (await query('SELECT timezone FROM users WHERE id = $1', [owner.user.id])).rows[0];
        expect(row.timezone).toBe('Europe/Paris');
    });

    it('efface le fuseau quand le fichier porte timezone null', async () => {
        const owner = await registerWithPassword('tzclear@example.org');
        await query(`UPDATE users SET timezone = 'Europe/Paris' WHERE id = $1`, [owner.user.id]);

        const res = await importInto({
            format: 'openfamily-portable',
            version: '2.1',
            family_settings: { timezone: null },
        }, owner.token);
        expect(res.status).toBe(200);
        const row = (await query('SELECT timezone FROM users WHERE id = $1', [owner.user.id])).rows[0];
        expect(row.timezone).toBeNull();
    });
});

// ─── Validations / ownership of the new tables ──────────────────────────────

describe('validations et ownership des nouvelles tables', () => {
    it('ignore les références hors famille et assainit les valeurs invalides', async () => {
        const myList = uuid();
        const myStore = uuid();
        const foreignList = uuid();
        const foreignStore = uuid();
        const foreignMember = uuid();

        const file = {
            format: 'openfamily-portable',
            version: '2.1',
            lists: [
                // Unknown icon → default; unknown created_by → NULL.
                { id: myList, name: 'Liste A', icon: '🦄', created_by: foreignMember },
                // Name over the base CHECK bound → row dropped, not fatal.
                { id: uuid(), name: 'x'.repeat(121), icon: '📝' },
            ],
            list_items: [
                { id: uuid(), list_id: myList, text: 'Ok', position: 1, created_by: foreignMember, checked_by: foreignMember },
                // Orphan list_id → dropped.
                { id: uuid(), list_id: foreignList, text: 'Orphelin', position: 1 },
                // Empty text → dropped.
                { id: uuid(), list_id: myList, text: '   ', position: 2 },
                // Missing position → sequential fallback.
                { id: uuid(), list_id: myList, text: 'Sans position' },
            ],
            shopping_stores: [
                { id: myStore, name: 'Store', icon: '🦄', position: 1 },
            ],
            shopping_items: [
                { id: uuid(), name: 'Pain', category: 'Frais', store_id: foreignStore },
                { id: uuid(), name: 'Lait', category: 'Frais', store_id: myStore },
            ],
        };

        const owner = await registerWithPassword('ownership@example.org');
        const res = await importInto(file, owner.token);
        expect(res.status).toBe(200);
        const O = owner.user.id;

        const lists = (await query('SELECT * FROM lists WHERE user_id = $1', [O])).rows;
        expect(lists).toHaveLength(1);
        expect(lists[0].name).toBe('Liste A');
        expect(lists[0].icon).toBe('📝');
        expect(lists[0].created_by).toBeNull();

        const items = (await query(
            `SELECT li.* FROM list_items li JOIN lists l ON l.id = li.list_id WHERE l.user_id = $1 ORDER BY li.text`,
            [O]
        )).rows;
        expect(items).toHaveLength(2);
        const ok = items.find((i: any) => i.text === 'Ok');
        expect(ok.created_by).toBeNull();
        expect(ok.checked_by).toBeNull();
        expect(ok.position).toBe(1);
        const noPos = items.find((i: any) => i.text === 'Sans position');
        expect(Number.isInteger(noPos.position) && noPos.position >= 1).toBe(true);

        const stores = (await query('SELECT * FROM shopping_stores WHERE user_id = $1', [O])).rows;
        expect(stores).toHaveLength(1);
        expect(stores[0].icon).toBe('🛒');

        const shopItems = (await query('SELECT * FROM shopping_items WHERE user_id = $1 ORDER BY name', [O])).rows;
        expect(shopItems).toHaveLength(2);
        expect(shopItems[0].name).toBe('Lait');
        expect(shopItems[0].store_id).toBe(myStore);
        expect(shopItems[1].name).toBe('Pain');
        expect(shopItems[1].store_id).toBeNull();
    });

    it('valide les colonnes fork des tâches sans faire échouer l import', async () => {
        const file = {
            format: 'openfamily-portable',
            version: '2.1',
            tasks: [
                {
                    id: uuid(), title: 'Valide', frequency: 'Personnalisé',
                    recurrence_anchor: 'completion', recurrence_custom_value: 10, recurrence_custom_unit: 'days',
                    reminder_offset_days: 3, reminder_time: '09:30', reminder_overdue: true,
                },
                {
                    // Out-of-range values → nulled, row kept (the base CHECKs
                    // would otherwise roll back the whole import).
                    id: uuid(), title: 'Invalide', frequency: 'Personnalisé',
                    recurrence_anchor: 'Mars', recurrence_custom_value: 9999, recurrence_custom_unit: 'days',
                    reminder_offset_days: 42, reminder_time: '25:99', reminder_overdue: 'oui',
                },
                {
                    // Custom interval on a non-Personnalisé frequency → nulled pair.
                    id: uuid(), title: 'Hors sujet', frequency: 'Mensuel',
                    recurrence_custom_value: 5, recurrence_custom_unit: 'days',
                },
            ],
        };
        const owner = await registerWithPassword('taskcols@example.org');
        const res = await importInto(file, owner.token);
        expect(res.status).toBe(200);

        const tasks = (await query('SELECT * FROM tasks WHERE user_id = $1 ORDER BY title', [owner.user.id])).rows;
        expect(tasks).toHaveLength(3);

        const valid = tasks.find((t: any) => t.title === 'Valide');
        expect(valid.recurrence_anchor).toBe('completion');
        expect(valid.recurrence_custom_value).toBe(10);
        expect(valid.recurrence_custom_unit).toBe('days');
        expect(valid.reminder_offset_days).toBe(3);
        expect(valid.reminder_time).toBe('09:30');
        expect(valid.reminder_overdue).toBe(true);

        const invalid = tasks.find((t: any) => t.title === 'Invalide');
        expect(invalid.recurrence_anchor).toBeNull();
        expect(invalid.recurrence_custom_value).toBeNull();
        expect(invalid.recurrence_custom_unit).toBeNull();
        expect(invalid.reminder_offset_days).toBeNull();
        expect(invalid.reminder_time).toBeNull();
        expect(invalid.reminder_overdue).toBe(false);

        const offTopic = tasks.find((t: any) => t.title === 'Hors sujet');
        expect(offTopic.recurrence_custom_value).toBeNull();
        expect(offTopic.recurrence_custom_unit).toBeNull();
    });

    it('répare les dates calendaires impossibles au lieu de faire échouer tout le import', async () => {
        const recurringId = uuid();
        const file = {
            format: 'openfamily-portable',
            version: '2.1',
            recurring_expenses: [{
                id: recurringId,
                label: 'Date invalide',
                amount: 10,
                category: 'Courses',
                debit_day: 15,
                is_expense: true,
                start_date: '2026-02-30',
                created_at: '2026-01-10T00:00:00Z',
                recurrence_frequency: 'monthly',
                recurrence_interval: 1,
            }],
            recurring_expense_logs: [{
                id: uuid(),
                recurring_expense_id: recurringId,
                occurrence_date: '2026-02-30',
                month: 2,
                year: 2026,
                is_pointed: true,
            }],
        };
        const owner = await registerWithPassword('baddates@example.org');
        const res = await importInto(file, owner.token);
        expect(res.status).toBe(200);

        const recurring = await query(
            'SELECT start_date::text AS start_date FROM recurring_expenses WHERE id = $1 AND user_id = $2',
            [recurringId, owner.user.id]
        );
        expect(recurring.rows).toEqual([{ start_date: '2026-01-15' }]);
        const log = await query(
            'SELECT occurrence_date::text AS occurrence_date FROM recurring_expense_logs WHERE recurring_expense_id = $1 AND user_id = $2',
            [recurringId, owner.user.id]
        );
        expect(log.rows).toEqual([{ occurrence_date: '2026-02-15' }]);
    });
});
