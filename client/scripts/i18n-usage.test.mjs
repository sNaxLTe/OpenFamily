/**
 * Tests de i18n-usage.mjs — node:test, fixtures dans des répertoires temporaires.
 *
 * Chaque fixture construit un mini-projet : src/i18n/locales/en/*.json (catalogue
 * canonique) + des fichiers source. On vérifie le rapport produit par
 * analyzeProject : candidats, warnings, protections, allowlist.
 *
 * Lancer : node --test scripts/i18n-usage.test.mjs
 */

import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import {
    analyzeProject,
    analyzeSource,
    tokenize,
    formatTextReport,
    parseArgs,
} from './i18n-usage.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'i18n-usage.mjs');

// ── Fixtures ─────────────────────────────────────────────────────────────────

const tmpDirs = [];
after(() => {
    for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});

/**
 * Crée un mini-projet. `files` mappe des chemins relatifs à src/ vers leur
 * contenu ; les clés « locales/en/<ns>.json » sont sérialisées en JSON.
 * Retourne { root, srcDir, localesDir }.
 */
function makeFixture(files) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'i18n-usage-test-'));
    tmpDirs.push(root);
    const srcDir = path.join(root, 'src');
    for (const [rel, content] of Object.entries(files)) {
        const full = path.join(srcDir, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        const isLocale = rel.startsWith('i18n/locales/');
        fs.writeFileSync(full, isLocale && typeof content !== 'string' ? JSON.stringify(content, null, 2) : content);
    }
    return { root, srcDir, localesDir: path.join(srcDir, 'i18n', 'locales') };
}

const candidateIds = (report) => report.candidates.map((c) => `${c.ns}:${c.key}`).sort();
const warningKinds = (report) => report.warnings.map((w) => w.kind);

// ── Tokenizer ────────────────────────────────────────────────────────────────

describe('tokenize', () => {
    it('ignore les commentaires sans toucher aux littéraux qui ressemblent à des commentaires', () => {
        const code = `
            // t('ns:fake')
            /* t('ns:fake2') */
            const s = 'a /* pas un commentaire */ b';
            const re = /\\/\\*[\\s\\S]*?\\*\\//g; // regex contenant // en fin
            t('ns:real');
        `;
        const { tokens, commentCount } = tokenize(code);
        assert.equal(commentCount, 3);
        const strings = tokens.filter((t) => t.type === 'string').map((t) => t.value);
        assert.ok(strings.includes('a /* pas un commentaire */ b'), 'littéral avec /* préservé');
        const idents = tokens.filter((t) => t.type === 'ident').map((t) => t.value);
        assert.ok(idents.includes('t'), 'le vrai appel t() est visible');
        assert.ok(!strings.some((s) => s.includes('ns:fake')), 'les faux t() en commentaire sont exclus');
    });

    it('tokenize récursivement les expressions ${…} des templates avec les bonnes lignes', () => {
        const code = 'const d = ` ${t(\'a:b\')} x`;\nconst e = 1;';
        const { tokens } = tokenize(code, 10);
        const tpl = tokens.find((t) => t.type === 'template');
        assert.ok(tpl, 'template présent');
        assert.equal(tpl.exprs.length, 1);
        const inner = tpl.exprs[0];
        assert.ok(inner.some((t) => t.type === 'ident' && t.value === 't'), 't() imbriqué tokenizé');
        assert.ok(inner.some((t) => t.type === 'string' && t.value === 'a:b' && t.line === 10), 'ligne absolue conservée');
    });

    it('ne confond pas un tag JSX fermant </em> avec une regex', () => {
        const code = "x = <em>{t('a:b')}</em>{t('c:d')};";
        const { tokens } = tokenize(code);
        const strings = tokens.filter((t) => t.type === 'string').map((t) => t.value);
        assert.deepEqual(strings, ['a:b', 'c:d'], 'les deux appels t() survivent au tag fermant');
    });
});

