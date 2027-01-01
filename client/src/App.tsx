import type { ReactElement, ReactNode } from 'react';
import { lazy, Suspense, useMemo, useState } from 'react';
import { Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from './contexts/AuthContext';
import { isNative, isServerConfigured } from './lib/serverConfig';
import Layout from './components/layout/Layout';
import {
    KIOSK_NAMESPACES,
    LAYOUT_NAMESPACES,
    LOGIN_NAMESPACES,
    RESET_PASSWORD_NAMESPACES,
    SERVER_SETUP_NAMESPACES,
    SSO_CALLBACK_NAMESPACES,
    currentPathname,
    initialRegionKey,
    namespacesForPath,
} from './i18n/routeNamespaces';

// One page-chunk loader per region key. React.lazy uses them to render;
// preloadPageChunk uses the same map to download a page's JS before its route
// renders, so the chunk downloads in parallel with the namespaces instead of
// after them. Keep this map and the <Routes> table below in sync.
const PAGE_LOADERS = {
    '/': () => import('./pages/Dashboard'),
    '/my-day': () => import('./pages/MyDay'),
    '/shopping': () => import('./pages/ShoppingList'),
    '/tasks': () => import('./pages/Tasks'),
    '/recurrentes': () => import('./pages/Recurrences'),
    '/lists': () => import('./pages/Lists'),
    '/posts': () => import('./pages/Posts'),
    '/rewards': () => import('./pages/Rewards'),
    '/calendar': () => import('./pages/Calendar'),
    '/planning': () => import('./pages/Planning'),
    '/recipes': () => import('./pages/Recipes'),
    '/meal-planning': () => import('./pages/MealPlanning'),
    '/pantry': () => import('./pages/Pantry'),
    '/budget': () => import('./pages/Budget'),
    '/family': () => import('./pages/Family'),
    '/settings': () => import('./pages/Settings'),
    '/more': () => import('./pages/More'),
    '/integrations': () => import('./pages/Integrations'),
    '/join': () => import('./pages/Join'),
    '/login': () => import('./pages/Login'),
    '/reset-password': () => import('./pages/ResetPassword'),
    '/auth/callback': () => import('./pages/SsoCallback'),
    '/kiosk': () => import('./pages/Kiosk'),
    '/setup': () => import('./pages/ServerSetup'),
} as const;

const Dashboard = lazy(PAGE_LOADERS['/']);
const MyDay = lazy(PAGE_LOADERS['/my-day']);
const ShoppingList = lazy(PAGE_LOADERS['/shopping']);
const Tasks = lazy(PAGE_LOADERS['/tasks']);
const Recurrences = lazy(PAGE_LOADERS['/recurrentes']);
const Lists = lazy(PAGE_LOADERS['/lists']);
const Posts = lazy(PAGE_LOADERS['/posts']);
const Rewards = lazy(PAGE_LOADERS['/rewards']);
const Calendar = lazy(PAGE_LOADERS['/calendar']);
const Planning = lazy(PAGE_LOADERS['/planning']);
const Recipes = lazy(PAGE_LOADERS['/recipes']);
const MealPlanning = lazy(PAGE_LOADERS['/meal-planning']);
const Pantry = lazy(PAGE_LOADERS['/pantry']);
const Budget = lazy(PAGE_LOADERS['/budget']);
const Family = lazy(PAGE_LOADERS['/family']);
const Settings = lazy(PAGE_LOADERS['/settings']);
const More = lazy(PAGE_LOADERS['/more']);
const Integrations = lazy(PAGE_LOADERS['/integrations']);
const Join = lazy(PAGE_LOADERS['/join']);
const Login = lazy(PAGE_LOADERS['/login']);
const ResetPassword = lazy(PAGE_LOADERS['/reset-password']);
const SsoCallback = lazy(PAGE_LOADERS['/auth/callback']);
const Kiosk = lazy(PAGE_LOADERS['/kiosk']);
const ServerSetup = lazy(PAGE_LOADERS['/setup']);

const preloadedPageChunks = new Set<string>();

/**
 * Start downloading a region's page chunk immediately (idempotent). Called from
 * main.tsx for the initial region and during App renders so a navigation starts
 * its chunk download before the namespace boundary suspends on the new set.
 * A wrong region guess only costs one extra download — rendering stays correct.
 */
export function preloadPageChunk(pathname: string = currentPathname()): void {
    const key = initialRegionKey(pathname);
    if (preloadedPageChunks.has(key)) return;
    preloadedPageChunks.add(key);
    const loader = (PAGE_LOADERS as Record<string, (() => Promise<unknown>) | undefined>)[key];
    if (loader) void loader();
}

// Shown while a lazy page chunk or a region's namespaces are in flight. Text
// only — no spinner, no new animation — and always announced (role="status")
// so a transition is never a silent blank screen. `fullScreen` suits the
// chrome-less pages (login, kiosk…); inside the Layout the navigation stays
// mounted around it. Reads only the `common` namespace, which is always part
// of the boot set, so the fallback itself never suspends.
function PageLoadingFallback({ fullScreen = false }: { fullScreen?: boolean }) {
    const { t } = useTranslation('common');
    return (
        <div
            className={
                fullScreen
                    ? 'flex min-h-screen items-center justify-center bg-background'
                    : 'flex min-h-[40vh] items-center justify-center'
            }
            role="status"
            aria-live="polite"
            aria-busy="true"
        >
            <p className="text-caption text-muted-foreground">{t('states.loading')}</p>
        </div>
    );
}

/**
 * Declares every namespace a region can reference — including cross-namespace
 * t('ns:…') calls that declare nothing themselves — so react-i18next suspends
 * here until they are all loaded. No descendant can then render a raw key or
 * an unintended English fallback. The sets come from i18n/routeNamespaces.ts
 * (guarded by routeNamespaces.test.ts).
 */
function NamespaceBoundary({ namespaces, children }: { namespaces: readonly string[]; children: ReactNode }) {
    const stable = useMemo(() => [...namespaces], [namespaces]);
    useTranslation(stable);
    return <>{children}</>;
}

function App() {
    const { isAuthenticated, loading, isModuleEnabled } = useAuth();
    const { t } = useTranslation('common');
    const location = useLocation();
    const navigate = useNavigate();

    // Render-phase preload (idempotent): a navigation starts downloading its
    // page chunk before the namespace boundary below suspends on the new set.
    preloadPageChunk(location.pathname);

    // For an optional module: render its element only when enabled, otherwise
    // redirect to the dashboard so a bookmarked/typed URL never shows a hidden page.
    const moduleRoute = (key: string, element: ReactElement) =>
        isModuleEnabled(key) ? element : <Navigate to="/" replace />;

    const [serverReady, setServerReady] = useState(isServerConfigured());

    // Native app, first launch: ask which self-hosted server to connect to.
    if (isNative() && !serverReady) {
        return (
            <Suspense fallback={<PageLoadingFallback fullScreen />}>
                <NamespaceBoundary namespaces={SERVER_SETUP_NAMESPACES}>
                    <ServerSetup onConfigured={() => setServerReady(true)} />
                </NamespaceBoundary>
            </Suspense>
        );
    }

    if (loading) {
        return (
            <div className="flex min-h-screen items-center justify-center bg-background" role="status" aria-live="polite" aria-busy="true">
                <div className="flex flex-col items-center gap-3">
                    <div className="spinner-brand" />
                    <p className="text-caption text-muted-foreground">{t('states.loading')}</p>
                </div>
            </div>
        );
    }

    // Password reset arrives by email link, so it must work while logged out.
    if (location.pathname === '/reset-password') {
        return (
            <Suspense fallback={<PageLoadingFallback fullScreen />}>
                <NamespaceBoundary namespaces={RESET_PASSWORD_NAMESPACES}>
                    <ResetPassword onDone={() => navigate('/', { replace: true })} />
                </NamespaceBoundary>
            </Suspense>
        );
    }

    // The identity provider sends the browser back here, signed in or not.
    if (location.pathname === '/auth/callback') {
        return (
            <Suspense fallback={<PageLoadingFallback fullScreen />}>
                <NamespaceBoundary namespaces={SSO_CALLBACK_NAMESPACES}>
                    <SsoCallback onDone={(path) => navigate(path, { replace: true })} />
                </NamespaceBoundary>
            </Suspense>
        );
    }

    if (!isAuthenticated) {
        return (
            <Suspense fallback={<PageLoadingFallback fullScreen />}>
                <NamespaceBoundary namespaces={LOGIN_NAMESPACES}>
                    <Login />
                </NamespaceBoundary>
            </Suspense>
        );
    }

    // Kiosk is a full-screen, chrome-less display — render it outside the Layout.
    if (location.pathname === '/kiosk') {
        return isModuleEnabled('kiosk') ? (
            <Suspense fallback={<PageLoadingFallback fullScreen />}>
                <NamespaceBoundary namespaces={KIOSK_NAMESPACES}>
                    <Kiosk />
                </NamespaceBoundary>
            </Suspense>
        ) : (
            <Navigate to="/" replace />
        );
    }

    // Two nested boundaries: the outer one holds the Layout's namespaces so the
    // navigation chrome never suspends mid-transition; the inner one holds the
    // current route's namespaces, so only the page area shows the fallback
    // while a newly visited route's namespaces load.
    return (
        <Suspense fallback={<PageLoadingFallback fullScreen />}>
            <NamespaceBoundary namespaces={LAYOUT_NAMESPACES}>
                <Layout>
                    <Suspense fallback={<PageLoadingFallback />}>
                        <NamespaceBoundary namespaces={namespacesForPath(location.pathname)}>
                            <Routes>
                                <Route path="/" element={<Dashboard />} />
                                <Route path="/my-day" element={<MyDay />} />
                                <Route path="/shopping" element={<ShoppingList />} />
                                <Route path="/tasks" element={<Tasks />} />
                                <Route path="/recurrentes" element={<Recurrences />} />
                                <Route path="/lists" element={moduleRoute('lists', <Lists />)} />
                                <Route path="/lists/:listId" element={moduleRoute('lists', <Lists />)} />
                                <Route path="/posts" element={<Posts />} />
                                <Route path="/rewards" element={moduleRoute('rewards', <Rewards />)} />
                                <Route path="/calendar" element={<Calendar />} />
                                <Route path="/planning" element={moduleRoute('planning', <Planning />)} />
                                <Route path="/recipes" element={moduleRoute('recipes', <Recipes />)} />
                                <Route path="/meal-planning" element={moduleRoute('meals', <MealPlanning />)} />
                                <Route path="/pantry" element={moduleRoute('pantry', <Pantry />)} />
                                <Route path="/budget" element={moduleRoute('budget', <Budget />)} />
                                <Route path="/family" element={<Family />} />
                                <Route path="/settings" element={<Settings />} />
                                <Route path="/more" element={<More />} />
                                <Route path="/integrations" element={moduleRoute('integrations', <Integrations />)} />
                                <Route path="/join" element={<Join />} />
                                <Route path="*" element={<Navigate to="/" replace />} />
                            </Routes>
                        </NamespaceBoundary>
                    </Suspense>
                </Layout>
            </NamespaceBoundary>
        </Suspense>
    );
}

export default App;
