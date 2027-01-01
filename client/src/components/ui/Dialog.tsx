import React, { useEffect } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/utils';
import { acquireOverlayPresence } from '../../lib/overlayPresence';
import { useHistoryAwareOverlay } from '../../lib/useHistoryAwareOverlay';
import { useOverlayReturnFocus } from './Sheet';

interface DialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    title: string;
    description?: string;
    children: React.ReactNode;
    className?: string;
    /**
     * Default true: tap outside the dialog closes it. Set false on EDITING
     * dialogs (unsaved input) to ignore outside taps. Back/swipe-back follows
     * `closeOnPop`, which defaults to `dismissible`; Escape stays active.
     */
    dismissible?: boolean;
    /** Optional independent history behaviour; defaults to `dismissible`. */
    closeOnPop?: boolean;
}

export const Dialog: React.FC<DialogProps> = ({
    open,
    onOpenChange,
    title,
    description,
    children,
    className,
    dismissible = true,
    closeOnPop,
}) => {
    const { t } = useTranslation('common');
    const { onCloseAutoFocus } = useOverlayReturnFocus(open);
    // History-aware on every Dialog: back/swipe-back closes the dialog instead
    // of leaving the app (standalone PWA). closeOnPop may differ from
    // dismissible when a stacked detail must close before its parent editor.
    useHistoryAwareOverlay(open, () => onOpenChange(false), { closeOnPop: closeOnPop ?? dismissible });

    // Overlay presence for the Layout shell (the FAB and quick-actions get out
    // of the way while any overlay is open): acquire on open, release on close
    // or unmount. Nested overlays each hold one count — the shell reacts only
    // when the LAST one closes (see lib/overlayPresence).
    useEffect(() => {
        if (!open) return;
        return acquireOverlayPresence();
    }, [open]);

    return (
        <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
            <DialogPrimitive.Portal>
                <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/35 backdrop-blur-sm animate-fade-in" />
                <DialogPrimitive.Content
                    // Radix 1.1 does not set aria-modal itself; these dialogs
                    // are modal (focus trap + scroll lock), so declare it.
                    aria-modal="true"
                    // Controlled API (open prop): no Radix Trigger exists, so
                    // restore focus to the opener ourselves (shared helper).
                    onCloseAutoFocus={onCloseAutoFocus}
                    onInteractOutside={dismissible ? undefined : (e) => e.preventDefault()}
                    onPointerDownOutside={dismissible ? undefined : (e) => e.preventDefault()}
                    onFocusOutside={dismissible ? undefined : (e) => e.preventDefault()}
                    className={cn(
                        'fixed inset-x-0 bottom-0 z-50 w-full border border-border bg-card shadow-surface-hover animate-slide-up',
                        'max-h-[90vh] overflow-y-auto rounded-t-[20px] p-0',
                        'sm:left-1/2 sm:top-1/2 sm:bottom-auto sm:max-w-xl sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-card',
                        className
                    )}
                >
                    <div className="flex items-start justify-between border-b border-border px-5 py-4 md:px-6">
                        <div className="pr-4">
                            <DialogPrimitive.Title className="text-h2 font-semibold">
                                {title}
                            </DialogPrimitive.Title>
                            {description && (
                                <DialogPrimitive.Description className="mt-1 text-caption text-muted-foreground">
                                    {description}
                                </DialogPrimitive.Description>
                            )}
                        </div>
                        <DialogPrimitive.Close
                            aria-label={t('common:actions.close')}
                            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-input text-muted-foreground transition-colors hover:bg-surface-2 hover:text-foreground"
                        >
                            <X className="h-5 w-5" />
                            <span className="sr-only">{t('common:actions.close')}</span>
                        </DialogPrimitive.Close>
                    </div>
                    <div className="px-5 py-4 md:px-6 md:py-5">{children}</div>
                </DialogPrimitive.Content>
            </DialogPrimitive.Portal>
        </DialogPrimitive.Root>
    );
};
