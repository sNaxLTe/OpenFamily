import fs from 'node:fs';
import path from 'node:path';
import { MEAL_TYPE_VALUES } from '@openfamily/shared';

/**
 * The public description of the API, as an OpenAPI 3.1 document: what another
 * program (Home Assistant, Gladys Assistant, n8n, a script) can do with a
 * personal API token. It is served at /api/openapi.json and explained in
 * API.md.
 *
 * It describes the routes meant for other programs, not every route of the
 * apps: the ones that manage the account, the family's accounts or other
 * credentials are closed to API tokens anyway (lib/apiTokens). A test calls
 * every operation listed here against the real application, so a route that
 * is renamed or removed cannot stay in this document.
 */

type Schema = Record<string, unknown>;

const serverVersion = (): string => {
    try {
        const file = path.join(__dirname, '..', '..', 'package.json');
        return String(JSON.parse(fs.readFileSync(file, 'utf8')).version ?? '0.0.0');
    } catch {
        return '0.0.0';
    }
};

const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
const nullable = (type: string, extra: Schema = {}): Schema => ({ type: [type, 'null'], ...extra });
const uuid: Schema = { type: 'string', format: 'uuid' };

const LOCAL_TIME = "A wall-clock time in the family's time zone, without a zone: `2026-11-15T09:30:00`.";

/** `{ success: true, data: ... }`, the envelope of every answer. */
const envelope = (data: Schema): Schema => ({
    type: 'object',
    required: ['success', 'data'],
    properties: { success: { type: 'boolean', const: true }, data },
});
const ok = (description: string, data: Schema) => ({
    description,
    content: { 'application/json': { schema: envelope(data) } },
});
const errors = (...codes: number[]) =>
    Object.fromEntries(codes.map((code) => [String(code), { $ref: `#/components/responses/E${code}` }]));
const body = (schema: Schema) => ({ required: true, content: { 'application/json': { schema } } });
const idParam = { name: 'id', in: 'path', required: true, schema: uuid };

interface Operation {
    summary: string;
    tags: string[];
    description?: string;
    parameters?: unknown[];
    requestBody?: unknown;
    responses: Record<string, unknown>;
    security?: unknown[];
}

/** The operations of a plain collection: list, create, update one, delete one. */
const collection = (
    tag: string,
    one: string,
    many: string,
    schema: string,
    input: string,
    listParameters: unknown[] = [],
): Record<string, Record<string, Operation>> => ({
    '': {
        get: {
            summary: `List the ${many}`,
            tags: [tag],
            parameters: listParameters,
            responses: { 200: ok(`The ${many} of the family.`, { type: 'array', items: ref(schema) }), ...errors(401) },
        },
        post: {
            summary: `Add ${one}`,
            tags: [tag],
            requestBody: body(ref(input)),
            responses: { 200: ok(`The new entry.`, ref(schema)), ...errors(400, 401, 403) },
        },
    },
    '/{id}': {
        put: {
            summary: `Change ${one}`,
            tags: [tag],
            description: 'Send only the fields to change.',
            parameters: [idParam],
            requestBody: body(ref(input)),
            responses: { 200: ok('The entry after the change.', ref(schema)), ...errors(400, 401, 403, 404) },
        },
        delete: {
            summary: `Delete ${one}`,
            tags: [tag],
            parameters: [idParam],
            responses: { 200: { description: 'Deleted.' }, ...errors(401, 403, 404) },
        },
    },
});

const prefixed = (prefix: string, paths: Record<string, Record<string, Operation>>) =>
    Object.fromEntries(Object.entries(paths).map(([suffix, operations]) => [`${prefix}${suffix}`, operations]));

const dateRange = [
    { name: 'start_date', in: 'query', schema: { type: 'string' }, description: `Start of the range. ${LOCAL_TIME}` },
    { name: 'end_date', in: 'query', schema: { type: 'string' }, description: 'End of the range, same format.' },
];

