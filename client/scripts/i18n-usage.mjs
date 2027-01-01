#!/usr/bin/env node
/**
 * i18n-usage — détecteur conservateur de CANDIDATS de clés i18n inutilisées.
 *
 * REPORT-ONLY : cet outil ne supprime rien, n'échoue jamais sur des candidats
 * (exit 0 par défaut) et n'est branché ni au build ni à la CI. Il produit une
 * liste de clés à REVUE HUMAINE, pas une preuve d'absence d'usage.
 *
 * Ce que l'outil fait :
 *  - scanne tout client/src (tests INCLUS comme preuves d'usage), commentaires
 *    exclus, via un tokenizer maison (strings/templates/regEx préservés) ;
 *  - résout les littéraux t('ns:key') et t('key') via l'union des namespaces
 *    déclarés dans le fichier (useTranslation) + cross-refs + 'common' ;
 *    en cas d'ambiguïté, ne conclut pas (protège toutes les correspondances) ;
 *  - gère les familles de pluriel (_one/_other/…), les noeuds tableau
 *    returnObjects, les propriétés *Key (labelKey/descKey/tabLabelKey…),
 *    les tables de correspondance (littéraux 'ns:key' — ou pointés uniques —
 *    présents n'importe où dans le code) et les fallbackKey littéraux ;
 *  - les templates dynamiques protègent leur préfixe + warning ; les appels
 *    opaques t(variable) produisent des warnings. Jamais de candidat « mort »
 *    sur la seule base d'un préfixe incomplètement analysé.
 *
 * Limits assumées (voir aussi report.limits) : une clé référencée uniquement
 * via une chaîne calculée à l'exécution sans aucun littéral trace nulle part
 * peut être manquée. Chaque appel opaque est listé en warning pour revue
 * manuelle. defaultValue compte comme usage.
 *
 * Usage :
 *   node scripts/i18n-usage.mjs [--json] [--out <file>] [--allowlist <file>]
 *                               [--src <dir>] [--locales <dir>] [--quiet]
 * Exit codes : 0 = analyse exécutée (candidats ou non) ;
 *              1 = erreur bloquante (locales illisibles, JSON invalide, src absent) ;
 *              2 = usage CLI invalide.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const TOOL_VERSION = '1.0.0';
export const DEFAULT_NS = 'common';
export const PLURAL_SUFFIXES = ['', '_zero', '_one', '_two', '_few', '_many', '_other'];
const PLURAL_CATEGORY = /^(.*)_(zero|one|two|few|many|other)$/;
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const KEY_PROP = /Key$/;
// Props *Key qui ne désignent PAS une clé i18n (Recharts, état local, tests).
// La résolution ci-dessous reste un filet de sécurité : une valeur qui ne
// résout vers aucune feuille n'est jamais comptée comme preuve.
const KEY_PROP_DENY = new Set(['dataKey', 'nameKey', 'loadedYearKey', 'excludeKey']);
const NS_PREFIX = /^([A-Za-z0-9_-]+):(.+)$/;

// ── Tokenizer ────────────────────────────────────────────────────────────────
// Assez complet pour ne jamais confondre commentaire et code : les littéraux
// (strings, templates imbriqués, regex) sont préservés, les commentaires // et
// /* */ sont sautés. C'est ce qui garantit qu'un faux t('ns:fake') dans un
// commentaire ne compte pas comme usage, et qu'un vrai appel n'est jamais mangé
// par un strip naïf (ex. les regex de routeNamespaces.test.ts contiennent //).

const REGEX_ALLOWED_AFTER_KEYWORD = new Set([
    'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void',
    'case', 'do', 'else', 'yield', 'await', 'throw',
]);

const isIdentStart = (ch) => /[A-Za-z_$]/.test(ch);
const isIdentPart = (ch) => /[A-Za-z0-9_$]/.test(ch);

function decodeEscape(ch) {
    switch (ch) {
        case 'n': return '\n';
        case 't': return '\t';
        case 'r': return '\r';
        case 'b': return '\b';
        case 'f': return '\f';
        case 'v': return '\v';
        case '0': return '\0';
        default: return ch; // \' \" \\ \` \/ etc. → le caractère lui-même
    }
}

/**
 * Tokenize du code source. Retourne { tokens, commentCount }.
 * Formes de tokens :
 *   { type: 'ident',  value, line }
 *   { type: 'string', value, line }                              — décodé
 *   { type: 'template', quasis: string[], exprs: tokens[][], line } — exprs = tokens des ${…} (récursif)
 *   { type: 'punct',  value, line }
 *   { type: 'number' | 'regex', value, line }
 */
