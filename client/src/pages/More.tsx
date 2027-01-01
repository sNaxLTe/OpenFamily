import React from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { LogOut, Moon, Sun, PanelBottom } from 'lucide-react';
import { Button, Card, CardContent } from '../components/ui';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { cn } from '../lib/utils';
import {
    MORE_TAB,
    bottomBarPool,
    loadBottomBarHrefs,
    saveBottomBarHrefs,
    isNarrowScreen,
    BOTTOM_BAR_MIN_SLOTS,
    BOTTOM_BAR_MAX_SLOTS,
    NARROW_SCREEN_MAX_WIDTH,
} from '../components/layout/navigation';

// Each section has a colour of its own, like the apps of a phone's home screen:
// the eye finds "Budget" by its green before it reads the word.
const TINTS: Record<string, string> = {
    '/my-day': 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300',
    '/recurrentes': 'bg-teal-100 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300',
    '/posts': 'bg-sky-100 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300',
    '/rewards': 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300',
    '/planning': 'bg-violet-100 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300',
    '/recipes': 'bg-orange-100 text-orange-700 dark:bg-orange-950/60 dark:text-orange-300',
    '/meal-planning': 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300',
    '/pantry': 'bg-cyan-100 text-cyan-700 dark:bg-cyan-950/60 dark:text-cyan-300',
    '/budget': 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
    '/lists': 'bg-lime-100 text-lime-700 dark:bg-lime-950/60 dark:text-lime-300',
    '/family': 'bg-pink-100 text-pink-700 dark:bg-pink-950/60 dark:text-pink-300',
    '/integrations': 'bg-teal-100 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300',
    '/settings': 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-200',
    '/kiosk': 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300',
};
const DEFAULT_TINT = 'bg-primary-soft text-primary';

// The same switch as the kiosk settings: a pill that slides. The button box
// is a real 44x48 px target (WCAG 2.5.8); the negative margins keep the exact
// row geometry of the old 28 px pill (12 px margin box) and the pill itself is
// drawn by the inner span, so the look does not change.
const Switch: React.FC<{ checked: boolean; onChange?: () => void; label: string; disabled?: boolean; hint?: string }> = ({
    checked, onChange, label, disabled, hint,
}) => (
    <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        title={hint}
        disabled={disabled}
        onClick={onChange}
        className={cn(
            'relative -mx-2 -my-4 flex h-11 w-12 shrink-0 items-center justify-center',
            disabled && 'cursor-not-allowed opacity-50'
        )}
    >
        <span
            aria-hidden="true"
            className={cn(
                'relative block h-7 w-12 rounded-full transition-colors',
                checked ? 'bg-primary-action' : 'border border-border bg-surface-2'
            )}
        >
            <span className={cn(
                'absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all',
                checked ? 'left-6' : 'left-1'
            )} />
        </span>
    </button>
);

/**
 * The "Barre du bas" section (feature 12): which sections sit as tabs at the
 * bottom of this device. Kept in localStorage (openfamily.bottomBar), so the
 * choice is per device; "More" is always the last slot and cannot be removed.
 * On a narrow screen the bar holds 4 to 8 slots, "More" included; on a wide
 * screen there is no maximum.
 */