describe('analyzeSource', () => {
    it('détecte useTranslation littéral, tableau, sans argument et dynamique', () => {
        const f = analyzeSource(`
            const { t } = useTranslation('budget');
            const { t: t2 } = useTranslation(['auth', 'common']);
            const { t: t3 } = useTranslation();
            useTranslation(stable);
        `);
        assert.deepEqual([...new Set(f.declaredNs)].sort(), ['auth', 'budget', 'common']);
        assert.equal(f.dynamicNs, true);
    });

    it('classe les littéraux t(), *Key et any', () => {
        const f = analyzeSource(`
            const { t } = useTranslation('common');
            t('hello');
            t('ns:cross');
            const M = [{ labelKey: 'items.today', descKey: 'ns:desc' }];
            const fallbackKey = 'ns:fb';
            t(module.labelKey);
            const autre = 'chaine:quelconque';
        `);
        const byKind = (k) => f.literals.filter((l) => l.kind === k).map((l) => l.value);
        assert.deepEqual(byKind('t').sort(), ['hello', 'ns:cross']);
        assert.deepEqual(byKind('keyProp').sort(), ['items.today', 'ns:desc', 'ns:fb']);
        assert.ok(byKind('any').includes('chaine:quelconque'));
        assert.equal(f.opaqueCalls.length, 1);
        assert.equal(f.opaqueCalls[0].shape, 'member');
    });

    it('repère les templates dynamiques avec leur préfixe et defaultValue', () => {
        const f = analyzeSource("t(`recipes:categories.${value}`, { defaultValue: value });");
        assert.equal(f.templates.length, 1);
        assert.equal(f.templates[0].prefix, 'recipes:categories.');
        assert.equal(f.templates[0].hasDefaultValue, true);
    });

    it('ignore les props *Key denylistées (dataKey Recharts) et les alias de type', () => {
        const f = analyzeSource(`
            type SectionKey = 'appointments' | 'tasks';
            const el = <Bar dataKey="recurring" nameKey="category" />;
            const state = { loadedYearKey: '' };
        `);
        assert.deepEqual(f.literals.filter((l) => l.kind === 'keyProp'), []);
    });
});

// ── Analyse projet : résolution et candidats ─────────────────────────────────

describe('analyzeProject — littéraux', () => {
    it('résout littéral simple, cross-ns et multi-ligne ; le reste est candidat', () => {
        const { srcDir } = makeFixture({
            'i18n/locales/en/common.json': { hello: 'Hello', bye: 'Bye' },
            'i18n/locales/en/auth.json': { login: { title: 'Login', subtitle: 'Sub' } },
            'app.ts': `
                import { useTranslation } from 'react-i18next';
                const { t } = useTranslation('common');
                t('hello');
                t(
                    'bye'
                );
                t('auth:login.title');
            `,
        });
        const report = analyzeProject({ srcDir });
        const ids = candidateIds(report);
        assert.deepEqual(ids, ['auth:login.subtitle'], 'seule la clé non référencée est candidate');
        assert.equal(report.counters.literalsUnresolved, 0);
    });

    it('defaultValue compte comme usage', () => {
        const { srcDir } = makeFixture({
            'i18n/locales/en/common.json': { hello: 'Hello', bye: 'Bye' },
            'app.ts': "const { t } = useTranslation('common'); t('hello', { defaultValue: 'Hi' });",
        });
        const report = analyzeProject({ srcDir });
        assert.deepEqual(candidateIds(report), ['common:bye']);
    });

    it('en cas d\'ambiguïté (clé présente dans plusieurs ns de l\'union), ne conclut pas', () => {
        const { srcDir } = makeFixture({
            'i18n/locales/en/common.json': { shared: 'C', onlyCommon: 'x' },
            'i18n/locales/en/auth.json': { shared: 'A', onlyAuth: 'y' },
            'app.ts': `
                const { t } = useTranslation(['common', 'auth']);
                t('shared');
                t('onlyCommon');
            `,
        });
        const report = analyzeProject({ srcDir });
        const ids = candidateIds(report);
        assert.ok(!ids.includes('common:shared') && !ids.includes('auth:shared'), 'clé ambiguë protégée des deux côtés');
        assert.ok(ids.includes('auth:onlyAuth'), 'clé réellement inutilisée candidate');
        assert.ok(!ids.includes('common:onlyCommon'));
        assert.ok(warningKinds(report).includes('ambiguous'));
    });

    it('un littéral hors ns déclarés mais unique globalement compte comme usage (prudence)', () => {
        const { srcDir } = makeFixture({
            'i18n/locales/en/common.json': { hello: 'Hello' },
            'i18n/locales/en/nav.json': { items: { today: 'Today' } },
            'data.ts': 'export const NAV = [{ labelKey: \'items.today\' }];',
        });
        const report = analyzeProject({ srcDir });
        assert.deepEqual(candidateIds(report), ['common:hello'], 'items.today résolu vers nav par repli global');
    });
});

