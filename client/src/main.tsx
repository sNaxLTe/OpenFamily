import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, HashRouter } from 'react-router-dom';
import { AuthProvider } from './contexts/AuthContext';
import { ThemeProvider } from './contexts/ThemeContext';
import { WebSocketProvider } from './contexts/WebSocketContext';
import { AppToastProvider } from './components/ui';
import App, { preloadPageChunk } from './App';
import { isNative, initServerConfig } from './lib/serverConfig';
import { initDeepLinks } from './lib/deepLinks';
import { ensureNamespaces, i18nReady } from './i18n';
import { currentPathname, regionNamespaces } from './i18n/routeNamespaces';
import './index.css';

// Demo (sub-path Pages) and the native app (no server-side routing) both use
// HashRouter; the real web app keeps clean BrowserRouter URLs.
const Router = import.meta.env.VITE_DEMO || isNative() ? HashRouter : BrowserRouter;

// Load the saved server URL (native only) before first render, then mount.
// Deep links are wired up in parallel: they only ever navigate, so they do not
// need to be ready before the first paint.
void initDeepLinks();

// Start downloading the initial region's page chunk right now — in parallel
// with the boot namespaces — instead of when the route first renders.
preloadPageChunk(currentPathname());

const root = ReactDOM.createRoot(document.getElementById('root')!);

// Structural first-paint placeholder. Locales load asynchronously, so no
// translated text exists yet: show a busy, background-colored region instead
// of a blank page — no words, no animation.
root.render(<div className="min-h-screen bg-background" aria-busy="true" />);

// The first real render waits for BOTH the server config and the boot
// namespaces (core + initial region) so the shell never reads translations
// before they are ready. A server-config failure still renders the app,
// exactly like the previous .finally() did.
void Promise.all([initServerConfig().catch(() => {}), i18nReady]).finally(() => {
    // Re-evaluate the initial region with fresh state (the server config or
    // the session may have arrived since module evaluation) and top up anything
    // the boot set missed. Fire-and-forget: the Suspense boundaries in App.tsx
    // request anything still in flight when a region renders.
    ensureNamespaces(regionNamespaces());
    root.render(
        <React.StrictMode>
            <Router>
                <ThemeProvider>
                    <AppToastProvider>
                        <AuthProvider>
                            <WebSocketProvider>
                                <App />
                            </WebSocketProvider>
                        </AuthProvider>
                    </AppToastProvider>
                </ThemeProvider>
            </Router>
        </React.StrictMode>
    );
});
