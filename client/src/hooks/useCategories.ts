// Family-customizable category lists (issue #68).
//
// The effective lists live on the server (users.custom_categories, family-wide);
// this hook shares one cache across mounted components, so a save from Settings
// instantly updates the pickers in Shopping / Recipes / Budget. Optional Budget
// color overrides share the same cache. The cache is keyed by account/role:
// logging out or switching family never reuses another account's values.
import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useAuth } from '../contexts/AuthContext';
import { categoryCacheKey } from '../lib/categoryCacheKey';

export const CATEGORY_MODULES = ['shopping', 'recipe', 'budget', 'task'] as const;
export type CategoryModule = (typeof CATEGORY_MODULES)[number];
export type FamilyCategories = Record<CategoryModule, string[]>;
export type FamilyCategoryColors = { budget: Record<string, string> };

// Keep in sync with server/src/routes/categories.ts (DEFAULT_CATEGORIES).
export const DEFAULT_CATEGORIES: FamilyCategories = {
    shopping: ['Alimentation', 'Bebe', 'Menage', 'Sante', 'Autre'],
    recipe: ['Entrée', 'Plat', 'Dessert', 'Snack'],
    budget: [
        'Logement', 'Alimentation', 'Transport', 'Santé', 'Loisirs',
        'Abonnements', 'Assurance', 'Enfants', 'Maison', 'Autre',
    ],
    task: ['Cuisine', 'Chambre', 'Salle de bain', 'Salon', 'Extérieur', 'École', 'Administratif', 'Autre'],
};

type CategoriesResponse = {
    success: boolean;
    error?: string;
    data?: { categories: FamilyCategories; colors?: FamilyCategoryColors };
};

type Listener = (
    key: string,
    categories: FamilyCategories,
    colors: FamilyCategoryColors,
    loaded: boolean,
    loadError: boolean,
) => void;

let cacheKey: string | null = null;
let cached: FamilyCategories | null = null;
let cachedColors: FamilyCategoryColors = { budget: {} };
let cachedLoaded = false;
let cachedLoadError = false;
let fetchKey: string | null = null;
let fetchPromise: Promise<void> | null = null;
// Invalidates an initial GET that resolves after a newer save.
let requestEpoch = 0;
const listeners = new Set<Listener>();

const readCache = (key: string | null) => {
    const matches = key !== null && cacheKey === key;
    return {
        key,
        categories: matches && cached ? cached : DEFAULT_CATEGORIES,
        categoryColors: matches ? cachedColors : { budget: {} },
        loaded: matches && cachedLoaded,
        loadError: matches && cachedLoadError,
    };
};

const notify = (key: string) => {
    listeners.forEach((listener) => {
        listener(key, cached ?? DEFAULT_CATEGORIES, cachedColors, cachedLoaded, cachedLoadError);
    });
};

const fetchCategories = (key: string): Promise<void> => {
    if (fetchPromise && fetchKey === key) return fetchPromise;
    const startedEpoch = requestEpoch;
    const promise = (async () => {
        try {
            const res = await api.get<CategoriesResponse>('/api/categories');
            if (cacheKey !== key || startedEpoch !== requestEpoch) return;
            if (!res.success || !res.data?.categories) throw new Error('Categories unavailable');
            cached = res.data.categories;
            // Trust only the server's sanitized map. In particular, never cache
            // a requested color map that an older server did not persist.
            cachedColors = res.data.colors ?? { budget: {} };
            cachedLoaded = true;
            cachedLoadError = false;
            notify(key);
        } catch {
            if (cacheKey !== key || startedEpoch !== requestEpoch) return;
            cachedLoaded = false;
            cachedLoadError = true;
            notify(key);
        } finally {
            if (fetchKey === key) {
                fetchPromise = null;
                fetchKey = null;
            }
        }
    })();
    fetchKey = key;
    fetchPromise = promise;
    return promise;
};

export function useCategories() {
    const { user } = useAuth();
    // Family identity is part of the key: the same account can join/leave a
    // family without changing id. Owner/role changes also force a refetch.
    const key = user ? categoryCacheKey(user) : null;
    const [state, setState] = useState(() => readCache(key));
    // During the render that follows an account switch, do not expose even one
    // frame of the previous account's cached values before the effect runs.
    const current = state.key === key ? state : readCache(key);

    useEffect(() => {
        const listener: Listener = (nextKey, categories, categoryColors, loaded, loadError) => {
            if (nextKey === key) setState({ key, categories, categoryColors, loaded, loadError });
        };
        listeners.add(listener);

        if (key === null) {
            if (cacheKey !== null) {
                cacheKey = null;
                cached = null;
                cachedColors = { budget: {} };
                cachedLoaded = false;
                cachedLoadError = false;
                requestEpoch += 1;
            }
            setState(readCache(null));
            return () => { listeners.delete(listener); };
        }

        if (cacheKey !== key) {
            cacheKey = key;
            cached = null;
            cachedColors = { budget: {} };
            cachedLoaded = false;
            cachedLoadError = false;
            requestEpoch += 1;
        }
        setState(readCache(key));
        if (!cachedLoaded) void fetchCategories(key);
        return () => { listeners.delete(listener); };
    }, [key]);

    const retryCategories = useCallback(() => {
        if (key === null) return Promise.resolve();
        if (cacheKey === key) {
            cachedLoadError = false;
            notify(key);
        }
        return fetchCategories(key);
    }, [key]);

    /**
     * Replace one module's list (parents only, enforced server-side).
     * `renames` maps old name → new name so existing data rows follow the rename;
     * categories removed without a rename are reassigned to "Autre" (or the first
     * category) by the server. `colors` is the complete desired Budget override
     * map; older callers omit it and the server preserves existing overrides.
     */
    const saveCategories = useCallback(
        async (
            module: CategoryModule,
            list: string[],
            renames?: Record<string, string>,
            colors?: Record<string, string>,
        ) => {
            if (key === null) throw new Error('Not authenticated');
            if (cacheKey === key) requestEpoch += 1;
            const res = await api.put<CategoriesResponse>('/api/categories', {
                module,
                categories: list,
                renames,
                ...(colors !== undefined ? { colors } : {}),
            });
            if (res.success && res.data?.categories && cacheKey === key) {
                // A GET that started before or during this save must not overwrite
                // the newer result when it resolves late.
                requestEpoch += 1;
                cached = res.data.categories;
                cachedColors = res.data.colors ?? { budget: {} };
                cachedLoaded = true;
                cachedLoadError = false;
                notify(key);
            }
            return res;
        },
        [key]
    );

    return {
        categories: current.categories,
        categoryColors: current.categoryColors,
        loaded: current.loaded,
        loadError: current.loadError,
        retryCategories,
        saveCategories,
    };
}