describe('analyzeProject — pluriels et returnObjects', () => {
    it('une référence à la base marque toute la famille de pluriel ; famille non référencée = candidats', () => {
        const { srcDir } = makeFixture({
            'i18n/locales/en/budget.json': {
                items_one: '1 item',
                items_other: '{{count}} items',
                unused_one: '1 unused',
                unused_other: '{{count}} unused',
                plain: 'Plain',
            },
            'app.ts': `
                const { t } = useTranslation('budget');
                t('items', { count: 2 });
                t('plain');
            `,
        });
        const report = analyzeProject({ srcDir });
        assert.deepEqual(candidateIds(report), ['budget:unused_one', 'budget:unused_other']);
        const fam = report.candidates.find((c) => c.key === 'unused_one');
        assert.equal(fam.family, 'budget:unused', 'famille signalée sur le candidat');
    });

    it('une référence directe à une variante suffixée protège toute la famille (prudence)', () => {
        const { srcDir } = makeFixture({
            'i18n/locales/en/budget.json': { items_one: '1', items_other: '2' },
            'app.ts': "const { t } = useTranslation('budget'); t('items_one');",
        });
        const report = analyzeProject({ srcDir });
        assert.deepEqual(candidateIds(report), [], 'items_other protégé par la famille');
    });

    it('returnObjects : le noeud tableau référencé est utilisé, les autres tableaux sont candidats', () => {
        const { srcDir } = makeFixture({
            'i18n/locales/en/common.json': {
                days: ['Mon', 'Tue'],
                months: ['Jan', 'Feb'],
                label: 'Label',
            },
            'app.ts': `
                const { t } = useTranslation('common');
                const days = t('days', { returnObjects: true });
                t('label');
            `,
        });
        const report = analyzeProject({ srcDir });
        const ids = candidateIds(report);
        assert.deepEqual(ids, ['common:months']);
        assert.equal(report.candidates[0].kind, 'array', 'candidat tableau typé array');
    });
});

