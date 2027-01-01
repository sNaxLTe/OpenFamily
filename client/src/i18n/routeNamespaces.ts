// Namespace manifest per render region, and the boot-set computation.
//
// Locales load lazily (see index.ts), so a region must not render before every
// namespace its subtree can reference is loaded — otherwise cross-namespace
// t('ns:…') calls would render raw keys or unintended English. The sets below
// are verified against the source by routeNamespaces.test.ts: each set must
// cover every namespace declared via useTranslation(…) or referenced
// cross-namespace via t('ns:…') anywhere in the region's transitive import
// closure. Over-inclusion is safe (one extra small JSON fetch); under-inclusion
// is a visible bug, so the test fails on any miss. When a page starts
// referencing a new namespace, add it to the region's set here.

import { isNative, isServerConfigured } from '../lib/serverConfig';

// ── Region sets ──────────────────────────────────────────────────────────────

/** Renders before any Suspense boundary exists: App, the providers, the auth-loading screen. */
export const CORE_NAMESPACES: readonly string[] = ['common'];

/** Layout and everything it renders (header, notification bell, magic input, welcome setup…). */
export const LAYOUT_NAMESPACES: readonly string[] = [
    'ai',
    'common',
    'family',
    'kiosk',
    'nav',
    'notifications',
    'settings',
    'setup',
    'shopping',
];

/** Chrome-less early-return regions (rendered outside the Layout). */
export const LOGIN_NAMESPACES: readonly string[] = ['auth', 'common', 'nav'];
export const RESET_PASSWORD_NAMESPACES: readonly string[] = ['auth', 'common'];
export const SSO_CALLBACK_NAMESPACES: readonly string[] = ['auth', 'common'];
export const KIOSK_NAMESPACES: readonly string[] = ['calendar', 'common', 'holidays', 'kiosk', 'meals', 'notes'];
export const SERVER_SETUP_NAMESPACES: readonly string[] = ['common', 'server'];

/** Namespaces per route path — the path values of the <Route> elements in App.tsx. */
export const ROUTE_NAMESPACES: Record<string, readonly string[]> = {
    '/': ['calendar', 'common', 'dashboard', 'kiosk', 'meals', 'notes', 'pantry', 'tasks'],
    '/my-day': ['calendar', 'common', 'holidays', 'kiosk', 'myDay', 'tasks'],
    '/shopping': ['common', 'shopping'],
    '/tasks': ['common', 'tasks'],
    '/recurrentes': ['common', 'nav', 'recurrences'],
    '/lists': ['common', 'lists'],
    '/posts': ['nav'],
    '/rewards': ['common', 'rewards'],
    '/calendar': ['budget', 'calendar', 'common', 'holidays'],
    '/planning': ['common', 'holidays', 'planning'],
    '/recipes': ['common', 'recipes'],
    '/meal-planning': ['ai', 'common', 'meals', 'recipes', 'shopping'],
    '/pantry': ['common', 'pantry'],
    '/budget': ['budget', 'common', 'kakeibo'],
    '/family': ['common', 'family'],
    '/settings': [
        'ai',
        'budget',
        'categories',
        'common',
        'kiosk',
        'nav',
        'notes',
        'notifications',
        'recipes',
        'server',
        'settings',
        'shopping',
        'tasks',
    ],
    '/more': ['common', 'kiosk', 'nav'],
    '/integrations': ['common', 'integrations'],
    '/join': ['auth', 'common'],
};

// ── Initial-region resolution ────────────────────────────────────────────────

/**
 * localStorage key holding the session token — mirrors lib/api.ts (the guard
 * test asserts both stay in sync). Read directly instead of importing the api
 * client so this module stays free of import cycles.
 */
export const AUTH_TOKEN_KEY = 'token';

/**
 * Best-effort guess of whether the first screens will be the authenticated
 * shell or the logged-out pages. A wrong guess only costs a few extra fetches:
 * the Suspense boundaries in App.tsx always keep rendering correct.
 */
export function likelyAuthenticated(): boolean {
    if (import.meta.env.VITE_DEMO) return true;
    try {
        return typeof localStorage !== 'undefined' && localStorage.getItem(AUTH_TOKEN_KEY) !== null;
    } catch {
        return false;
    }
}

/** The path the router matches first, for both BrowserRouter and HashRouter URLs. */
export function currentPathname(): string {
    try {
        if (typeof window === 'undefined') return '/';
        const hash = window.location.hash;
        if (hash.startsWith('#/')) return hash.slice(1).split('?')[0] || '/';
        return window.location.pathname || '/';
    } catch {
        return '/';
    }
}

/** Route key for a path inside the Layout; unknown paths redirect to '/'. */
export function routeKeyForPath(pathname: string): string {
    if (ROUTE_NAMESPACES[pathname]) return pathname;
    if (pathname.startsWith('/lists/')) return '/lists';
    return '/';
}

/** Namespaces for a route rendered inside the Layout. */
export function namespacesForPath(pathname: string): readonly string[] {
    return ROUTE_NAMESPACES[routeKeyForPath(pathname)];
}

/**
 * The region key of the FIRST screens, mirroring App.tsx's early-return order:
 * native setup → reset password → SSO callback → login → kiosk → Layout+route.
 * State arguments are read live so callers can re-evaluate once the server
 * config or the session becomes known.
 */
export function initialRegionKey(
    pathname: string = currentPathname(),
    authenticated: boolean = likelyAuthenticated(),
    nativeFirstLaunch: boolean = isNative() && !isServerConfigured()
): string {
    if (nativeFirstLaunch) return '/setup';
    if (pathname === '/reset-password') return '/reset-password';
    if (pathname === '/auth/callback') return '/auth/callback';
    if (!authenticated) return '/login';
    if (pathname === '/kiosk') return '/kiosk';
    return routeKeyForPath(pathname);
}

const EARLY_REGION_NAMESPACES: Record<string, readonly string[]> = {
    '/setup': SERVER_SETUP_NAMESPACES,
    '/reset-password': RESET_PASSWORD_NAMESPACES,
    '/auth/callback': SSO_CALLBACK_NAMESPACES,
    '/login': LOGIN_NAMESPACES,
    '/kiosk': KIOSK_NAMESPACES,
};

/** The namespaces the first screens need for a region (Layout regions include the shell). */
export function regionNamespaces(
    pathname: string = currentPathname(),
    authenticated: boolean = likelyAuthenticated(),
    nativeFirstLaunch: boolean = isNative() && !isServerConfigured()
): string[] {
    const key = initialRegionKey(pathname, authenticated, nativeFirstLaunch);
    const early = EARLY_REGION_NAMESPACES[key];
    if (early) return [...early];
    return [...new Set([...LAYOUT_NAMESPACES, ...namespacesForPath(pathname)])];
}

/**
 * The namespaces loaded before the first render (the i18n init `ns`): the core
 * set plus the initial region's. Every other namespace loads on demand behind
 * the Suspense boundaries in App.tsx.
 */
export const BOOT_NAMESPACES: readonly string[] = [...new Set([...CORE_NAMESPACES, ...regionNamespaces()])];