export function tokenize(code, startLine = 1) {
    const tokens = [];
    let i = 0;
    let line = startLine;
    let commentCount = 0;
    const n = code.length;

    const prevSignificant = () => (tokens.length > 0 ? tokens[tokens.length - 1] : null);

    const readString = (quote) => {
        // i pointe sur le quote ouvrant ; retourne la valeur décodée
        i += 1;
        let value = '';
        while (i < n) {
            const ch = code[i];
            if (ch === '\\') {
                value += decodeEscape(code[i + 1] ?? '');
                if (code[i + 1] === '\n') line += 1;
                i += 2;
                continue;
            }
            if (ch === quote) {
                i += 1;
                return value;
            }
            if (ch === '\n') line += 1;
            value += ch;
            i += 1;
        }
        return value; // non terminé : on garde ce qu'on a
    };

    // Saute un littéral quoté (i sur le quote ouvrant). Pour les backticks,
    // gère les ${…} imbriqués récursivement.
    const skipQuoted = (quote) => {
        i += 1;
        while (i < n) {
            const ch = code[i];
            if (ch === '\\') { i += 2; continue; }
            if (ch === '\n') line += 1;
            if (ch === quote) { i += 1; return; }
            if (quote === '`' && ch === '$' && code[i + 1] === '{') {
                i += 2;
                skipBraces();
                continue;
            }
            i += 1;
        }
    };

    // Saute un bloc { … } (i juste après le '{' ouvrant), en respectant les
    // littéraux et commentaires qu'il contient.
    const skipBraces = () => {
        let depth = 1;
        while (i < n && depth > 0) {
            const ch = code[i];
            if (ch === '\n') { line += 1; i += 1; continue; }
            if (ch === "'" || ch === '"' || ch === '`') { skipQuoted(ch); continue; }
            if (ch === '/' && code[i + 1] === '/') {
                while (i < n && code[i] !== '\n') i += 1;
                continue;
            }
            if (ch === '/' && code[i + 1] === '*') {
                i += 2;
                while (i < n && !(code[i] === '*' && code[i + 1] === '/')) {
                    if (code[i] === '\n') line += 1;
                    i += 1;
                }
                i += 2;
                continue;
            }
            if (ch === '{') depth += 1;
            else if (ch === '}') depth -= 1;
            i += 1;
        }
    };

    const readTemplate = () => {
        // i pointe sur le backtick ouvrant
        const startLine = line;
        i += 1;
        const quasis = [];
        const exprs = [];
        let current = '';
        while (i < n) {
            const ch = code[i];
            if (ch === '\\') {
                current += decodeEscape(code[i + 1] ?? '');
                if (code[i + 1] === '\n') line += 1;
                i += 2;
                continue;
            }
            if (ch === '`') {
                i += 1;
                quasis.push(current);
                return { type: 'template', quasis, exprs, line: startLine };
            }
            if (ch === '$' && code[i + 1] === '{') {
                quasis.push(current);
                current = '';
                i += 2;
                const exprStart = i;
                const exprLine = line;
                skipBraces();
                // Les expressions ${…} sont du vrai code (elles contiennent
                // souvent des appels t()) : on les tokenize récursivement en
                // conservant la numérotation de lignes absolue.
                const exprCode = code.slice(exprStart, Math.max(exprStart, i - 1));
                exprs.push(tokenize(exprCode, exprLine).tokens);
                continue;
            }
            if (ch === '\n') line += 1;
            current += ch;
            i += 1;
        }
        quasis.push(current);
        return { type: 'template', quasis, exprs, line: startLine };
    };

    const regexAllowed = () => {
        const prev = prevSignificant();
        if (!prev) return true;
        if (prev.type === 'ident') return REGEX_ALLOWED_AFTER_KEYWORD.has(prev.value);
        if (prev.type === 'punct') {
            // ')' ']' '}' terminent une expression → division. '<' est exclu :
            // dans du JSX, `</em>` `</>` sont des tags fermants et non une
            // regex — sinon le « regex » avale le reste de la ligne (appels
            // t() compris). Aucune regex après '<' n'existe dans ce codebase.
            return ![')', ']', '}', '<'].includes(prev.value);
        }
        return false; // string, template, number, regex → division
    };

    const readRegex = () => {
        // i pointe sur '/' ouvrant
        i += 1;
        let inClass = false;
        while (i < n) {
            const ch = code[i];
            if (ch === '\\') { i += 2; continue; }
            if (ch === '\n') return; // regex non terminée : abandon
            if (ch === '[') inClass = true;
            else if (ch === ']') inClass = false;
            else if (ch === '/' && !inClass) {
                i += 1;
                while (i < n && /[a-z]/.test(code[i])) i += 1; // flags
                return;
            }
            i += 1;
        }
    };

    while (i < n) {
        const ch = code[i];
        if (ch === '\n') { line += 1; i += 1; continue; }
        if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\f' || ch === '\v' || ch === '\u00a0') { i += 1; continue; }

        // Commentaires (sautés, comptés)
        if (ch === '/' && code[i + 1] === '/') {
            commentCount += 1;
            while (i < n && code[i] !== '\n') i += 1;
            continue;
        }
        if (ch === '/' && code[i + 1] === '*') {
            commentCount += 1;
            i += 2;
            while (i < n && !(code[i] === '*' && code[i + 1] === '/')) {
                if (code[i] === '\n') line += 1;
                i += 1;
            }
            i += 2;
            continue;
        }

        // Littéraux
        if (ch === "'" || ch === '"') {
            const startLine = line;
            const value = readString(ch);
            tokens.push({ type: 'string', value, line: startLine });
            continue;
        }
        if (ch === '`') {
            tokens.push(readTemplate());
            continue;
        }
        if (ch === '/' && regexAllowed()) {
            const startLine = line;
            readRegex();
            tokens.push({ type: 'regex', value: '', line: startLine });
            continue;
        }

        if (isIdentStart(ch)) {
            const start = i;
            const startLine = line;
            while (i < n && isIdentPart(code[i])) i += 1;
            tokens.push({ type: 'ident', value: code.slice(start, i), line: startLine });
            continue;
        }
        if (/[0-9]/.test(ch)) {
            const start = i;
            const startLine = line;
            while (i < n && /[0-9a-fA-FxXoObB._]/.test(code[i])) i += 1;
            tokens.push({ type: 'number', value: code.slice(start, i), line: startLine });
            continue;
        }

        tokens.push({ type: 'punct', value: ch, line });
        i += 1;
    }

    return { tokens, commentCount };
}

// ── Analyse d'un fichier source ──────────────────────────────────────────────

/**
 * Extrait les faits i18n d'un fichier. La résolution contre le catalogue se
 * fait au niveau projet (analyzeProject).
 *
 * findings.literals : { value, line, kind } avec kind =
 *   't'      — 1er argument littéral d'un appel t(…) (string ou template statique) ;
 *   'keyProp'— valeur littérale d'une propriété *Key (labelKey: …) ou d'un
 *              paramètre *Key avec défaut (fallbackKey = …) ;
 *   'any'    — tout autre littéral string/template-statique du fichier :
 *              ne compte que s'il est préfixé « ns: » connu, ou pointé et
 *              globalement unique (tables de correspondance).
 * findings.templates  : templates dynamiques de t(…) { prefix, line, hasDefaultValue }.
 * findings.opaqueCalls: appels t(…) dont le 1er argument n'est pas un littéral.
 */