export const buildOpenApiDocument = (): Record<string, unknown> => ({
    openapi: '3.1.0',
    info: {
        title: 'OpenFamily API',
        version: serverVersion(),
        summary: 'Read and add to a family\'s data from another program.',
        description: [
            'Authenticate with a personal API token, created by a parent in Settings, then API tokens.',
            'Send it as `Authorization: Bearer ofk_...`. A token is read-only or read-and-write, and never reaches the account itself.',
            '',
            'Every answer is `{ "success": true, "data": ... }` or `{ "success": false, "error": "..." }`.',
            'Times are stored as the family types them, with no zone; appointments also carry the same moments as instants (`start_at`, `end_at`).',
            'See API.md in the repository for the guide: real-time updates, webhooks, examples.',
        ].join('\n'),
        license: { name: 'AGPL-3.0-only', identifier: 'AGPL-3.0-only' },
    },
    servers: [{ url: '/', description: 'This OpenFamily server' }],
    security: [{ apiToken: [] }],
    tags: [
        { name: 'Account', description: 'Which account and family the token stands for.' },
        { name: 'Shopping', description: 'The shopping list.' },
        { name: 'Tasks' },
        { name: 'Appointments', description: 'The family calendar.' },
        { name: 'Meals', description: 'The meal plan.' },
        { name: 'Recipes' },
        { name: 'Family', description: 'The members of the family.' },
        { name: 'Planning', description: 'The weekly planning: work and school hours.' },
        { name: 'Notes', description: 'The family notes.' },
        { name: 'Feeds', description: 'Addresses read without a token: each carries its own.' },
    ],
    paths: {
        '/api/auth/me': {
            get: {
                summary: 'The account the token stands for',
                tags: ['Account'],
                description: 'The quickest way to check a token, and to learn the family\'s time zone.',
                responses: {
                    200: ok('The account.', { type: 'object', required: ['user'], properties: { user: ref('Account') } }),
                    ...errors(401),
                },
            },
        },
        ...prefixed('/api/shopping', collection('Shopping', 'an item', 'items', 'ShoppingItem', 'ShoppingItemInput')),
        '/api/shopping/checked/clear': {
            delete: {
                summary: 'Remove every checked item',
                tags: ['Shopping'],
                responses: { 200: { description: 'Removed.' }, ...errors(401, 403) },
            },
        },
        ...prefixed('/api/pantry', collection('Pantry', 'a product', 'products at home', 'PantryItem', 'PantryItemInput')),
        '/api/pantry/lookup/{barcode}': {
            get: {
                summary: 'Name a product from its barcode',
                tags: ['Pantry'],
                description: 'The family\'s own pantry answers first. Otherwise Open Food Facts is asked, with the digits of the barcode and nothing else.',
                parameters: [{ name: 'barcode', in: 'path', required: true, schema: { type: 'string', pattern: '^[0-9]{6,20}$' } }],
                responses: {
                    200: ok('What the barcode is the barcode of.', ref('BarcodeProduct')),
                    ...errors(400, 401, 404),
                    502: { description: 'Open Food Facts could not be asked (`lookup_unavailable`).' },
                },
            },
        },
        ...prefixed('/api/tasks', collection('Tasks', 'a task', 'tasks', 'Task', 'TaskInput')),
        '/api/tasks/completions': {
            get: {
                summary: 'Read the recurring-task journal and theoretical grid for a date range',
                tags: ['Tasks'],
                description: 'Inclusive ISO days, at most 366 days. occurrences are a theoretical projection from the current recurrence anchor, clipped at the journal deployment; completions are the real days actually checked.',
                parameters: [
                    { name: 'from', in: 'query', required: true, schema: { type: 'string', format: 'date' } },
                    { name: 'to', in: 'query', required: true, schema: { type: 'string', format: 'date' } },
                ],
                responses: { 200: ok('The recurring-task grid bundle.', ref('RecurrencesBundle')), ...errors(400, 401) },
            },
        },
        '/api/tasks/{id}/completions': {
            post: {
                summary: 'Mark a real past day on a recurring task',
                tags: ['Tasks'],
                description: 'Writes only the history journal: it does not change the current task, advance its due date or award points. The date must be strictly before today on the family clock.',
                parameters: [idParam],
                requestBody: body(ref('TaskCompletionInput')),
                responses: { 200: ok('The saved journal entry.', ref('TaskCompletion')), ...errors(400, 401, 403, 404) },
            },
        },
        '/api/tasks/{id}/completions/{date}': {
            delete: {
                summary: 'Remove a real past day from the recurring-task journal',
                tags: ['Tasks'],
                description: 'Does not change the current task. Today and future dates are rejected; use PUT /api/tasks/{id} with is_completed for today.',
                parameters: [
                    idParam,
                    { name: 'date', in: 'path', required: true, schema: { type: 'string', format: 'date' } },
                ],
                responses: {
                    200: ok('The removed journal day.', {
                        type: 'object',
                        properties: { task_id: uuid, completed_date: { type: 'string', format: 'date' } },
                    }),
                    ...errors(400, 401, 403, 404),
                },
            },
        },
        ...prefixed('/api/appointments', collection('Appointments', 'an appointment', 'appointments', 'Appointment', 'AppointmentInput', dateRange)),
        ...prefixed('/api/meal-plans', collection('Meals', 'a meal', 'planned meals', 'MealPlan', 'MealPlanInput', dateRange)),
        '/api/meals/generate': {
            post: {
                summary: 'Generate a deterministic week of meals',
                tags: ['Meals'],
                description: '`week` is the first day of the seven-day range. With `replace: false`, existing rows are preserved and only absent slots are filled; empty types are listed in `unfilled` so other types can still be filled. A 409 `empty_pool` means every selected pool is empty and a cell needs filling. With `replace: true`, only selected recipes/custom meals are replaced, notes are preserved, and each type needs at least seven recipes or 409 `pool_too_small` is returned before writes. Permissions match meal-plan editing.',
                requestBody: body(ref('MealGenerationInput')),
                responses: {
                    200: ok('The written slots, explicitly unfilled slots and pool sizes.', ref('MealGenerationResult')),
                    ...errors(400, 401, 403, 404, 409),
                },
            },
        },
        '/api/recipes': {
            get: {
                summary: 'List the recipes',
                tags: ['Recipes'],
                parameters: [
                    { name: 'category', in: 'query', schema: { type: 'string' } },
                    { name: 'difficulty', in: 'query', schema: { type: 'string' } },
                ],
                responses: { 200: ok('The recipes of the family.', { type: 'array', items: ref('Recipe') }), ...errors(401) },
            },
        },
        '/api/recipes/{id}': {
            get: {
                summary: 'One recipe',
                tags: ['Recipes'],
                parameters: [idParam],
                responses: { 200: ok('The recipe.', ref('Recipe')), ...errors(401, 404) },
            },
        },
        '/api/family': {
            get: {
                summary: 'List the family members',
                tags: ['Family'],
                description: 'The people of the family, as profiles: the ids used in `family_member_ids` and `assigned_to`.',
                responses: { 200: ok('The members.', { type: 'array', items: ref('FamilyMember') }), ...errors(401) },
            },
        },
        '/api/planning': {
            get: {
                summary: 'List the weekly planning',
                tags: ['Planning'],
                parameters: [
                    { name: 'week_start', in: 'query', schema: { type: 'string', format: 'date' }, description: 'First day of the week to read: one-off entries and cancelled dates are those of that week.' },
                    { name: 'member_id', in: 'query', schema: uuid },
                    { name: 'day_of_week', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 7 }, description: 'Monday = 1 ... Sunday = 7.' },
                ],
                responses: { 200: ok('The entries.', { type: 'array', items: ref('PlanningEntry') }), ...errors(401) },
            },
        },
        '/api/holidays': {
            get: {
                summary: 'Read public and school holidays for a year',
                tags: ['Planning'],
                parameters: [{ name: 'year', in: 'query', schema: { type: 'integer', minimum: 1583, maximum: 4099 } }],
                responses: { 200: ok('The holiday bundle for the family zone.', ref('HolidayBundle')), ...errors(400, 401) },
            },
        },
        '/api/holidays/zone': {
            put: {
                summary: 'Change the family school zone',
                tags: ['Planning'],
                requestBody: body(ref('SchoolZoneInput')),
                responses: {
                    200: ok('The new zone.', { type: 'object', properties: { zone: ref('SchoolZone') } }),
                    ...errors(400, 401, 403),
                },
            },
        },
        '/api/holidays/school': {
            get: {
                summary: 'List every manual and imported school holiday range',
                tags: ['Planning'],
                responses: { 200: ok('The family ranges.', { type: 'array', items: ref('SchoolHoliday') }), ...errors(401) },
            },
            post: {
                summary: 'Add a manual school holiday range',
                tags: ['Planning'],
                requestBody: body(ref('SchoolHolidayInput')),
                responses: { 200: ok('The saved range.', ref('SchoolHoliday')), ...errors(400, 401, 403) },
            },
        },
        '/api/holidays/school/{id}': {
            put: {
                summary: 'Change a school holiday range',
                tags: ['Planning'],
                description: 'Send only the fields to change.',
                parameters: [idParam],
                requestBody: body(ref('SchoolHolidayInput')),
                responses: {
                    200: ok('The range after the change.', ref('SchoolHoliday')),
                    ...errors(400, 401, 403, 404),
                    409: { description: 'An identical school holiday range already exists.' },
                },
            },
            delete: {
                summary: 'Delete a school holiday range',
                tags: ['Planning'],
                parameters: [idParam],
                responses: { 200: { description: 'Deleted.' }, ...errors(401, 403, 404) },
            },
        },
        '/api/holidays/import': {
            post: {
                summary: 'Import a school year from the official French calendar',
                tags: ['Planning'],
                description: 'Additive and idempotent: manual ranges are never deleted. Upstream failures return 502 before any write.',
                requestBody: body(ref('SchoolHolidayImportInput')),
                responses: {
                    200: ok('The import counts and selected zone.', ref('SchoolHolidayImportResult')),
                    ...errors(400, 401, 403),
                    502: { description: 'The official service failed or returned no usable range.' },
                },
            },
        },
        '/api/notes': {
            get: {
                summary: 'List the family notes',
                tags: ['Notes'],
                responses: { 200: ok('The notes that have not expired.', { type: 'array', items: ref('Note') }), ...errors(401) },
            },
            post: {
                summary: 'Add a note',
                tags: ['Notes'],
                requestBody: body(ref('NoteInput')),
                responses: { 200: ok('The new note.', ref('Note')), ...errors(400, 401, 403) },
            },
        },
        '/api/notes/{id}': {
            delete: {
                summary: 'Delete a note',
                tags: ['Notes'],
                parameters: [idParam],
                responses: { 200: { description: 'Deleted.' }, ...errors(401, 403, 404) },
            },
        },
        '/api/calendar/{token}/openfamily.ics': {
            get: {
                summary: 'The family calendar as an iCalendar feed',
                tags: ['Feeds'],
                description: 'For a calendar application. The address is shown in the app, on the Appointments page; its token is the key, no API token is sent. Events are instants in UTC, whole days are days, a recurring appointment is one event per occurrence.',
                security: [],
                parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }],
                responses: { 200: { description: 'The calendar.', content: { 'text/calendar': { schema: { type: 'string' } } } }, 404: { description: 'Unknown address.' } },
            },
        },
        '/api/display/{token}': {
            get: {
                summary: 'The family\'s day as a page, for a screen that cannot sign in',
                tags: ['Feeds'],
                description: 'A display link made in Settings: a complete HTML page, no script. Its token is the key, no API token is sent.',
                security: [],
                parameters: [
                    { name: 'token', in: 'path', required: true, schema: { type: 'string' } },
                    { name: 'show', in: 'query', schema: { type: 'string' }, description: 'Blocks to show, in order: schedule, meals, planning, tasks, shopping, notes.' },
                    { name: 'scale', in: 'query', schema: { type: 'number', minimum: 0.5, maximum: 2.5 } },
                    { name: 'refresh', in: 'query', schema: { type: 'integer' }, description: 'Seconds before the page reloads itself; 0 for never.' },
                    { name: 'lang', in: 'query', schema: { type: 'string' } },
                ],
                responses: { 200: { description: 'The page.', content: { 'text/html': { schema: { type: 'string' } } } }, 404: { description: 'Unknown or revoked link.' } },
            },
        },
        '/api/openapi.json': {
            get: {
                summary: 'This document',
                tags: ['Account'],
                security: [],
                responses: { 200: { description: 'The OpenAPI description of this server\'s API.', content: { 'application/json': { schema: { type: 'object' } } } } },
            },
        },
    },
    components: {
        securitySchemes: {
            apiToken: {
                type: 'http',
                scheme: 'bearer',
                bearerFormat: 'ofk_...',
                description: 'A personal API token, made by a parent in Settings, then API tokens.',
            },
        },
        responses: {
            E400: { description: 'The request is not valid.', content: { 'application/json': { schema: ref('Error') } } },
            E401: { description: 'No token, or a token that is unknown or revoked.', content: { 'application/json': { schema: ref('Error') } } },
            E403: { description: '`read_only_token`: a write with a read-only token. `api_token_forbidden`: a route closed to API tokens.', content: { 'application/json': { schema: ref('Error') } } },
            E404: { description: 'No such entry in this family.', content: { 'application/json': { schema: ref('Error') } } },
            E409: { description: '`empty_pool` when every selected non-replace pool is empty and a cell needs filling, or `pool_too_small` when replace has fewer than seven recipes; nothing was written.', content: { 'application/json': { schema: ref('Error') } } },
        },
        schemas: {
            Error: {
                type: 'object',
                required: ['success', 'error'],
                properties: { success: { type: 'boolean', const: false }, error: { type: 'string' } },
            },
            Account: {
                type: 'object',
                properties: {
                    id: uuid,
                    name: { type: 'string' },
                    email: { type: 'string' },
                    role: { type: 'string', description: '`parent` or `enfant` (child).' },
                    is_owner: { type: 'boolean' },
                    family_owner_id: { ...uuid, description: 'Stable family identity: the owner id, or own id when standalone.' },
                    language: { type: 'string' },
                    currency: { type: 'string' },
                    timezone: { type: 'string', description: 'The family\'s time zone (IANA name): the one stored times are in.', examples: ['Europe/Paris'] },
                    disabled_modules: { type: 'array', items: { type: 'string' } },
                },
            },
            ShoppingItem: {
                type: 'object',
                properties: {
                    id: uuid,
                    name: { type: 'string' },
                    category: { type: 'string' },
                    quantity: nullable('string', { description: 'A decimal number, as text.' }),
                    unit: nullable('string'),
                    price: nullable('string'),
                    notes: nullable('string'),
                    is_checked: { type: 'boolean' },
                    created_at: { type: 'string', format: 'date-time' },
                },
            },
            ShoppingItemInput: {
                type: 'object',
                description: '`name` and `category` are required to add an item.',
                properties: {
                    name: { type: 'string' },
                    category: { type: 'string', examples: ['Autre'] },
                    quantity: { type: ['number', 'string', 'null'] },
                    unit: nullable('string'),
                    price: { type: ['number', 'string', 'null'] },
                    notes: nullable('string'),
                    is_checked: { type: 'boolean', description: 'When changing an item: check it off.' },
                },
            },
            PantryItem: {
                type: 'object',
                description: 'Listed with what is good for the shortest time first.',
                properties: {
                    id: uuid,
                    name: { type: 'string' },
                    quantity: nullable('string', { description: 'A decimal number, as text.' }),
                    unit: nullable('string'),
                    location: { type: 'string', description: '`fridge`, `freezer`, `cupboard` or `other`.' },
                    expires_on: nullable('string', { format: 'date' }),
                    barcode: nullable('string'),
                    notes: nullable('string'),
                    created_at: { type: 'string', format: 'date-time' },
                    updated_at: { type: 'string', format: 'date-time' },
                },
            },
            PantryItemInput: {
                type: 'object',
                description: '`name` is required to add a product.',
                properties: {
                    name: { type: 'string' },
                    quantity: { type: ['number', 'string', 'null'] },
                    unit: nullable('string'),
                    location: { type: 'string', description: '`fridge`, `freezer`, `cupboard` (when absent) or `other`.' },
                    expires_on: nullable('string', { format: 'date' }),
                    barcode: nullable('string', { description: '6 to 20 digits.' }),
                    notes: nullable('string'),
                },
            },
            BarcodeProduct: {
                type: 'object',
                properties: {
                    source: { type: 'string', description: '`pantry` when the family already named this product, `openfoodfacts` otherwise.' },
                    barcode: { type: 'string' },
                    name: { type: 'string' },
                    brand: nullable('string'),
                    package: nullable('string', { description: 'The size written on the pack, such as "1 L".' }),
                    unit: nullable('string'),
                    location: nullable('string'),
                },
            },
            Task: {
                type: 'object',
                properties: {
                    id: uuid,
                    title: { type: 'string' },
                    description: nullable('string'),
                    is_completed: { type: 'boolean' },
                    due_date: nullable('string', { format: 'date' }),
                    priority: nullable('string'),
                    frequency: nullable('string'),
                    category: nullable('string'),
                    points: nullable('integer'),
                    estimated_minutes: nullable('integer', { minimum: 1, maximum: 480, description: 'Optional estimated duration in minutes.' }),
                    assigned_to: { type: 'array', items: uuid, description: 'Family member ids.' },
                    pending_approval: { type: 'boolean', description: 'Completed by a child, waiting for a parent.' },
                },
            },
            TaskInput: {
                type: 'object',
                description: '`title` is required to add a task.',
                properties: {
                    title: { type: 'string' },
                    description: nullable('string'),
                    due_date: nullable('string', { format: 'date' }),
                    priority: nullable('string'),
                    frequency: nullable('string'),
                    category: nullable('string'),
                    points: nullable('integer'),
                    estimated_minutes: nullable('integer', { minimum: 1, maximum: 480, description: 'Optional estimated duration in minutes; null clears it.' }),
                    assigned_to: { type: 'array', items: uuid },
                    is_completed: { type: 'boolean', description: 'When changing a task: mark it done, or not.' },
                },
            },
            TaskCompletion: {
                type: 'object',
                required: ['task_id', 'user_id', 'completed_date', 'created_at'],
                properties: {
                    task_id: uuid,
                    user_id: { ...uuid, description: 'The account that checked this real day.' },
                    completed_date: { type: 'string', format: 'date' },
                    created_at: { type: 'string', format: 'date-time' },
                },
            },
            TaskCompletionInput: {
                type: 'object',
                required: ['date'],
                properties: {
                    date: { type: 'string', format: 'date', description: 'A real day strictly before today on the family clock.' },
                },
            },
            TaskOccurrence: {
                type: 'object',
                required: ['task_id', 'due_date'],
                properties: {
                    task_id: uuid,
                    due_date: { type: 'string', format: 'date', description: 'A theoretical due day, not proof of a completion.' },
                },
            },
            RecurrencesBundle: {
                type: 'object',
                required: ['from', 'to', 'timezone', 'recurringTaskIds', 'completions', 'occurrences'],
                properties: {
                    from: { type: 'string', format: 'date' },
                    to: { type: 'string', format: 'date' },
                    timezone: { type: 'string', description: 'The family time zone used for the past/today/future boundary.' },
                    recurringTaskIds: { type: 'array', items: uuid },
                    completions: { type: 'array', items: ref('TaskCompletion') },
                    occurrences: { type: 'array', items: ref('TaskOccurrence') },
                },
            },
            Appointment: {
                type: 'object',
                description: 'Asked with a range, a recurring appointment comes as one entry per occurrence, and the birthdays of the family members that fall in the range come with them (`kind` is `birthday`). A birthday is worked out from a date of birth: it cannot be changed or deleted here.',
                properties: {
                    id: { type: 'string', description: 'A UUID. For a birthday: `birthday-` followed by the id of the family member.' },
                    kind: { type: 'string', description: 'Only on a birthday: `birthday`.' },
                    birthday: {
                        type: 'object',
                        description: 'Only on a birthday: whose it is, and the age reached that day.',
                        properties: {
                            member_id: uuid,
                            name: { type: 'string' },
                            age: { type: 'integer' },
                            birth_date: { type: 'string', format: 'date' },
                        },
                    },
                    title: { type: 'string' },
                    start_time: { type: 'string', description: LOCAL_TIME },
                    end_time: nullable('string', { description: LOCAL_TIME }),
                    start_at: nullable('string', { format: 'date-time', description: 'The same start as an instant, in UTC.' }),
                    end_at: nullable('string', { format: 'date-time' }),
                    is_all_day: { type: 'boolean' },
                    location: nullable('string'),
                    notes: nullable('string'),
                    color: nullable('string'),
                    family_member_ids: { type: 'array', items: uuid },
                    family_members_data: { type: 'array', items: ref('FamilyMember') },
                    reminder_minutes: { type: 'array', items: { type: 'integer' }, description: 'Minutes before the start, up to five.' },
                    recurrence_frequency: { type: 'string', description: '`none`, `daily`, `weekly`, `monthly` or `yearly`.' },
                    occurrence_id: { type: 'string', description: 'On an occurrence of a series: the series id and the date.' },
                    occurrence_date: { type: 'string', format: 'date' },
                },
            },
            AppointmentInput: {
                type: 'object',
                description: '`title` and `start_time` are required to add an appointment.',
                properties: {
                    title: { type: 'string' },
                    start_time: { type: 'string', description: LOCAL_TIME },
                    end_time: nullable('string'),
                    is_all_day: { type: 'boolean' },
                    location: nullable('string'),
                    notes: nullable('string'),
                    color: nullable('string'),
                    family_member_ids: { type: 'array', items: uuid },
                    reminder_minutes: { type: 'array', items: { type: 'integer' } },
                    recurrence_frequency: { type: 'string' },
                    recurrence_interval: { type: 'integer', minimum: 1 },
                    recurrence_until: nullable('string', { format: 'date' }),
                },
            },
            MealPlan: {
                type: 'object',
                properties: {
                    id: uuid,
                    date: { type: 'string', format: 'date' },
                    meal_type: { type: 'string', enum: [...MEAL_TYPE_VALUES], description: 'Breakfast, lunch, dinner, snack, dessert: stored under their French names.' },
                    recipe_id: nullable('string', { format: 'uuid' }),
                    custom_meal: nullable('string', { description: 'A meal typed in, when it is not a recipe.' }),
                    notes: nullable('string'),
                },
            },
            MealPlanInput: {
                type: 'object',
                description: '`date`, `meal_type` and one of `recipe_id` or `custom_meal` to plan a meal.',
                properties: {
                    date: { type: 'string', format: 'date' },
                    meal_type: { type: 'string', enum: [...MEAL_TYPE_VALUES] },
                    recipe_id: nullable('string', { format: 'uuid' }),
                    custom_meal: nullable('string'),
                    notes: nullable('string'),
                },
            },
            MealGenerationInput: {
                type: 'object',
                required: ['week', 'types', 'replace'],
                properties: {
                    week: { type: 'string', format: 'date', description: 'First day of the seven-day range.' },
                    types: {
                        type: 'array', minItems: 1, maxItems: 5, uniqueItems: true,
                        items: { type: 'string', enum: [...MEAL_TYPE_VALUES] },
                    },
                    replace: { type: 'boolean' },
                },
            },
            MealGenerationResult: {
                type: 'object',
                required: ['week', 'end', 'replace', 'generated', 'unfilled', 'pools'],
                properties: {
                    week: { type: 'string', format: 'date' },
                    end: { type: 'string', format: 'date' },
                    replace: { type: 'boolean' },
                    generated: { type: 'array', items: ref('MealPlan') },
                    unfilled: {
                        type: 'array',
                        items: {
                            type: 'object',
                            required: ['date', 'meal_type'],
                            properties: {
                                date: { type: 'string', format: 'date' },
                                meal_type: { type: 'string', enum: [...MEAL_TYPE_VALUES] },
                            },
                        },
                    },
                    pools: {
                        type: 'array',
                        items: {
                            type: 'object',
                            required: ['meal_type', 'size', 'source'],
                            properties: {
                                meal_type: { type: 'string', enum: [...MEAL_TYPE_VALUES] },
                                size: { type: 'integer', minimum: 0 },
                                source: { type: 'string', enum: ['categories', 'tags', 'empty'] },
                            },
                        },
                    },
                },
            },
            Recipe: {
                type: 'object',
                properties: {
                    id: uuid,
                    name: { type: 'string' },
                    category: { type: 'string' },
                    description: nullable('string'),
                    ingredients: { type: 'array', items: {} },
                    instructions: { type: 'array', items: {} },
                    prep_time: nullable('integer', { description: 'Minutes.' }),
                    cook_time: nullable('integer', { description: 'Minutes.' }),
                    servings: nullable('integer'),
                    difficulty: nullable('string'),
                },
            },
            FamilyMember: {
                type: 'object',
                properties: { id: uuid, name: { type: 'string' }, color: { type: 'string', examples: ['#16A34A'] } },
            },
            PlanningEntry: {
                type: 'object',
                properties: {
                    id: uuid,
                    title: { type: 'string' },
                    schedule_type: { type: 'string' },
                    day_of_week: { type: 'integer', minimum: 1, maximum: 7 },
                    start_time: { type: 'string', examples: ['09:00:00'] },
                    end_time: { type: 'string', examples: ['17:30:00'] },
                    family_member_name: { type: 'string' },
                    family_member_color: { type: 'string' },
                    location: nullable('string'),
                    holiday_scope: { type: 'string', enum: ['always', 'term_only', 'holidays_only'] },
                    skip_public_holidays: { type: 'boolean' },
                },
            },
            SchoolZone: { type: 'string', enum: ['A', 'B', 'C'] },
            PublicHoliday: {
                type: 'object',
                required: ['date', 'name'],
                properties: {
                    date: { type: 'string', format: 'date' },
                    name: { type: 'string' },
                },
            },
            SchoolHoliday: {
                type: 'object',
                properties: {
                    id: uuid,
                    start_date: { type: 'string', format: 'date' },
                    end_date: { type: 'string', format: 'date' },
                    label: { type: 'string', maxLength: 255 },
                    zone: ref('SchoolZone'),
                    created_at: { type: 'string', format: 'date-time' },
                },
            },
            SchoolHolidayInput: {
                type: 'object',
                description: 'POST requires label/start_date/end_date; PUT accepts only the fields to change. zone defaults to the family zone.',
                properties: {
                    label: { type: 'string', maxLength: 255 },
                    start_date: { type: 'string', format: 'date' },
                    end_date: { type: 'string', format: 'date' },
                    zone: ref('SchoolZone'),
                },
            },
            SchoolZoneInput: {
                type: 'object',
                required: ['zone'],
                properties: { zone: ref('SchoolZone') },
            },
            HolidayBundle: {
                type: 'object',
                required: ['publicHolidays', 'schoolHolidays', 'zone'],
                properties: {
                    publicHolidays: { type: 'array', items: ref('PublicHoliday') },
                    schoolHolidays: { type: 'array', items: ref('SchoolHoliday') },
                    zone: ref('SchoolZone'),
                },
            },
            SchoolHolidayImportInput: {
                type: 'object',
                required: ['schoolYear'],
                properties: {
                    schoolYear: { type: 'string', pattern: '^[0-9]{4}-[0-9]{4}$', examples: ['2026-2027'] },
                    zone: ref('SchoolZone'),
                },
            },
            SchoolHolidayImportResult: {
                type: 'object',
                properties: {
                    imported: { type: 'integer', minimum: 0 },
                    created: { type: 'integer', minimum: 0 },
                    schoolYear: { type: 'string' },
                    zone: ref('SchoolZone'),
                },
            },
            Note: {
                type: 'object',
                properties: {
                    id: uuid,
                    content: { type: 'string' },
                    author_name: { type: 'string' },
                    color: nullable('string'),
                    expires_at: nullable('string'),
                    created_at: { type: 'string', format: 'date-time' },
                },
            },
            NoteInput: {
                type: 'object',
                required: ['content'],
                properties: { content: { type: 'string', maxLength: 500 }, color: nullable('string'), expires_at: nullable('string') },
            },
        },
    },
});