const BottomBarCard: React.FC = () => {
    const { t } = useTranslation('nav');
    const { isModuleEnabled } = useAuth();
    const pool = bottomBarPool(isModuleEnabled);
    const [hrefs, setHrefs] = React.useState<string[]>(() => loadBottomBarHrefs(pool));
    const [narrow, setNarrow] = React.useState(isNarrowScreen);

    React.useEffect(() => {
        const mq = window.matchMedia(`(max-width: ${NARROW_SCREEN_MAX_WIDTH - 1}px)`);
        const onChange = () => setNarrow(mq.matches);
        onChange();
        mq.addEventListener('change', onChange);
        return () => mq.removeEventListener('change', onChange);
    }, []);

    const selected = new Set(hrefs);
    // Slots = chosen sections + "More".
    const minSelected = BOTTOM_BAR_MIN_SLOTS - 1;
    const maxSelected = BOTTOM_BAR_MAX_SLOTS - 1;
    const canRemove = hrefs.length > minSelected;
    const canAdd = !narrow || hrefs.length < maxSelected;

    const toggle = (href: string) => {
        const next = selected.has(href) ? hrefs.filter((h) => h !== href) : [...hrefs, href];
        if (next.length < minSelected || (narrow && next.length > maxSelected)) return;
        // Keep the pool's order: a section toggled back on lands where it belongs.
        const ordered = pool.filter((item) => next.includes(item.href)).map((item) => item.href);
        saveBottomBarHrefs(ordered);
        setHrefs(ordered);
    };

    return (
        <Card>
            <CardContent className="p-6">
                <div className="flex items-start gap-4">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-card bg-primary-soft text-primary">
                        <PanelBottom className="h-5 w-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                        {/* h2, not h3: the page's only heading below the layout's
                            h1 — a h3 here skipped a level (axe heading-order).
                            Same classes, so no visual change. */}
                        <h2 className="text-caption font-semibold text-foreground">{t('bottomBar.title')}</h2>
                        <p className="mt-1 text-micro text-muted-foreground">{t('bottomBar.subtitle')}</p>

                        <ul className="mt-4 divide-y divide-border">
                            {pool.map((item) => {
                                const Icon = item.icon;
                                const on = selected.has(item.href);
                                const disabled = on ? !canRemove : !canAdd;
                                const hint = on ? (canRemove ? undefined : t('bottomBar.cannotRemove')) : (canAdd ? undefined : t('bottomBar.cannotAdd'));
                                // min-h-11: rows are at least as tall as the 44px switch
                                // target, so adjacent switch hit boxes can no longer
                                // overlap (~3px before).
                                return (
                                    <li key={item.href} className="flex min-h-11 items-center gap-3 py-2.5">
                                        <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                                        <span className="min-w-0 flex-1 truncate text-caption text-foreground">
                                            {t(item.labelKey)}
                                        </span>
                                        <Switch
                                            checked={on}
                                            disabled={disabled}
                                            hint={hint}
                                            label={t(item.labelKey)}
                                            onChange={() => toggle(item.href)}
                                        />
                                    </li>
                                );
                            })}
                            <li className="flex min-h-11 items-center gap-3 py-2.5">
                                <MORE_TAB.icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                                <span className="min-w-0 flex-1 truncate text-caption text-foreground">
                                    {t(MORE_TAB.labelKey)}
                                </span>
                                <span className="text-micro text-muted-foreground">{t('bottomBar.plusAlways')}</span>
                                <Switch checked disabled label={t(MORE_TAB.labelKey)} />
                            </li>
                        </ul>

                        <p className="mt-3 text-micro text-muted-foreground">{t('bottomBar.hint')}</p>
                    </div>
                </div>
            </CardContent>
        </Card>
    );
};

/**
 * "More", the last tab of the bottom bar: every section of the app, as a grid
 * of icons, so nothing is reachable only from the bar — then this device's
 * bottom bar, the account, the theme and the way out.
 */
const More: React.FC = () => {
    const { t } = useTranslation(['nav', 'kiosk']);
    const { user, logout, isModuleEnabled } = useAuth();
    const { setTheme, actualTheme } = useTheme();

    const tiles = bottomBarPool(isModuleEnabled).map((item) => ({
        href: item.href,
        icon: item.icon,
        label: t(item.labelKey),
    }));

    return (
        <div className="mx-auto max-w-3xl space-y-6">
            <div className="flex items-center gap-3 rounded-card border border-border bg-card p-4">
                {user?.avatar_url ? (
                    <img src={user.avatar_url} alt="" className="h-12 w-12 shrink-0 rounded-full object-cover" />
                ) : (
                    <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary-soft text-body font-semibold text-primary-ink">
                        {user?.name?.charAt(0) || 'U'}
                    </div>
                )}
                <div className="min-w-0 flex-1">
                    <p className="truncate text-body font-semibold text-foreground">{user?.name}</p>
                    <p className="truncate text-micro text-muted-foreground">{user?.email}</p>
                </div>
            </div>

            <nav aria-label={t('more.title')}>
                <ul className="grid grid-cols-3 gap-x-2 gap-y-5 sm:grid-cols-4 lg:grid-cols-6">
                    {tiles.map((tile) => {
                        const Icon = tile.icon;
                        return (
                            <li key={tile.href}>
                                <Link
                                    to={tile.href}
                                    className="group flex flex-col items-center gap-2 rounded-card px-1 py-1 text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                    <span
                                        className={`flex h-16 w-16 items-center justify-center rounded-[1.25rem] shadow-surface transition-transform duration-fast ease-soft group-hover:scale-105 group-active:scale-95 ${TINTS[tile.href] ?? DEFAULT_TINT}`}
                                    >
                                        <Icon className="h-7 w-7" />
                                    </span>
                                    <span className="line-clamp-2 text-micro font-medium leading-tight text-foreground">{tile.label}</span>
                                </Link>
                            </li>
                        );
                    })}
                </ul>
            </nav>

            <BottomBarCard />

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Button variant="secondary" onClick={() => setTheme(actualTheme === 'dark' ? 'light' : 'dark')}>
                    {actualTheme === 'dark' ? <Sun className="mr-2 h-4 w-4" /> : <Moon className="mr-2 h-4 w-4" />}
                    {actualTheme === 'dark' ? t('more.lightTheme') : t('more.darkTheme')}
                </Button>
                <Button variant="ghost" onClick={logout} className="text-destructive-ink hover:bg-destructive/10 hover:text-destructive-ink">
                    <LogOut className="mr-2 h-4 w-4" />
                    {t('user.logout')}
                </Button>
            </div>
        </div>
    );
};

export default More;