export function analyzeSource(code, fileRel = '<memory>') {
    const { tokens, commentCount } = tokenize(code);
    const findings = {
        file: fileRel,
        commentCount,
        declaredNs: [],
        dynamicNs: false,
        literals: [],
        templates: [],
        opaqueCalls: [],
    };

    const isPunct = (tok, v) => tok && tok.type === 'punct' && tok.value === v;
    const isIdent = (tok, v) => tok && tok.type === 'ident' && (v === undefined || tok.value === v);

    // Parcourt un niveau de tokens (le fichier, ou une expression ${…} de
    // template — qui est du vrai code, souvent avec des appels t() imbriqués).
    const processTokens = (toks) => {
        const consumed = new Set(); // indices de tokens string/template déjà classés (locaux à ce niveau)

        const pushLiteral = (value, line, kind, tokenIdx) => {
            findings.literals.push({ value, line, kind });
            if (tokenIdx !== undefined) consumed.add(tokenIdx);
        };

        // Trouve le ')' qui ferme le '(' à la position openIdx.
        const matchingParen = (openIdx) => {
            let depth = 0;
            for (let k = openIdx; k < toks.length; k += 1) {
                const tok = toks[k];
                if (isPunct(tok, '(')) depth += 1;
                else if (isPunct(tok, ')')) {
                    depth -= 1;
                    if (depth === 0) return k;
                }
            }
            return toks.length - 1;
        };

        for (let idx = 0; idx < toks.length; idx += 1) {
            const tok = toks[idx];
            const next = toks[idx + 1];
            const prev = idx > 0 ? toks[idx - 1] : null;

            // Un template contient du vrai code dans ses ${…} : on y descend.
            if (tok.type === 'template') {
                for (const exprToks of tok.exprs) processTokens(exprToks);
            }

            // ── useTranslation(…)
            if (isIdent(tok, 'useTranslation') && isPunct(next, '(')) {
                const closeIdx = matchingParen(idx + 1);
                const first = toks[idx + 2];
                if (!first || isPunct(first, ')')) {
                    findings.declaredNs.push(DEFAULT_NS);
                } else if (first.type === 'string') {
                    if (!first.value.includes(':')) findings.declaredNs.push(first.value);
                } else if (isPunct(first, '[')) {
                    for (let k = idx + 3; k < closeIdx; k += 1) {
                        const t2 = toks[k];
                        if (isPunct(t2, ']')) break;
                        if (t2.type === 'string' && !t2.value.includes(':')) findings.declaredNs.push(t2.value);
                    }
                } else {
                    // useTranslation(variable) — namespaces déclarés inconnus
                    findings.dynamicNs = true;
                }
                continue;
            }

            // ── appel t(…) : ident 't' suivi de '(' (y compris .t( / i18n.t()
            // Garde-fou : une déclaration `function t(…)` n'est pas un appel.
            if (isIdent(tok, 't') && isPunct(next, '(') && !isIdent(prev, 'function')) {
                const openIdx = idx + 1;
                const closeIdx = matchingParen(openIdx);
                const first = toks[openIdx + 1];
                let hasDefaultValue = false;
                for (let k = openIdx + 1; k <= closeIdx; k += 1) {
                    if (isIdent(toks[k], 'defaultValue')) { hasDefaultValue = true; break; }
                }

                if (!first || isPunct(first, ')')) continue; // t() sans argument
                if (first.type === 'string') {
                    pushLiteral(first.value, first.line, 't', openIdx + 1);
                    continue;
                }
                if (first.type === 'template') {
                    if (first.exprs.length === 0) {
                        pushLiteral(first.quasis.join(''), first.line, 't', openIdx + 1);
                    } else {
                        findings.templates.push({
                            prefix: first.quasis[0] ?? '',
                            line: first.line,
                            hasDefaultValue,
                        });
                        consumed.add(openIdx + 1);
                    }
                    continue;
                }
                // Tout le reste : identifiant, membre, conditionnel, appel, concat…
                let shape = first.type;
                if (first.type === 'ident') {
                    const after = toks[openIdx + 2];
                    if (isPunct(after, '.') || (isPunct(after, '?') && isPunct(toks[openIdx + 3], '.'))) shape = 'member';
                    else if (isPunct(after, '(')) shape = 'call';
                    else if (isPunct(after, '?') || isPunct(after, '+')) shape = 'expression';
                    else shape = 'identifier';
                }
                findings.opaqueCalls.push({ line: first.line, shape, name: first.value ?? '' });
                continue;
            }

            // ── propriété / paramètre *Key suivi de : ou = puis d'un littéral
            // Gardes-fous : pas les props Recharts/état (denylist), pas un alias
            // de type (`type XKey = '…'`), pas une propriété d'interface (pas de
            // valeur littérale de toute façon).
            if (
                tok.type === 'ident' &&
                KEY_PROP.test(tok.value) &&
                tok.value.length > 3 &&
                !KEY_PROP_DENY.has(tok.value) &&
                !isIdent(prev, 'type') &&
                (isPunct(next, ':') || isPunct(next, '=')) &&
                toks[idx + 2] &&
                (toks[idx + 2].type === 'string' ||
                    (toks[idx + 2].type === 'template' && toks[idx + 2].exprs.length === 0))
            ) {
                const valueTok = toks[idx + 2];
                const value = valueTok.type === 'string' ? valueTok.value : valueTok.quasis.join('');
                pushLiteral(value, valueTok.line, 'keyProp', idx + 2);
                continue;
            }
        }

        // ── littéraux « any » de ce niveau : strings et templates statiques
        // non déjà classés. Ils ne compteront que préfixés ns: connu, ou
        // pointés globalement uniques (tables de correspondance).
        for (let idx = 0; idx < toks.length; idx += 1) {
            if (consumed.has(idx)) continue;
            const tok = toks[idx];
            if (tok.type === 'string') {
                findings.literals.push({ value: tok.value, line: tok.line, kind: 'any' });
            } else if (tok.type === 'template' && tok.exprs.length === 0) {
                findings.literals.push({ value: tok.quasis.join(''), line: tok.line, kind: 'any' });
            }
        }
    };

    processTokens(tokens);

    return findings;
}

// ── Catalogue des clés (locales canoniques en) ───────────────────────────────

/**
 * Aplatit les JSON de localesDir/<lng>/ en feuilles.
 * - string → feuille 'string' ; array → feuille 'array' (noeud returnObjects,
 *   ex. common:months) ; object → recursé (chemins internes conservés pour
 *   détecter les références à des noeuds internes → sous-arbre protégé).
 * Les familles de pluriel regroupent la base et ses suffixes (_one/_other/…).
 */
