import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Bell, BellOff, CheckCheck } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { cn } from '../../lib/utils';
import { useHistoryAwareOverlay } from '../../lib/useHistoryAwareOverlay';
import { useNotifications, AppNotification } from '../../hooks/useNotifications';
import { useWebSocketUpdates } from '../../hooks/useWebSocketUpdates';
import { notificationRoute } from '../../lib/notificationRoute';
import { Button } from './Button';

export const NotificationBell: React.FC = () => {
    const { t } = useTranslation('notifications');
    const {
        unreadCount,
        notifications,
        fetchNotifications,
        fetchUnreadCount,
        markAsRead,
        markAllAsRead,
    } = useNotifications();

    const [open, setOpen] = useState(false);
    const ref = useRef<HTMLDivElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const wasOpen = useRef(false);
    // Set when the panel closes because focus tabbed out of it: the focus
    // then stays where the user's Tab landed instead of returning to the bell.
    const tabbedOut = useRef(false);
    const panelId = React.useId();
    const navigate = useNavigate();
    const [panelPosition, setPanelPosition] = useState({ top: 72, end: 16 });

    // The panel is portaled to body: a fixed element inside the landscape
    // header would otherwise be positioned relative to that header's
    // backdrop-filter, not to the viewport. These coordinates are used only
    // in portrait; the landscape stylesheet assigns the space between rails.
    useLayoutEffect(() => {
        if (!open) return;
        const updatePosition = () => {
            const rect = ref.current?.getBoundingClientRect();
            if (!rect) return;
            setPanelPosition({
                top: Math.round(rect.bottom + 8),
                end: Math.max(8, Math.round(window.innerWidth - rect.right)),
            });
        };
        updatePosition();
        window.addEventListener('resize', updatePosition);
        window.addEventListener('scroll', updatePosition, true);
        return () => {
            window.removeEventListener('resize', updatePosition);
            window.removeEventListener('scroll', updatePosition, true);
        };
    }, [open]);

    useLayoutEffect(() => {
        if (open) {
            wasOpen.current = true;
            panelRef.current?.focus();
            return;
        }
        if (!wasOpen.current) return;
        wasOpen.current = false;
        if (tabbedOut.current) {
            // Close caused by Tab leaving the panel: focus already moved on
            // with the user, don't pull it back to the bell.
            tabbedOut.current = false;
            return;
        }
        ref.current?.querySelector<HTMLButtonElement>('button')?.focus();
    }, [open]);

    // B1: the dropdown is protected — back/swipe-back is consumed silently and
    // an outside tap no longer closes it; the bell button or Escape does.
    useHistoryAwareOverlay(open, () => setOpen(false), { closeOnPop: false });
    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setOpen(false);
                return;
            }
            if (e.key !== 'Tab') return;
            // The panel is non-modal (aria-modal="false"): Tab must be able to
            // leave it — no focus trap. Let the browser move focus naturally,
            // then close the panel once focus has landed outside both the
            // panel and the bell.
            window.setTimeout(() => {
                const panel = panelRef.current;
                if (!panel) return;
                const active = document.activeElement;
                if (!panel.contains(active) && !ref.current?.contains(active)) {
                    tabbedOut.current = true;
                    setOpen(false);
                }
            }, 0);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open]);

    const timeAgo = (dateStr: string): string => {
        const diff = Date.now() - new Date(dateStr).getTime();
        const minutes = Math.floor(diff / 60000);
        if (minutes < 1) return t('timeAgo.justNow');
        if (minutes < 60) return t('timeAgo.minutes', { count: minutes });
        const hours = Math.floor(minutes / 60);
        if (hours < 24) return t('timeAgo.hours', { count: hours });
        return t('timeAgo.days', { count: Math.floor(hours / 24) });
    };

    // Real-time refresh when a new notification is pushed
    useWebSocketUpdates('notifications', () => {
        void fetchUnreadCount();
        if (open) void fetchNotifications();
    });

    const handleOpen = () => {
        setOpen((o) => {
            if (!o) void fetchNotifications();
            return !o;
        });
    };

    const handleMarkAsRead = (n: AppNotification) => {
        if (!n.is_read) void markAsRead(n.id);
        setOpen(false);
        navigate(notificationRoute(n));
    };

    // WCAG 2.5.3: the visible badge text must be part of the accessible name.
    // The screen-reader label therefore announces the same count as the badge.
    const unreadBadge = unreadCount > 99 ? '99+' : String(unreadCount);
    const bellLabel = unreadCount > 0 ? `${t('title')} — ${unreadBadge}` : t('title');

    // The in-app notification list works everywhere; only the push-subscribe UI
    // (in Settings) depends on Push API support — so always render the bell.
    return (
        <div ref={ref} className="app-notifications relative">
            <Button
                variant="secondary"
                size="icon"
                onClick={handleOpen}
                aria-label={bellLabel}
                aria-expanded={open}
                aria-controls={panelId}
                aria-haspopup="dialog"
                className="app-rail-control relative"
            >
                <Bell className="h-4 w-4" />
                {unreadCount > 0 && (
                    <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-destructive-action px-1 text-[10px] font-bold text-destructive-foreground">
                        {unreadBadge}
                    </span>
                )}
            </Button>

            {open && createPortal(
                <div
                    ref={panelRef}
                    id={panelId}
                    role="dialog"
                    aria-modal="false"
                    aria-label={t('title')}
                    tabIndex={-1}
                    className="app-notifications-panel fixed z-50 w-80 rounded-card border border-border bg-card shadow-surface-hover focus:outline-none"
                    style={{
                        '--app-notifications-top': `${panelPosition.top}px`,
                        '--app-notifications-end': `${panelPosition.end}px`,
                    } as React.CSSProperties}
                >
                    {/* Header */}
                    <div className="flex items-center justify-between border-b border-border px-4 py-3">
                        <span className="text-caption font-semibold text-foreground">{t('title')}</span>
                        {unreadCount > 0 && (
                            <button
                                type="button"
                                onClick={() => void markAllAsRead()}
                                className="inline-flex min-h-11 items-center gap-1 text-micro text-primary-ink hover:text-primary-ink/90"
                            >
                                <CheckCheck className="h-3.5 w-3.5" />
                                {t('markAll')}
                            </button>
                        )}
                    </div>

                    {/* Notification list */}
                    <div className="max-h-80 overflow-y-auto">
                        {notifications.length === 0 ? (
                            <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-muted-foreground">
                                <BellOff className="h-8 w-8 opacity-40" />
                                <p className="text-micro">{t('empty')}</p>
                            </div>
                        ) : (
                            notifications.slice(0, 10).map((n) => (
                                <button
                                    key={n.id}
                                    type="button"
                                    onClick={() => handleMarkAsRead(n)}
                                    className={cn(
                                        'flex min-h-11 w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-2',
                                        !n.is_read && 'bg-primary-soft/30'
                                    )}
                                >
                                    {!n.is_read && (
                                        <>
                                            {/* Visual dot is decorative; the sr-only
                                                span carries the unread state so it is
                                                not purely visual (same pattern as the
                                                Dialog/Toast close buttons). */}
                                            <span aria-hidden="true" className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" />
                                            <span className="sr-only">{t('unread')}</span>
                                        </>
                                    )}
                                    <div className={cn('flex-1 min-w-0', n.is_read && 'ml-5')}>
                                        <p className="truncate text-micro font-medium text-foreground">
                                            {n.title}
                                        </p>
                                        <p className="mt-0.5 line-clamp-2 text-micro text-muted-foreground">
                                            {n.message}
                                        </p>
                                        <p className="mt-1 text-micro text-muted-foreground">
                                            {timeAgo(n.created_at)}
                                        </p>
                                    </div>
                                </button>
                            ))
                        )}
                    </div>

                    {/* Footer */}
                    <div className="border-t border-border px-4 py-2">
                        <Link
                            to="/settings"
                            onClick={() => setOpen(false)}
                            className="flex min-h-11 items-center justify-center text-center text-micro text-primary-ink hover:text-primary-ink/90"
                        >
                            {t('manage')}
                        </Link>
                    </div>
                </div>,
                document.body
            )}
        </div>
    );
};
