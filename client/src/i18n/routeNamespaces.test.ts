import { beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    AUTH_TOKEN_KEY,
    BOOT_NAMESPACES,
    CORE_NAMESPACES,
    KIOSK_NAMESPACES,
    LAYOUT_NAMESPACES,
    LOGIN_NAMESPACES,
    RESET_PASSWORD_NAMESPACES,
    ROUTE_NAMESPACES,
    SERVER_SETUP_NAMESPACES,
    SSO_CALLBACK_NAMESPACES,
    currentPathname,
    initialRegionKey,
    likelyAuthenticated,
    namespacesForPath,
    regionNamespaces,
    routeKeyForPath,
} from './routeNamespaces';

/**
 * Guard test for the namespace manifest. Locales load lazily, so a region that
 * renders before its namespaces are loaded shows raw keys or unintended
 * English. These tests re-derive, from the actual source, every namespace each
 * region's transitive import closure references (declared via useTranslation
 * or cross-namespace via t('ns:…')) and assert the manifest covers them all.
 * They also check the manifest against App.tsx's route table and, at runtime,
 * that loading a region's set makes its cross-namespace keys resolvable.
 */

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx'];
const INDEX_FILES = ['index.ts', 'index.tsx', 'index.js', 'index.jsx'];

// ── Static analysis helpers (mirror of the manifest's derivation) ────────────

const walk = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name === 'locales') continue;
            out.push(...walk(full));
        } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
            out.push(full);
        }
    }
    return out;
};

const allFiles = walk(SRC);
const fileSet = new Set(allFiles);

const stripComments = (code: string): string =>
    code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

/** Namespaces a single file declares or references cross-namespace. */
function namespacesInFile(file: string): Set<string> {
    return namespacesInCode(stripComments(fs.readFileSync(file, 'utf8')));
}

/**
 * Namespaces declared or referenced cross-namespace in a source string:
 * useTranslation(…), t('ns:…') / t("ns:…") / t(`ns:…`) (template literals
 * included), and props ending in Key whose value is an 'ns:…' reference
 * (e.g. labelKey: 'kiosk:settings.title', consumed later via t(item.labelKey)).
 */
function namespacesInCode(code: string): Set<string> {
    const found = new Set<string>();

    const utRegex = /useTranslation\(\s*(\[[^\]]*\]|'[^']*'|"[^"]*")?\s*[,)]/g;
    let m: RegExpExecArray | null;
    while ((m = utRegex.exec(code))) {
        const arg = m[1];
        if (!arg) {
            found.add('common'); // no argument → defaultNS
            continue;
        }
        for (const raw of arg.match(/'([^']+)'|"([^"]+)"/g) ?? []) {
            const name = raw.slice(1, -1);
            if (!name.includes(':')) found.add(name);
        }
    }

    const tRegex = /\bt\(\s*'([A-Za-z0-9_-]+):|\bt\(\s*"([A-Za-z0-9_-]+):|\bt\(\s*`([A-Za-z0-9_-]+):/g;
    while ((m = tRegex.exec(code))) found.add(m[1] ?? m[2] ?? m[3]);

    const keyPropRegex =
        /\b[A-Za-z_$][A-Za-z0-9_$]*Key\s*:\s*'([A-Za-z0-9_-]+):|\b[A-Za-z_$][A-Za-z0-9_$]*Key\s*:\s*"([A-Za-z0-9_-]+):/g;
    while ((m = keyPropRegex.exec(code))) found.add(m[1] ?? m[2]);

    return found;
}

/**
 * A cross-namespace reference found in the source. `literal` refs name an
 * exact key — t('ns:key') or a *Key prop such as labelKey: 'ns:key'. `family`
 * refs come from template literals t(`ns:prefix.${…}`) whose final key is only
 * known at runtime; they are validated structurally (see familyExists): the
 * static `prefix` must resolve to a non-empty object in the locale bundle and
 * a static `suffix` (the `.name` in t(`ns:items.${id}.name`)) must exist on at
 * least one child. Requiring an exact key for a dynamic family would flag
 * legitimate references whose values come from runtime data.
 */
type CrossRef =
    | { kind: 'literal'; source: 't' | 'keyProp'; ns: string; key: string }
    | { kind: 'family'; ns: string; prefix: string; suffix: string | null };