export function buildCatalog(localesDir, canonicalLanguage = 'en') {
    const canonicalDir = path.join(localesDir, canonicalLanguage);
    if (!fs.existsSync(canonicalDir)) {
        throw new Error(`[i18n-usage] canonical locale directory not found: ${canonicalDir}`);
    }
    const files = fs.readdirSync(canonicalDir).filter((f) => f.endsWith('.json')).sort();
    if (files.length === 0) {
        throw new Error(`[i18n-usage] no namespace JSON found in ${canonicalDir}`);
    }

    const namespaces = files.map((f) => f.replace(/\.json$/, ''));
    const leaves = new Map(); // « ns:path » → { ns, path, kind }
    const nodes = new Map(); // ns → Set<chemins d'objets internes>
    const errors = [];

    const walkNode = (ns, value, prefix) => {
        if (typeof value === 'string') {
            leaves.set(`${ns}:${prefix}`, { ns, path: prefix, kind: 'string' });
            return;
        }
        if (Array.isArray(value)) {
            leaves.set(`${ns}:${prefix}`, { ns, path: prefix, kind: 'array' });
            return;
        }
        if (value && typeof value === 'object') {
            if (prefix) {
                if (!nodes.has(ns)) nodes.set(ns, new Set());
                nodes.get(ns).add(prefix);
            }
            for (const [k, v] of Object.entries(value)) {
                walkNode(ns, v, prefix ? `${prefix}.${k}` : k);
            }
            return;
        }
        leaves.set(`${ns}:${prefix}`, { ns, path: prefix, kind: typeof value });
    };

    for (const ns of namespaces) {
        const file = path.join(canonicalDir, `${ns}.json`);
        let data;
        try {
            data = JSON.parse(fs.readFileSync(file, 'utf8'));
        } catch (error) {
            errors.push(`${file}: invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
            continue;
        }
        walkNode(ns, data, '');
    }

    // Familles de pluriel.
    //  passe 1 : les feuilles suffixées se regroupent sous « ns:base » ;
    //  passe 2 : une feuille nue qui est la base de frères suffixés les rejoint,
    //            sinon elle forme sa propre famille singleton.
    const leafFamily = new Map(); // leafId → familyId
    const familyMembers = new Map(); // familyId → Set<leafId>
    const baseOf = (leafPath) => {
        const segments = leafPath.split('.');
        const m = segments[segments.length - 1].match(PLURAL_CATEGORY);
        if (!m) return null;
        segments[segments.length - 1] = m[1];
        return segments.join('.');
    };
    const joinFamily = (familyId, leafId) => {
        leafFamily.set(leafId, familyId);
        if (!familyMembers.has(familyId)) familyMembers.set(familyId, new Set());
        familyMembers.get(familyId).add(leafId);
    };

    for (const [leafId, leaf] of leaves) {
        const base = baseOf(leaf.path);
        if (base) joinFamily(`${leaf.ns}:${base}`, leafId);
    }
    for (const [leafId, leaf] of leaves) {
        if (leafFamily.has(leafId)) continue; // déjà suffixé
        if (familyMembers.has(leafId)) joinFamily(leafId, leafId); // base nue de frères suffixés
        else joinFamily(leafId, leafId); // singleton
    }

    return { namespaces, leaves, nodes, leafFamily, familyMembers, errors, canonicalDir };
}

// ── Résolution d'une référence (ns, path) contre le catalogue ────────────────

/**
 * Que désigne la référence (ns, keyPath) ?
 *  - 'leaf'   : feuille exacte → sa famille de pluriel est concernée ;
 *  - 'family' : base de pluriel (keyPath + suffixe existe) → toute la famille ;
 *  - 'node'   : noeud objet interne → tout le sous-arbre est concerné ;
 *  - null     : aucune clé correspondante.
 * Retourne { kind, leafIds } — leafIds = feuilles marquées par cette référence.
 */
export function resolveReference(catalog, ns, keyPath) {
    const { leaves, nodes, leafFamily, familyMembers } = catalog;
    const exactId = `${ns}:${keyPath}`;
    if (leaves.has(exactId)) {
        const familyId = leafFamily.get(exactId);
        return { kind: 'leaf', leafIds: [...(familyMembers.get(familyId) ?? new Set([exactId]))] };
    }
    for (const suffix of PLURAL_SUFFIXES) {
        if (suffix === '') continue;
        const variantId = `${ns}:${keyPath}${suffix}`;
        if (leaves.has(variantId)) {
            const familyId = leafFamily.get(variantId);
            return { kind: 'family', leafIds: [...(familyMembers.get(familyId) ?? new Set([variantId]))] };
        }
    }
    const subtree = [];
    for (const [leafId, leaf] of leaves) {
        if (leaf.ns === ns && (leaf.path === keyPath || leaf.path.startsWith(`${keyPath}.`))) subtree.push(leafId);
    }
    if (subtree.length > 0) return { kind: 'node', leafIds: subtree };
    if ((nodes.get(ns) ?? new Set()).has(keyPath)) return { kind: 'node', leafIds: [] };
    return null;
}

/** Feuilles dont le chemin correspond au préfixe brut d'un template dynamique. */
function leavesUnderPrefix(catalog, ns, prefix) {
    const out = [];
    const bare = prefix.endsWith('.') ? prefix.slice(0, -1) : null;
    for (const [leafId, leaf] of catalog.leaves) {
        if (leaf.ns !== ns) continue;
        if (leaf.path.startsWith(prefix)) out.push(leafId);
        else if (bare && (leaf.path === bare || leaf.path.startsWith(`${bare}.`))) out.push(leafId);
    }
    return out;
}

// ── Allowlist ────────────────────────────────────────────────────────────────

function loadAllowlist(filePath) {
    const entries = new Set();
    if (!filePath) return { path: null, entries };
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) {
        throw new Error(`[i18n-usage] allowlist file not found: ${resolved}`);
    }
    let data;
    try {
        data = JSON.parse(fs.readFileSync(resolved, 'utf8'));
    } catch (error) {
        throw new Error(`[i18n-usage] invalid allowlist JSON ${resolved}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const list = Array.isArray(data) ? data : Array.isArray(data?.keys) ? data.keys : null;
    if (!list) {
        throw new Error(`[i18n-usage] allowlist ${resolved} must be a JSON array of "ns:key" or an object with a "keys" array.`);
    }
    for (const entry of list) {
        if (typeof entry === 'string' && entry.includes(':')) entries.add(entry);
    }
    return { path: resolved, entries };
}

// ── Analyse projet ───────────────────────────────────────────────────────────

const walkSourceFiles = (dir) => {
    const out = [];
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name === 'locales' || entry.name === 'node_modules') continue;
            out.push(...walkSourceFiles(full));
        } else if (SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
            out.push(full);
        }
    }
    return out.sort();
};

/**
 * Analyse complète. Options :
 *   srcDir      — racine des sources (défaut : <script>/../src) ;
 *   localesDir  — racine des locales (défaut : <srcDir>/i18n/locales) ;
 *   allowlist   — chemin d'un fichier JSON (tableau de "ns:key" ou {keys:[…]}) .
 * Retourne le rapport (objet sérialisable). Lève une Error sur erreur bloquante.
 */