describe('analyzeProject — dynamique', () => {
    it('template ouvert avec defaultValue → warning, préfixe protégé, pas de candidat mort', () => {
        const { srcDir } = makeFixture({
            'i18n/locales/en/holidays.json': {
                names: { newYear: 'New Year', christmas: 'Christmas' },
                title: 'Holidays',
            },
            'app.ts': `
                const { t } = useTranslation('holidays');
                const name = (key) => t(\`names.\${key}\`, { defaultValue: key });
                t('title');
            `,
        });
        const report = analyzeProject({ srcDir });
        assert.deepEqual(candidateIds(report), [], 'aucune clé sous names.* n\'est candidate');
        const w = report.warnings.find((x) => x.kind === 'dynamic-template');
        assert.ok(w, 'warning dynamic-template présent');
        assert.match(w.message, /defaultValue/);
        assert.equal(report.protectedPrefixes.length, 1);
        assert.equal(report.protectedPrefixes[0].ns, 'holidays');
        assert.equal(report.protectedPrefixes[0].prefix, 'names.');
    });

    it('template préfixé ns: protège le sous-arbre du ns indiqué', () => {
        const { srcDir } = makeFixture({
            'i18n/locales/en/recipes.json': { categories: { a: 'A', b: 'B' }, title: 'T' },
            'i18n/locales/en/common.json': { hello: 'H' },
            'app.ts': "const { t } = useTranslation('common'); t(`recipes:categories.${v}`); t('hello');",
        });
        const report = analyzeProject({ srcDir });
        assert.deepEqual(candidateIds(report), ['recipes:title'], 'seul recipes:title hors préfixe est candidat');
    });

    it('t(variable) opaque → warning ; les littéraux de la table *Key du même fichier font foi', () => {
        const { srcDir } = makeFixture({
            'i18n/locales/en/nav.json': { items: { today: 'Today', tasks: 'Tasks' } },
            'i18n/locales/en/common.json': { hello: 'H' },
            'data.ts': "export const NAV = [{ labelKey: 'nav:items.today' }, { labelKey: 'nav:items.tasks' }];",
            'app.ts': `
                import { NAV } from './data';
                const { t } = useTranslation('common');
                NAV.map((item) => t(item.labelKey));
                t('hello');
            `,
        });
        const report = analyzeProject({ srcDir });
        assert.deepEqual(candidateIds(report), [], 'les deux labelKey sont des preuves');
        assert.ok(warningKinds(report).includes('opaque-call'), 'appel t(item.labelKey) signalé');
    });

    it('fallbackKey littéral (défaut de paramètre + site d\'appel) compte comme usage', () => {
        const { srcDir } = makeFixture({
            'i18n/locales/en/budget.json': { errors: { generic: 'G', save: 'S', other: 'O' } },
            'lib.ts': `
                export function friendlyApiError(err, t, fallbackKey = 'budget:errors.generic') {
                    return t(fallbackKey);
                }
            `,
            'app.ts': `
                import { friendlyApiError } from './lib';
                const { t } = useTranslation('common');
                friendlyApiError(e, t, 'budget:errors.save');
            `,
        });
        const report = analyzeProject({ srcDir });
        assert.deepEqual(candidateIds(report), ['budget:errors.other']);
        assert.ok(warningKinds(report).includes('opaque-call'), 't(fallbackKey) signalé en warning');
    });

    it('useTranslation(variable) → warning dynamic-ns', () => {
        const { srcDir } = makeFixture({
            'i18n/locales/en/common.json': { hello: 'H' },
            'app.ts': 'const stable = ["common"]; useTranslation(stable);',
        });
        const report = analyzeProject({ srcDir });
        assert.ok(warningKinds(report).includes('dynamic-ns'));
    });

    it('appels t() imbriqués dans un template literal sont détectés (régression)', () => {
        const { srcDir } = makeFixture({
            'i18n/locales/en/budget.json': { items_one: '1', items_other: '2', other: 'O' },
            'app.ts': 'const { t } = useTranslation(\'budget\'); const d = ` total: ${t(\'items\', { count: 2 })} !`;',
        });
        const report = analyzeProject({ srcDir });
        assert.deepEqual(candidateIds(report), ['budget:other'], 'la famille items est utilisée via le template imbriqué');
    });

    it('appels t() après un tag JSX fermant sur la même ligne sont détectés (régression)', () => {
        const { srcDir } = makeFixture({
            'i18n/locales/en/common.json': { before: 'B', after: 'A', other: 'O' },
            'app.tsx': "const { t } = useTranslation('common'); const x = <em>{t('before')}</em>{t('after')};",
        });
        const report = analyzeProject({ srcDir });
        assert.deepEqual(candidateIds(report), ['common:other']);
    });

    it('dataKey Recharts n\'est pas une preuve i18n', () => {
        const { srcDir } = makeFixture({
            'i18n/locales/en/budget.json': { recurring: { a: 'A' }, title: 'T' },
            'app.tsx': "const { t } = useTranslation('budget'); const x = <Bar dataKey=\"recurring\" name={t('title')} />;",
        });
        const report = analyzeProject({ srcDir });
        assert.deepEqual(candidateIds(report), ['budget:recurring.a'], 'dataKey="recurring" ne marque pas le sous-arbre');
    });
});