/** Splits a template-literal body on top-level ${…} interpolations (brace-balanced). */
function splitTemplateBody(body: string): { statics: string[]; interpolations: number } {
    const statics: string[] = [];
    let current = '';
    let interpolations = 0;
    let i = 0;
    while (i < body.length) {
        if (body[i] === '$' && body[i + 1] === '{') {
            statics.push(current);
            current = '';
            interpolations += 1;
            let depth = 0;
            i += 1; // land on '{'
            while (i < body.length) {
                if (body[i] === '{') depth += 1;
                else if (body[i] === '}') {
                    depth -= 1;
                    if (depth === 0) {
                        i += 1;
                        break;
                    }
                }
                i += 1;
            }
        } else {
            current += body[i];
            i += 1;
        }
    }
    statics.push(current);
    return { statics, interpolations };
}

/** Literal and template-literal cross-namespace references in a single file. */
function crossRefsInFile(file: string): CrossRef[] {
    return crossRefsInCode(stripComments(fs.readFileSync(file, 'utf8')));
}

function crossRefsInCode(code: string): CrossRef[] {
    const refs: CrossRef[] = [];
    let m: RegExpExecArray | null;

    const literalRegex = /\bt\(\s*'([A-Za-z0-9_-]+):([^']+)'|\bt\(\s*"([A-Za-z0-9_-]+):([^"]+)"/g;
    while ((m = literalRegex.exec(code))) {
        refs.push({ kind: 'literal', source: 't', ns: m[1] ?? m[3], key: m[2] ?? m[4] });
    }

    const keyPropRegex =
        /\b[A-Za-z_$][A-Za-z0-9_$]*Key\s*:\s*'([A-Za-z0-9_-]+):([^']+)'|\b[A-Za-z_$][A-Za-z0-9_$]*Key\s*:\s*"([A-Za-z0-9_-]+):([^"]+)"/g;
    while ((m = keyPropRegex.exec(code))) {
        refs.push({ kind: 'literal', source: 'keyProp', ns: m[1] ?? m[3], key: m[2] ?? m[4] });
    }

    // The closing backtick must be followed by , or ) so a nested template
    // inside ${…} cannot truncate the match into a bogus reference.
    const templateRegex = /\bt\(\s*`([A-Za-z0-9_-]+):([^`]+)`(?=\s*[,)])/g;
    while ((m = templateRegex.exec(code))) {
        const ns = m[1];
        const body = m[2];
        if (!body.includes('${')) {
            refs.push({ kind: 'literal', source: 't', ns, key: body });
            continue;
        }
        const { statics, interpolations } = splitTemplateBody(body);
        const prefix = statics[0].replace(/\.$/, '');
        if (!prefix) continue; // fully dynamic key (t(`ns:${…}`)): nothing static to check
        // A suffix is only checkable when a single interpolation stands between
        // the prefix and the trailing static part (t(`ns:items.${id}.name`)).
        const trailing = statics.length === 2 ? statics[1] : '';
        const suffix = interpolations === 1 && trailing.startsWith('.') && trailing.length > 1 ? trailing.slice(1) : null;
        refs.push({ kind: 'family', ns, prefix, suffix });
    }
    return refs;
}

function importSpecifiers(file: string): string[] {
    const code = stripComments(fs.readFileSync(file, 'utf8'));
    const specs: string[] = [];
    const patterns = [
        /\bimport\s+(?:type\s+)?(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/g,
        /\bexport\s+(?:type\s+)?(?:[^'"]*?\sfrom\s+)['"]([^'"]+)['"]/g,
        /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
    ];
    for (const re of patterns) {
        let m: RegExpExecArray | null;
        while ((m = re.exec(code))) specs.push(m[1]);
    }
    return specs;
}

function resolveSpecifier(fromFile: string, spec: string): string | null {
    let base: string;
    if (spec.startsWith('.')) base = path.resolve(path.dirname(fromFile), spec);
    else if (spec.startsWith('@/')) base = path.join(SRC, spec.slice(2));
    else return null; // external package
    const candidates = [base, ...EXTENSIONS.map((e) => base + e), ...INDEX_FILES.map((i) => path.join(base, i))];
    for (const c of candidates) if (fileSet.has(c)) return c;
    return null;
}

function closure(entryFile: string): Set<string> {
    const seen = new Set<string>();
    const queue = [entryFile];
    while (queue.length) {
        const file = queue.pop() as string;
        if (seen.has(file)) continue;
        seen.add(file);
        for (const spec of importSpecifiers(file)) {
            const resolved = resolveSpecifier(file, spec);
            if (resolved) queue.push(resolved);
        }
    }
    return seen;
}

function unionNamespaces(files: Iterable<string>): Set<string> {
    const union = new Set<string>();
    for (const f of files) for (const ns of namespacesInFile(f)) union.add(ns);
    return union;
}

// ── Region table: entry file → manifest set ──────────────────────────────────

const EARLY_REGIONS: Array<[string, string, readonly string[]]> = [
    ['Layout', 'components/layout/Layout.tsx', LAYOUT_NAMESPACES],
    ['Login', 'pages/Login.tsx', LOGIN_NAMESPACES],
    ['ResetPassword', 'pages/ResetPassword.tsx', RESET_PASSWORD_NAMESPACES],
    ['SsoCallback', 'pages/SsoCallback.tsx', SSO_CALLBACK_NAMESPACES],
    ['Kiosk', 'pages/Kiosk.tsx', KIOSK_NAMESPACES],
    ['ServerSetup', 'pages/ServerSetup.tsx', SERVER_SETUP_NAMESPACES],
];

const ROUTE_REGIONS: Array<[string, string]> = [
    ['/', 'pages/Dashboard.tsx'],
    ['/my-day', 'pages/MyDay.tsx'],
    ['/shopping', 'pages/ShoppingList.tsx'],
    ['/tasks', 'pages/Tasks.tsx'],
    ['/recurrentes', 'pages/Recurrences.tsx'],
    ['/lists', 'pages/Lists.tsx'],
    ['/posts', 'pages/Posts.tsx'],
    ['/rewards', 'pages/Rewards.tsx'],
    ['/calendar', 'pages/Calendar.tsx'],
    ['/planning', 'pages/Planning.tsx'],
    ['/recipes', 'pages/Recipes.tsx'],
    ['/meal-planning', 'pages/MealPlanning.tsx'],
    ['/pantry', 'pages/Pantry.tsx'],
    ['/budget', 'pages/Budget.tsx'],
    ['/family', 'pages/Family.tsx'],
    ['/settings', 'pages/Settings.tsx'],
    ['/more', 'pages/More.tsx'],
    ['/integrations', 'pages/Integrations.tsx'],
    ['/join', 'pages/Join.tsx'],
];

const CORE_FILES = [
    'App.tsx',
    'main.tsx',
    'components/ui/Toast.tsx',
    'contexts/AuthContext.tsx',
    'contexts/ThemeContext.tsx',
    'contexts/WebSocketContext.tsx',
];

// Keys referenced in the source but absent from both fr and en locale files —
// work in progress by other lots. Namespace loading is not involved; keep this
// list empty whenever possible. (The budget-charts a11y labels that were
// pre-registered here landed with their 8-locale translations: entries removed.)
const KNOWN_CONTENT_GAPS = new Set<string>([]);

const PLURAL_SUFFIXES = ['', '_zero', '_one', '_two', '_few', '_many', '_other'];

const deepGet = (obj: unknown, keyPath: string): unknown => {
    let cur = obj;
    for (const part of keyPath.split('.')) {
        if (cur === null || typeof cur !== 'object') return undefined;
        cur = (cur as Record<string, unknown>)[part];
    }
    return cur;
};

const keyExists = (bundle: unknown, key: string): boolean =>
    PLURAL_SUFFIXES.some((suffix) => deepGet(bundle, key + suffix) !== undefined);

const isNonEmptyObject = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0;

/**
 * A dynamic family t(`ns:prefix.${…}`) is valid when `prefix` resolves to a
 * non-empty object in the bundle. The child key depends on runtime data, so
 * this structural check validates the family without false positives.
 */
const familyExists = (bundle: unknown, prefix: string): boolean =>
    prefix.length > 0 && isNonEmptyObject(deepGet(bundle, prefix));

/** A static suffix after the interpolation (e.g. `.name`) must resolve on at least one child. */
const familySuffixExists = (bundle: unknown, prefix: string, suffix: string): boolean => {
    const family = deepGet(bundle, prefix);
    if (!isNonEmptyObject(family)) return false;
    return Object.values(family).some((child) => keyExists(child, suffix));
};

/**
 * Whether a ref resolves in the fr bundle, the en bundle, or either — the same
 * convention as KNOWN_CONTENT_GAPS: a gap is a reference missing from BOTH.
 * An undefined bundle means the namespace is not loaded/readable there.
 */
const refResolves = (ref: CrossRef, frBundle: unknown, enBundle: unknown): boolean => {
    const inBundle = (bundle: unknown): boolean => {
        if (bundle === undefined || bundle === null) return false;
        if (ref.kind === 'literal') return keyExists(bundle, ref.key);
        if (!familyExists(bundle, ref.prefix)) return false;
        return ref.suffix === null || familySuffixExists(bundle, ref.prefix, ref.suffix);
    };
    return inBundle(frBundle) || inBundle(enBundle);
};

/** Stable id for a ref, used for dedup and the KNOWN_CONTENT_GAPS allowlist. */
const refId = (ref: CrossRef): string =>
    ref.kind === 'literal' ? `${ref.ns}:${ref.key}` : `${ref.ns}:${ref.prefix}.*${ref.suffix ? `.${ref.suffix}` : ''}`;

describe('routeNamespaces manifest', () => {
    it('covers every namespace referenced in each early region’s import closure', () => {
        for (const [name, rel, manifest] of EARLY_REGIONS) {
            const files = closure(path.join(SRC, rel));
            const referenced = unionNamespaces(files);
            const missing = [...referenced].filter((ns) => !manifest.includes(ns));
            expect(missing, `${name}: namespaces referenced but missing from the manifest`).toEqual([]);
        }
    });

    it('covers every namespace referenced in each route’s import closure', () => {
        for (const [routePath, rel] of ROUTE_REGIONS) {
            const manifest = ROUTE_NAMESPACES[routePath];
            expect(manifest, `no manifest entry for route ${routePath}`).toBeDefined();
            const files = closure(path.join(SRC, rel));
            const referenced = unionNamespaces(files);
            const missing = [...referenced].filter((ns) => !manifest.includes(ns));
            expect(missing, `${routePath} (${rel}): referenced but missing from the manifest`).toEqual([]);
        }
    });

    it('keeps the core set sufficient for what renders before any boundary', () => {
        for (const rel of CORE_FILES) {
            const referenced = namespacesInFile(path.join(SRC, rel));
            const missing = [...referenced].filter((ns) => !CORE_NAMESPACES.includes(ns));
            expect(missing, `${rel}: referenced before any boundary but not in CORE_NAMESPACES`).toEqual([]);
        }
    });

    it('only lists namespaces that actually exist as locale files', () => {
        const all = new Set<string>([
            ...CORE_NAMESPACES,
            ...LAYOUT_NAMESPACES,
            ...LOGIN_NAMESPACES,
            ...RESET_PASSWORD_NAMESPACES,
            ...SSO_CALLBACK_NAMESPACES,
            ...KIOSK_NAMESPACES,
            ...SERVER_SETUP_NAMESPACES,
            ...Object.values(ROUTE_NAMESPACES).flat(),
        ]);
        for (const ns of all) {
            for (const lng of ['en', 'fr']) {
                expect(
                    fs.existsSync(path.join(SRC, 'i18n/locales', lng, `${ns}.json`)),
                    `missing locale file ${lng}/${ns}.json`
                ).toBe(true);
            }
        }
    });

    it('matches the <Route> table and the page-loader map in App.tsx', () => {
        const appSrc = fs.readFileSync(path.join(SRC, 'App.tsx'), 'utf8');

        const routePaths = [...appSrc.matchAll(/<Route\s+path="([^"]+)"/g)]
            .map((m) => m[1])
            .filter((p) => p !== '*')
            .map((p) => p.replace(/\/:.*$/, '')); // '/lists/:listId' → '/lists'
        expect([...new Set(routePaths)].sort()).toEqual(Object.keys(ROUTE_NAMESPACES).sort());

        const loaderKeys = [...appSrc.matchAll(/^\s*'([^']+)':\s*\(\)\s*=>\s*import\(/gm)].map((m) => m[1]);
        const expectedLoaders = [...Object.keys(ROUTE_NAMESPACES), '/login', '/reset-password', '/auth/callback', '/kiosk', '/setup'].sort();
        expect([...new Set(loaderKeys)].sort()).toEqual(expectedLoaders);
    });

    it('keeps AUTH_TOKEN_KEY in sync with the api client', () => {
        const apiSrc = fs.readFileSync(path.join(SRC, 'lib/api.ts'), 'utf8');
        expect(apiSrc).toContain(`localStorage.getItem('${AUTH_TOKEN_KEY}')`);
    });
});

describe('region resolution helpers', () => {
    it('maps paths to route keys, defaulting to the dashboard redirect target', () => {
        expect(routeKeyForPath('/budget')).toBe('/budget');
        expect(routeKeyForPath('/lists/42')).toBe('/lists');
        expect(routeKeyForPath('/does-not-exist')).toBe('/');
        expect(namespacesForPath('/lists/42')).toBe(ROUTE_NAMESPACES['/lists']);
        expect(namespacesForPath('/nope')).toBe(ROUTE_NAMESPACES['/']);
    });

    it('mirrors App.tsx’s early-return order', () => {
        expect(initialRegionKey('/reset-password', false, false)).toBe('/reset-password');
        expect(initialRegionKey('/reset-password', true, false)).toBe('/reset-password');
        expect(initialRegionKey('/auth/callback', false, false)).toBe('/auth/callback');
        expect(initialRegionKey('/kiosk', false, false)).toBe('/login'); // auth check comes first
        expect(initialRegionKey('/kiosk', true, false)).toBe('/kiosk');
        expect(initialRegionKey('/budget', true, false)).toBe('/budget');
        expect(initialRegionKey('/budget', false, false)).toBe('/login');
        expect(initialRegionKey('/', true, true)).toBe('/setup'); // native first launch wins
        expect(initialRegionKey('/lists/42', true, false)).toBe('/lists');
    });

    it('builds region namespace sets (Layout regions include the shell)', () => {
        expect(regionNamespaces('/budget', false, false)).toEqual([...LOGIN_NAMESPACES]);
        expect(regionNamespaces('/reset-password', true, false)).toEqual([...RESET_PASSWORD_NAMESPACES]);
        const authed = regionNamespaces('/budget', true, false);
        for (const ns of [...LAYOUT_NAMESPACES, ...ROUTE_NAMESPACES['/budget']]) {
            expect(authed).toContain(ns);
        }
    });

    it('computes a boot set limited to the core plus the initial region', () => {
        expect(BOOT_NAMESPACES).toContain('common');
        // Node environment: no window/localStorage → logged-out login region.
        expect(currentPathname()).toBe('/');
        expect(likelyAuthenticated()).toBe(false);
        expect([...BOOT_NAMESPACES].sort()).toEqual([...new Set([...CORE_NAMESPACES, ...LOGIN_NAMESPACES])].sort());
        // …and it stays far smaller than the full namespace catalog.
        const catalog = fs.readdirSync(path.join(SRC, 'i18n/locales/en')).filter((f) => f.endsWith('.json')).length;
        expect(BOOT_NAMESPACES.length).toBeLessThan(catalog / 2);
    });
});

describe('runtime namespace resolution', () => {
    let i18n: typeof import('./index').default;

    beforeAll(async () => {
        vi.stubGlobal('navigator', { language: 'fr-FR', languages: ['fr-FR'] });
        const mod = await import('./index');
        i18n = mod.default;
        await mod.i18nReady;
    });

    it('makes every region’s cross-namespace keys resolvable once its set is loaded', async () => {
        const regions: Array<[string, string, readonly string[]]> = [
            ...EARLY_REGIONS,
            ...ROUTE_REGIONS.map(([routePath, rel]) => [routePath, rel, ROUTE_NAMESPACES[routePath]] as [string, string, readonly string[]]),
        ];

        const unresolvable: string[] = [];
        for (const [name, rel, manifest] of regions) {
            await i18n.loadNamespaces([...manifest]);
            for (const ns of manifest) {
                expect(i18n.hasResourceBundle('fr', ns), `${name}: fr/${ns} not loaded`).toBe(true);
                expect(i18n.hasResourceBundle('en', ns), `${name}: en/${ns} not loaded`).toBe(true);
            }
            const frBundles = new Map(manifest.map((ns) => [ns, i18n.getResourceBundle('fr', ns)]));
            const enBundles = new Map(manifest.map((ns) => [ns, i18n.getResourceBundle('en', ns)]));

            const seen = new Set<string>();
            for (const file of closure(path.join(SRC, rel))) {
                for (const ref of crossRefsInFile(file)) {
                    const id = refId(ref);
                    if (seen.has(id)) continue;
                    seen.add(id);
                    if (KNOWN_CONTENT_GAPS.has(id)) continue;
                    // get() is undefined when the region's set does not load
                    // ref.ns — refResolves then fails, as the old has() check did.
                    const ok = refResolves(ref, frBundles.get(ref.ns), enBundles.get(ref.ns));
                    if (!ok) unresolvable.push(`${name}: ${id} (${path.relative(SRC, file)})`);
                }
            }
        }
        expect(unresolvable).toEqual([]);
    });

    it('has no stale entries in the known content-gap allowlist', () => {
        // When another lot adds the missing keys, drop them from the allowlist.
        for (const id of KNOWN_CONTENT_GAPS) {
            const [ns, key] = id.split(':');
            const fr = JSON.parse(fs.readFileSync(path.join(SRC, 'i18n/locales/fr', `${ns}.json`), 'utf8'));
            const en = JSON.parse(fs.readFileSync(path.join(SRC, 'i18n/locales/en', `${ns}.json`), 'utf8'));
            const stillMissing = !keyExists(fr, key) && !keyExists(en, key);
            expect(stillMissing, `${id} now exists — remove it from KNOWN_CONTENT_GAPS`).toBe(true);
        }
    });
});

describe('cross-namespace *Key props and template literals', () => {
    /**
     * Whole-tree static validation against the on-disk locale files. The
     * runtime test only walks each region's import closure; these checks cover
     * every source file, so a reference in a not-yet-wired component is caught
     * too. Dynamic families are validated structurally (familyExists) rather
     * than by exact key, which keeps valid runtime-data-driven families from
     * producing false positives.
     */
    const localeBundle = (lng: string, ns: string): unknown => {
        const file = path.join(SRC, 'i18n/locales', lng, `${ns}.json`);
        return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined;
    };

    const treeRefs = allFiles.flatMap((file) => crossRefsInFile(file).map((ref) => ({ ref, file })));

    it("resolves every *Key prop reference (labelKey: 'ns:…') against the locale files", () => {
        const unresolvable: string[] = [];
        for (const { ref, file } of treeRefs) {
            if (ref.kind !== 'literal' || ref.source !== 'keyProp') continue;
            const id = refId(ref);
            if (KNOWN_CONTENT_GAPS.has(id)) continue;
            if (!refResolves(ref, localeBundle('fr', ref.ns), localeBundle('en', ref.ns))) {
                unresolvable.push(`${id} (${path.relative(SRC, file)})`);
            }
        }
        expect(unresolvable).toEqual([]);
    });

    it('validates every dynamic template family (t(`ns:prefix.${…}`)) against the locale key structure', () => {
        const unresolvable: string[] = [];
        for (const { ref, file } of treeRefs) {
            if (ref.kind !== 'family') continue;
            const id = refId(ref);
            if (!refResolves(ref, localeBundle('fr', ref.ns), localeBundle('en', ref.ns))) {
                unresolvable.push(`${id} (${path.relative(SRC, file)})`);
            }
        }
        expect(unresolvable).toEqual([]);
    });

    it('detects *Key props and template literals (detector sanity, so the guards above cannot pass vacuously)', () => {
        const snippet = [
            `const item = { labelKey: 'kiosk:settings.title', descKey: "settings:modules.descriptions.kiosk" };`,
            't(`budget:categories.${category}`);',
            't(`meals:mealTypes.${meal.meal_type}`, { defaultValue: v });',
            't(`integrations:outside.items.${item.id}.name`);',
            `t('tasks:priorities.high');`,
        ].join('\n');
        const refs = crossRefsInCode(snippet);
        expect(refs).toContainEqual({ kind: 'literal', source: 'keyProp', ns: 'kiosk', key: 'settings.title' });
        expect(refs).toContainEqual({
            kind: 'literal',
            source: 'keyProp',
            ns: 'settings',
            key: 'modules.descriptions.kiosk',
        });
        expect(refs).toContainEqual({ kind: 'literal', source: 't', ns: 'tasks', key: 'priorities.high' });
        expect(refs).toContainEqual({ kind: 'family', ns: 'budget', prefix: 'categories', suffix: null });
        expect(refs).toContainEqual({ kind: 'family', ns: 'meals', prefix: 'mealTypes', suffix: null });
        expect(refs).toContainEqual({ kind: 'family', ns: 'integrations', prefix: 'outside.items', suffix: 'name' });
        expect([...namespacesInCode(snippet)].sort()).toEqual(['budget', 'integrations', 'kiosk', 'meals', 'settings', 'tasks']);
    });

    it('detects references across the real tree (non-vacuous whole-tree guards)', () => {
        const keyProps = treeRefs.filter(({ ref }) => ref.kind === 'literal' && ref.source === 'keyProp');
        const families = treeRefs.filter(({ ref }) => ref.kind === 'family');
        expect(keyProps.length).toBeGreaterThan(0);
        expect(families.length).toBeGreaterThan(0);
    });
});