export function analyzeProject(options = {}) {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const srcDir = path.resolve(options.srcDir ?? path.join(here, '..', 'src'));
    const localesDir = path.resolve(options.localesDir ?? path.join(srcDir, 'i18n', 'locales'));

    if (!fs.existsSync(srcDir)) {
        throw new Error(`[i18n-usage] source directory not found: ${srcDir}`);
    }
    const catalog = buildCatalog(localesDir, options.canonicalLanguage ?? 'en');
    if (catalog.errors.length > 0) {
        throw new Error(`[i18n-usage] invalid canonical locale JSON:\n${catalog.errors.join('\n')}`);
    }

    const warnings = [];
    const warn = (file, line, kind, message) => {
        warnings.push({ file, line: line ?? null, kind, message });
    };

    const used = new Map(); // leafId → proofs[{file,line,via}]
    const protectedLeaves = new Set();
    const protectedPrefixes = [];
    const markUsed = (leafIds, proof) => {
        for (const id of leafIds) {
            if (!used.has(id)) used.set(id, []);
            used.get(id).push(proof);
        }
    };
    const markProtected = (leafIds) => {
        for (const id of leafIds) protectedLeaves.add(id);
    };

    const files = walkSourceFiles(srcDir);
    const nsFiles = new Map(); // ns → Set<fileRel>
    const noteNsFile = (ns, fileRel) => {
        if (!nsFiles.has(ns)) nsFiles.set(ns, new Set());
        nsFiles.get(ns).add(fileRel);
    };

    const counters = {
        filesScanned: 0,
        testFilesScanned: 0,
        commentsSkipped: 0,
        literalsTotal: 0,
        literalsResolved: 0,
        literalsAmbiguous: 0,
        literalsUnresolved: 0,
        explicitNsLiterals: 0,
        keyPropLiterals: 0,
        tableLiterals: 0,
        dynamicTemplates: 0,
        opaqueCalls: 0,
        dynamicNsFiles: 0,
    };

    // 1er passage : collecte des faits par fichier
    const perFile = [];
    for (const file of files) {
        const fileRel = path.relative(srcDir, file);
        let code;
        try {
            code = fs.readFileSync(file, 'utf8');
        } catch (error) {
            warn(fileRel, null, 'read-error', `unreadable file: ${error instanceof Error ? error.message : String(error)}`);
            continue;
        }
        const findings = analyzeSource(code, fileRel);
        counters.filesScanned += 1;
        if (/\.(test|spec)\.(ts|tsx|js|jsx|mjs|cjs)$/.test(fileRel)) counters.testFilesScanned += 1;
        counters.commentsSkipped += findings.commentCount;
        if (findings.dynamicNs) {
            counters.dynamicNsFiles += 1;
            warn(fileRel, null, 'dynamic-ns', 'useTranslation(…) avec argument non littéral : namespaces déclarés de ce fichier inconnus — résolution des littéraux sans préfixe dégradée (repli global).');
        }
        perFile.push(findings);
    }

    // 2e passage : résolution
    for (const findings of perFile) {
        const fileRel = findings.file;
        // Union des ns du fichier : déclarés + common + cross-refs (littéraux ns:…)
        const union = new Set([DEFAULT_NS, ...findings.declaredNs]);
        for (const lit of findings.literals) {
            const m = lit.value.match(NS_PREFIX);
            if (m && catalog.namespaces.includes(m[1])) {
                union.add(m[1]);
                noteNsFile(m[1], fileRel);
            }
        }
        for (const ns of findings.declaredNs) noteNsFile(ns, fileRel);
        noteNsFile(DEFAULT_NS, fileRel);

        // Littéral préfixé « ns:key » → résolu directement.
        // Retourne true si le littéral était préfixé (traité, pas de repli).
        const resolvePrefixed = (lit) => {
            const m = lit.value.match(NS_PREFIX);
            if (!m) return false;
            const [, ns, keyPath] = m;
            if (!catalog.namespaces.includes(ns)) {
                // Seul un littéral en position t() est assez fiable pour signaler
                // un namespace inconnu ; une prop *Key ou une chaîne quelconque
                // (URL, specifier d'import…) est ignorée silencieusement.
                if (lit.kind === 't') {
                    counters.literalsUnresolved += 1;
                    warn(fileRel, lit.line, 'unknown-ns', `littéral '${lit.value}' : namespace '${ns}' inconnu du catalogue — aucune preuve enregistrée.`);
                }
                return true;
            }
            const res = resolveReference(catalog, ns, keyPath);
            if (!res) {
                if (lit.kind !== 'any') {
                    counters.literalsUnresolved += 1;
                    warn(fileRel, lit.line, 'missing-key', `référence '${ns}:${keyPath}' sans clé correspondante dans en/${ns}.json (trou de contenu possible).`);
                }
                return true;
            }
            counters.literalsResolved += 1;
            if (lit.kind === 'any') counters.explicitNsLiterals += 1;
            if (res.kind === 'node' && lit.kind === 'keyProp') {
                // Une prop *Key pointant un noeud interne est une valeur de
                // données probable : on ne marque pas le sous-arbre.
                warn(fileRel, lit.line, 'internal-node', `'${ns}:${keyPath}' (prop *Key) désigne un noeud interne : non compté comme usage.`);
                return true;
            }
            if (res.kind === 'node') {
                warn(fileRel, lit.line, 'internal-node', `'${ns}:${keyPath}' désigne un noeud interne : tout le sous-arbre est marqué utilisé (returnObjects probable).`);
            }
            markUsed(res.leafIds, { file: fileRel, line: lit.line, via: lit.kind === 't' ? 't()' : lit.kind === 'keyProp' ? 'key-prop' : 'ns-literal' });
            return true;
        };

        // Littéral sans préfixe en position t()/*Key → union du fichier,
        // puis repli global (toujours prudent : ambiguïté → protection).
        const resolveUnprefixed = (lit) => {
            const isKeyProp = lit.kind === 'keyProp';
            const applySingle = (ns, res, via) => {
                if (res.kind === 'node' && isKeyProp) {
                    warn(fileRel, lit.line, 'internal-node', `'${lit.value}' (ns ${ns}, prop *Key) désigne un noeud interne : non compté comme usage (valeur de données probable).`);
                    return;
                }
                counters.literalsResolved += 1;
                if (res.kind === 'node') {
                    warn(fileRel, lit.line, 'internal-node', `'${lit.value}' (ns ${ns}) désigne un noeud interne : sous-arbre marqué utilisé (returnObjects probable).`);
                }
                markUsed(res.leafIds, { file: fileRel, line: lit.line, via });
            };
            const matches = [];
            for (const ns of union) {
                const res = resolveReference(catalog, ns, lit.value);
                if (res) matches.push({ ns, res });
            }
            if (matches.length === 1) {
                applySingle(matches[0].ns, matches[0].res, isKeyProp ? 'key-prop' : 't()');
                return;
            }
            if (matches.length > 1) {
                counters.literalsAmbiguous += 1;
                for (const { res } of matches) markProtected(res.leafIds);
                warn(fileRel, lit.line, 'ambiguous', `littéral '${lit.value}' ambigu : présent dans ${matches.map((m) => m.ns).join(', ')} (union du fichier) — aucune conclusion, correspondances protégées.`);
                return;
            }
            const global = [];
            for (const ns of catalog.namespaces) {
                const res = resolveReference(catalog, ns, lit.value);
                if (res) global.push({ ns, res });
            }
            if (global.length === 1) {
                applySingle(global[0].ns, global[0].res, 'global-fallback');
                // Avertissement seulement si le fichier déclare des ns : dans un
                // module de données pur (navigation.ts…), le repli global est le
                // chemin normal, pas une anomalie.
                if (findings.declaredNs.length > 0 || findings.dynamicNs) {
                    warn(fileRel, lit.line, 'outside-declared-ns', `littéral '${lit.value}' ne résout dans aucun ns déclaré du fichier mais existe dans '${global[0].ns}' — compté comme usage par prudence.`);
                }
                return;
            }
            if (global.length > 1) {
                counters.literalsAmbiguous += 1;
                for (const { res } of global) markProtected(res.leafIds);
                warn(fileRel, lit.line, 'ambiguous', `littéral '${lit.value}' absent de l'union du fichier et présent dans ${global.map((g) => g.ns).join(', ')} — protégé partout, aucune conclusion.`);
                return;
            }
            // Aucune correspondance : une prop *Key est probablement une donnée
            // sans rapport (silencieux) ; un littéral t() est signalé.
            if (!isKeyProp) {
                counters.literalsUnresolved += 1;
                warn(fileRel, lit.line, 'unresolved', `littéral '${lit.value}' ne correspond à aucune clé d'aucun namespace — ignoré (clé absente ou faux positif d'analyse).`);
            }
        };

        // Littéral « any » sans préfixe mais pointé : table de correspondance
        // potentielle (ex. valeurs consommées par t(variable)). Ne compte que
        // si la résolution globale est unique ; ambiguïté → protection.
        const resolveTableLiteral = (lit) => {
            if (!lit.value.includes('.')) return;
            const global = [];
            for (const ns of catalog.namespaces) {
                const res = resolveReference(catalog, ns, lit.value);
                if (res) global.push({ ns, res });
            }
            if (global.length === 1) {
                counters.literalsResolved += 1;
                counters.tableLiterals += 1;
                markUsed(global[0].res.leafIds, { file: fileRel, line: lit.line, via: 'table-literal' });
                warn(fileRel, lit.line, 'table-literal', `littéral pointé '${lit.value}' hors position t()/*Key : existe dans '${global[0].ns}' — compté comme usage par prudence (table de correspondance possible).`);
                return;
            }
            if (global.length > 1) {
                counters.literalsAmbiguous += 1;
                for (const { res } of global) markProtected(res.leafIds);
                warn(fileRel, lit.line, 'ambiguous', `littéral pointé '${lit.value}' présent dans ${global.map((g) => g.ns).join(', ')} — protégé partout, aucune conclusion.`);
            }
            // global.length === 0 : simple chaîne pointée sans rapport — silencieux.
        };

        for (const lit of findings.literals) {
            counters.literalsTotal += 1;
            if (lit.kind === 'keyProp') counters.keyPropLiterals += 1;
            if (resolvePrefixed(lit)) continue;
            if (lit.kind === 't' || lit.kind === 'keyProp') resolveUnprefixed(lit);
            else if (lit.kind === 'any') resolveTableLiteral(lit);
        }

        // Templates dynamiques : protection de préfixe + warning
        for (const tpl of findings.templates) {
            counters.dynamicTemplates += 1;
            const suffix = tpl.hasDefaultValue ? ' (avec defaultValue : les clés manquantes affichent le repli, mais les clés existantes sous le préfixe restent protégées)' : '';
            if (tpl.prefix === '') {
                // Clé entièrement dynamique : protection précise impossible.
                // Par prudence, tout le domaine déclaré du fichier est protégé.
                const ids = [];
                for (const ns of union) ids.push(...leavesUnderPrefix(catalog, ns, ''));
                markProtected(ids);
                warn(fileRel, tpl.line, 'dynamic-template', `template dynamique sans préfixe littéral : ${ids.length} clé(s) de l'union du fichier (${[...union].join(', ')}) protégées par prudence${suffix}.`);
                continue;
            }
            const m = tpl.prefix.match(NS_PREFIX);
            if (m && catalog.namespaces.includes(m[1])) {
                const [, ns, rest] = m;
                const ids = leavesUnderPrefix(catalog, ns, rest);
                markProtected(ids);
                protectedPrefixes.push({ ns, prefix: rest, file: fileRel, line: tpl.line, protected: ids.length, reason: 'dynamic-template' });
                warn(fileRel, tpl.line, 'dynamic-template', `template dynamique '${tpl.prefix}…' : ${ids.length} clé(s) sous '${ns}:${rest}' protégées${suffix}.`);
                continue;
            }
            if (m) {
                warn(fileRel, tpl.line, 'dynamic-template', `template dynamique '${tpl.prefix}…' : namespace '${m[1]}' inconnu — rien à protéger${suffix}.`);
                continue;
            }
            const matchNs = (nsSet) => {
                const out = [];
                for (const ns of nsSet) {
                    const ids = leavesUnderPrefix(catalog, ns, tpl.prefix);
                    if (ids.length > 0) out.push({ ns, ids });
                }
                return out;
            };
            let matches = matchNs(union);
            if (matches.length === 0) matches = matchNs(catalog.namespaces);
            if (matches.length === 0) {
                warn(fileRel, tpl.line, 'dynamic-template', `template dynamique '${tpl.prefix}…' : aucun namespace ne contient ce préfixe — aucune clé existante à risque${suffix}.`);
                continue;
            }
            for (const { ns, ids } of matches) {
                markProtected(ids);
                protectedPrefixes.push({ ns, prefix: tpl.prefix, file: fileRel, line: tpl.line, protected: ids.length, reason: 'dynamic-template' });
            }
            const amb = matches.length > 1 ? ` (ambigu : ${matches.map((x) => x.ns).join(', ')})` : '';
            warn(fileRel, tpl.line, 'dynamic-template', `template dynamique '${tpl.prefix}…' : ${matches.reduce((s, x) => s + x.ids.length, 0)} clé(s) protégées dans ${matches.map((x) => x.ns).join(', ')}${amb}${suffix}.`);
        }

        // Appels opaques : warning seulement (les preuves viennent des
        // littéraux de données *Key / tables du même fichier ou des sites
        // d'appel — tous comptés ci-dessus).
        for (const call of findings.opaqueCalls) {
            counters.opaqueCalls += 1;
            warn(fileRel, call.line, 'opaque-call', `appel t() dynamique non résoluble statiquement (forme: ${call.shape}${call.name ? `, '${call.name}'` : ''}) — vérifier manuellement que les clés visées apparaissent en littéraux ailleurs.`);
        }
    }

    // 3e passage : candidats + allowlist
    const allowlist = loadAllowlist(options.allowlist);
    // Une entrée d'allowlist supprime toute la référence qu'elle désigne
    // (feuille, famille de pluriel ou sous-arbre).
    const suppressed = new Set();
    const allowlistResolutions = new Map(); // entry → leafIds[] | null
    for (const entry of allowlist.entries) {
        const sep = entry.indexOf(':');
        const ns = entry.slice(0, sep);
        const keyPath = entry.slice(sep + 1);
        const res = catalog.namespaces.includes(ns) ? resolveReference(catalog, ns, keyPath) : null;
        allowlistResolutions.set(entry, res ? res.leafIds : null);
        if (res) for (const id of res.leafIds) suppressed.add(id);
    }

    const buildCandidate = (leafId, leaf) => {
        const familyId = catalog.leafFamily.get(leafId);
        const family = familyId && familyId !== leafId ? familyId : (catalog.familyMembers.get(leafId)?.size > 1 ? leafId : null);
        return {
            ns: leaf.ns,
            key: leaf.path,
            kind: leaf.kind,
            family,
            nsFiles: [...(nsFiles.get(leaf.ns) ?? [])].sort(),
        };
    };

    // Candidats SANS allowlist : sert à juger si une entrée d'allowlist est
    // encore utile (sinon la détection de péremption serait circulaire).
    const allCandidates = [];
    for (const [leafId, leaf] of catalog.leaves) {
        if (used.has(leafId)) continue;
        if (protectedLeaves.has(leafId)) continue;
        allCandidates.push({ leafId, cand: buildCandidate(leafId, leaf) });
    }
    const allCandidateIds = new Set(allCandidates.map((x) => x.leafId));

    // Allowlist périmée : entrée qui ne masquerait aucun candidat (clé utilisée,
    // protégée ou inexistante) — à retirer du fichier.
    const staleAllowlist = [...allowlist.entries].filter((entry) => {
        const leafIds = allowlistResolutions.get(entry);
        if (!leafIds) return true; // clé inexistante ou ns inconnu
        return !leafIds.some((id) => allCandidateIds.has(id));
    });
    for (const entry of staleAllowlist) {
        warn(null, null, 'stale-allowlist', `entrée d'allowlist périmée '${entry}' : ne correspond à aucun candidat (clé utilisée, protégée ou inexistante) — à retirer.`);
    }

    const candidates = allCandidates
        .filter((x) => !suppressed.has(x.leafId))
        .map((x) => x.cand);
    candidates.sort((a, b) => (a.ns === b.ns ? a.key.localeCompare(b.key) : a.ns.localeCompare(b.ns)));

    const report = {
        tool: { name: 'i18n-usage', version: TOOL_VERSION },
        generatedAt: new Date().toISOString(),
        roots: { srcDir, localesDir, canonicalLanguage: options.canonicalLanguage ?? 'en' },
        counters: {
            ...counters,
            namespaces: catalog.namespaces.length,
            keysTotal: catalog.leaves.size,
            keysUsed: used.size,
            keysProtected: protectedLeaves.size,
            candidates: candidates.length,
            warnings: warnings.length,
        },
        candidates,
        warnings: warnings.sort((a, b) => (a.file ?? '').localeCompare(b.file ?? '') || (a.line ?? 0) - (b.line ?? 0)),
        protectedPrefixes: protectedPrefixes.sort((a, b) => a.ns.localeCompare(b.ns) || a.prefix.localeCompare(b.prefix)),
        allowlist: {
            path: allowlist.path,
            applied: [...allowlist.entries].filter((e) => !staleAllowlist.includes(e)).sort(),
            stale: staleAllowlist.sort(),
        },
        limits: [
            'Report-only : les candidats sont des pistes de revue humaine, pas des preuves de clé morte.',
            'Les tests sont comptés comme preuves d\'usage (une clé utilisée seulement en test n\'est pas candidate).',
            'Les appels t() opaques (variable, membre, conditionnel) ne sont pas résolus : ils produisent des warnings ; une clé référencée uniquement via une chaîne calculée sans aucun littéral trace peut être manquée.',
            'Les templates dynamiques protègent tout leur préfixe (jamais de candidat sous un préfixe dynamique), au prix de faux négatifs assumés.',
            'L\'union des namespaces est calculée par fichier (déclarés + common + cross-refs) : un littéral sans préfixe ambigu n\'est jamais tranché.',
            'Seules les locales canoniques (en) sont analysées ; les autres langues sont supposées alignées (vérifié par check:i18n).',
            'Le scanner est lexical (tokenizer maison) : les cas exotiques (eval, JSX texte contenant « t( », regex mal détectée) peuvent tromper l\'analyse.',
        ],
    };
    return report;
}