describe('analyzeProject — commentaires, tests, allowlist', () => {
    it('un faux t(\'ns:fake\') dans un commentaire ne compte pas comme usage', () => {
        const { srcDir } = makeFixture({
            'i18n/locales/en/common.json': { hello: 'H', bye: 'B', alsoBye: 'AB' },
            'app.ts': `
                const { t } = useTranslation('common');
                // t('bye') — exemple dans un commentaire
                /* t('alsoBye') */
                t('hello');
            `,
        });
        const report = analyzeProject({ srcDir });
        assert.deepEqual(candidateIds(report), ['common:alsoBye', 'common:bye'], 'les clés ne sont citées qu\'en commentaire → candidates');
    });

    it('une clé utilisée uniquement dans un fichier de test n\'est pas candidate', () => {
        const { srcDir } = makeFixture({
            'i18n/locales/en/common.json': { hello: 'H', testOnly: 'T', unused: 'U' },
            'app.ts': "const { t } = useTranslation('common'); t('hello');",
            'app.test.ts': `
                import { describe, it } from 'vitest';
                describe('x', () => { it('y', () => { const { t } = useTranslation('common'); t('testOnly'); }); });
            `,
        });
        const report = analyzeProject({ srcDir });
        assert.deepEqual(candidateIds(report), ['common:unused']);
        assert.equal(report.counters.testFilesScanned, 1);
    });

    it('allowlist : entrée appliquée, entrées périmées signalées', () => {
        const { root, srcDir } = makeFixture({
            'i18n/locales/en/common.json': { hello: 'H', bye: 'B', gone: 'G' },
            'app.ts': "const { t } = useTranslation('common'); t('hello');",
        });
        const allowlistPath = path.join(root, 'allowlist.json');
        fs.writeFileSync(allowlistPath, JSON.stringify({
            keys: ['common:bye', 'common:hello', 'common:inexistant'],
        }));
        const report = analyzeProject({ srcDir, allowlist: allowlistPath });
        assert.deepEqual(candidateIds(report), ['common:gone'], 'common:bye masqué par l\'allowlist');
        assert.deepEqual(report.allowlist.applied, ['common:bye']);
        assert.deepEqual(report.allowlist.stale.sort(), ['common:hello', 'common:inexistant'], 'entrée sur clé utilisée + clé inexistante = périmées');
        assert.ok(warningKinds(report).includes('stale-allowlist'));
    });

    it('allowlist sur une base de pluriel masque toute la famille', () => {
        const { root, srcDir } = makeFixture({
            'i18n/locales/en/budget.json': { items_one: '1', items_other: '2', other: 'O' },
            'app.ts': "const { t } = useTranslation('budget'); t('other');",
        });
        const allowlistPath = path.join(root, 'allowlist.json');
        fs.writeFileSync(allowlistPath, JSON.stringify(['budget:items']));
        const report = analyzeProject({ srcDir, allowlist: allowlistPath });
        assert.deepEqual(candidateIds(report), [], 'famille items masquée via sa base');
        assert.deepEqual(report.allowlist.stale, []);
    });
});

// ── Sortie texte & CLI ───────────────────────────────────────────────────────

describe('formatTextReport', () => {
    it('produit un rapport texte avec compteurs, candidats, warnings et limites', () => {
        const { srcDir } = makeFixture({
            'i18n/locales/en/common.json': { hello: 'H', bye: 'B' },
            'app.ts': "const { t } = useTranslation('common'); t('hello'); t(`dyn.${x}`);",
        });
        const report = analyzeProject({ srcDir });
        const text = formatTextReport(report);
        assert.match(text, /CANDIDATS à revue humaine : 1/);
        assert.match(text, /common:bye/);
        assert.match(text, /REPORT-ONLY/);
        assert.match(text, /Limites assumées/);
        assert.match(text, /dynamic-template/);
    });
});

describe('CLI', () => {
    const runCli = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });

    it('exit 0 avec candidats, sortie JSON parsable sur stdout', () => {
        const { srcDir } = makeFixture({
            'i18n/locales/en/common.json': { hello: 'H', bye: 'B' },
            'app.ts': "const { t } = useTranslation('common'); t('hello');",
        });
        const res = runCli(['--json', '--src', srcDir]);
        assert.equal(res.status, 0, res.stderr);
        const report = JSON.parse(res.stdout);
        assert.deepEqual(candidateIds(report), ['common:bye']);
        assert.equal(report.tool.name, 'i18n-usage');
    });

    it('exit 0 en sortie texte par défaut, --out écrit le fichier', () => {
        const { root, srcDir } = makeFixture({
            'i18n/locales/en/common.json': { hello: 'H' },
            'app.ts': "const { t } = useTranslation('common'); t('hello');",
        });
        const out = path.join(root, 'report.txt');
        const res = runCli(['--src', srcDir, '--out', out]);
        assert.equal(res.status, 0, res.stderr);
        assert.match(fs.readFileSync(out, 'utf8'), /\[i18n-usage\]/);
    });

    it('exit 2 sur argument inconnu, exit 1 sur src inexistant', () => {
        assert.equal(runCli(['--nope']).status, 2);
        assert.equal(runCli(['--src', '/chemin/inexistant']).status, 1);
        assert.equal(runCli(['--help']).status, 0);
    });

    it('parseArgs gère les flags et leurs valeurs', () => {
        const opts = parseArgs(['--json', '--out', 'f.json', '--allowlist', 'a.json', '--quiet']);
        assert.equal(opts.json, true);
        assert.equal(opts.out, 'f.json');
        assert.equal(opts.allowlist, 'a.json');
        assert.equal(opts.quiet, true);
        assert.throws(() => parseArgs(['--out']));
    });
});