// ── Sortie texte ─────────────────────────────────────────────────────────────

export function formatTextReport(report) {
    const lines = [];
    const c = report.counters;
    lines.push(`[i18n-usage] v${report.tool.version} — détecteur conservateur de candidats de clés inutilisées (REPORT-ONLY)`);
    lines.push(`[i18n-usage] sources: ${report.roots.srcDir}`);
    lines.push(`[i18n-usage] locales canoniques: ${report.roots.localesDir} (${report.roots.canonicalLanguage})`);
    lines.push('');
    lines.push('── Compteurs ────────────────────────────────────────────────');
    lines.push(`  fichiers scannés          : ${c.filesScanned} (dont ${c.testFilesScanned} fichiers de test, comptés comme preuves)`);
    lines.push(`  commentaires ignorés      : ${c.commentsSkipped}`);
    lines.push(`  namespaces / feuilles en  : ${c.namespaces} / ${c.keysTotal}`);
    lines.push(`  littéraux extraits        : ${c.literalsTotal} (résolus ${c.literalsResolved}, ambigus ${c.literalsAmbiguous}, non résolus ${c.literalsUnresolved})`);
    lines.push(`    dont littéraux ns:…     : ${c.explicitNsLiterals} (tables de correspondance, fallbackKey, cross-ns)`);
    lines.push(`    dont propriétés *Key    : ${c.keyPropLiterals} (labelKey/descKey/tabLabelKey/…)`);
    lines.push(`    dont littéraux de table : ${c.tableLiterals} (pointés hors t()/*Key, usage prudent)`);
    lines.push(`  templates dynamiques      : ${c.dynamicTemplates} (préfixes protégés)`);
    lines.push(`  appels t() opaques        : ${c.opaqueCalls} (warnings)`);
    lines.push(`  clés utilisées / protégées: ${c.keysUsed} / ${c.keysProtected}`);
    lines.push(`  CANDIDATS à revue humaine : ${c.candidates}`);
    lines.push(`  warnings                  : ${c.warnings}`);
    lines.push('');

    if (report.candidates.length > 0) {
        lines.push('── Candidats (aucune preuve d\'usage trouvée — À VÉRIFIER À LA MAIN) ──');
        for (const cand of report.candidates) {
            const fam = cand.family ? ` (famille ${cand.family})` : '';
            lines.push(`  - ${cand.ns}:${cand.key} [${cand.kind}]${fam}`);
        }
        lines.push('');
    } else {
        lines.push('── Aucun candidat : toutes les feuilles ont une preuve ou une protection. ──');
        lines.push('');
    }

    if (report.protectedPrefixes.length > 0) {
        lines.push('── Préfixes protégés (templates dynamiques) ─────────────────────');
        for (const p of report.protectedPrefixes) {
            lines.push(`  - ${p.ns}:${p.prefix}… → ${p.protected} clé(s) (${p.file}:${p.line})`);
        }
        lines.push('');
    }

    if (report.allowlist.path) {
        lines.push(`── Allowlist (${report.allowlist.path}) ─────────────────────────────`);
        lines.push(`  entrées appliquées : ${report.allowlist.applied.length}`);
        for (const entry of report.allowlist.stale) lines.push(`  PÉRIMÉE : ${entry}`);
        lines.push('');
    }

    if (report.warnings.length > 0) {
        lines.push(`── Warnings (${report.warnings.length}) ──────────────────────────────────────`);
        for (const w of report.warnings) {
            const where = w.file ? `${w.file}${w.line ? `:${w.line}` : ''}` : '(global)';
            lines.push(`  [${w.kind}] ${where} — ${w.message}`);
        }
        lines.push('');
    }

    lines.push('── Limites assumées ────────────────────────────────────────────');
    for (const limit of report.limits) lines.push(`  - ${limit}`);
    lines.push('');
    lines.push('[i18n-usage] REPORT-ONLY : exit 0 même avec des candidats. Rien n\'a été supprimé ni modifié.');
    return lines.join('\n');
}

// ── CLI ──────────────────────────────────────────────────────────────────────

export function parseArgs(argv) {
    const opts = { json: false, out: null, allowlist: null, srcDir: null, localesDir: null, quiet: false, help: false };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        const takeValue = () => {
            i += 1;
            if (i >= argv.length) throw new Error(`flag ${arg} requires a value`);
            return argv[i];
        };
        switch (arg) {
            case '--json': opts.json = true; break;
            case '--out': opts.out = takeValue(); break;
            case '--allowlist': opts.allowlist = takeValue(); break;
            case '--src': opts.srcDir = takeValue(); break;
            case '--locales': opts.localesDir = takeValue(); break;
            case '--quiet': opts.quiet = true; break;
            case '--help': case '-h': opts.help = true; break;
            default:
                throw new Error(`unknown argument: ${arg}`);
        }
    }
    return opts;
}

const USAGE = `Usage: node scripts/i18n-usage.mjs [options]

Détecteur conservateur de CANDIDATS de clés i18n inutilisées (REPORT-ONLY).

Options:
  --json              sortie JSON sur stdout (sinon rapport texte)
  --out <file>        écrit le rapport dans <file> au lieu de stdout
  --allowlist <file>  fichier JSON de clés "ns:key" à exclure des candidats
  --src <dir>         racine des sources (défaut: ../src par rapport au script)
  --locales <dir>     racine des locales (défaut: <src>/i18n/locales)
  --quiet             n'imprime que les erreurs bloquantes
  -h, --help          cette aide

Exit codes: 0 = analyse exécutée (même avec des candidats) ;
            1 = erreur bloquante (locales/src illisibles, JSON invalide) ;
            2 = usage CLI invalide.`;

export function main(argv = process.argv.slice(2)) {
    let opts;
    try {
        opts = parseArgs(argv);
    } catch (error) {
        console.error(`[i18n-usage] ${error instanceof Error ? error.message : String(error)}`);
        console.error(USAGE);
        return 2;
    }
    if (opts.help) {
        console.log(USAGE);
        return 0;
    }

    let report;
    try {
        report = analyzeProject({
            srcDir: opts.srcDir ?? undefined,
            localesDir: opts.localesDir ?? undefined,
            allowlist: opts.allowlist ?? undefined,
        });
    } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        return 1;
    }

    const text = opts.json ? `${JSON.stringify(report, null, 2)}\n` : `${formatTextReport(report)}\n`;
    if (opts.out) {
        fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
        fs.writeFileSync(opts.out, text);
        if (!opts.quiet) console.log(`[i18n-usage] rapport écrit dans ${opts.out}`);
    } else if (!opts.quiet) {
        process.stdout.write(text);
    }
    return 0;
}

// Exécution directe (pas importé comme module)
const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
    process.exitCode = main();
}
