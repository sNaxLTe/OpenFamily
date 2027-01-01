import React, { useEffect, useRef } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { acquireOverlayPresence } from '../../lib/overlayPresence';
import { useHistoryAwareOverlay } from '../../lib/useHistoryAwareOverlay';

interface SheetProps {
    open: boolean;
    onClose: () => void;
    title: string;
    children: React.ReactNode;
    /**
     * Default true: tap outside the sheet closes it. Set false on EDITING
     * sheets (unsaved input) to ignore outside taps. Back/swipe-back follows
     * `closeOnPop`, which defaults to `dismissible`; Escape stays active.
     */
    dismissible?: boolean;
    /** Optional independent history behaviour; defaults to `dismissible`. */
    closeOnPop?: boolean;
    /** When set, focus lands on this element instead of the title at opening (e.g. the amount field of the quick-entry sheet). */
    focusRef?: React.RefObject<HTMLElement | null>;
}

/**
 * Reliable focus restoration for controlled overlays (open prop, no Radix
 * Trigger). Radix only restores focus to a Dialog Trigger and its internal
 * onCloseAutoFocus preventDefaults FocusScope's own restore — without this
 * helper the focus would be lost to <body> on close. The hook captures what
 * was focused just before opening — in render, BEFORE the commit that mounts
 * the content (an autoFocus input inside would otherwise win the capture) —
 * and hands back `onCloseAutoFocus` to pass to the Radix Content. Nested
 * overlays chain correctly: the inner overlay returns focus into the outer
 * one, then the outer one returns it to its own opener.
 */
export const useOverlayReturnFocus = (open: boolean): {
    onCloseAutoFocus: (event: Event) => void;
} => {
    const returnFocusRef = useRef<HTMLElement | null>(null);
    const wasOpenRef = useRef(false);
    if (open && !wasOpenRef.current && typeof document !== 'undefined') {
        const active = document.activeElement;
        returnFocusRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
    }
    wasOpenRef.current = open;
    const onCloseAutoFocus = (event: Event): void => {
        const el = returnFocusRef.current;
        returnFocusRef.current = null;
        if (el && document.contains(el)) {
            // Skip Radix's trigger restore (there is no trigger).
            event.preventDefault();
            el.focus();
        }
    };
    return { onCloseAutoFocus };
};

/**
 * The common bottom sheet, built on @radix-ui/react-dialog: focus trap, scroll
 * lock, focus restoration to the previously focused element, aria-modal and a
 * labelled title are inherited by every caller, and back/swipe-back is
 * history-aware (standalone PWA). The visuals keep the historical bottom-sheet
 * classes (full-width panel pinned to the bottom, rounded top, dark blurred
 * overlay) so the migrated copies (Budget, Shopping, Lists) render exactly as
 * before — including the `[role="dialog"]` deep links (Tasks/Calendar).
 *
 * Nested sheets are supported: each open sheet holds one overlay-presence
 * count for the Layout shell (FAB / quick-actions) and one history entry, so a
 * back gesture closes only the topmost sheet.
 */
export const Sheet: React.FC<SheetProps> = ({
    open,
    onClose,
    title,
    children,
    dismissible = true,
    closeOnPop,
    focusRef,
}) => {
    const { t } = useTranslation('common');
    const titleRef = useRef<HTMLHeadingElement>(null);
    const { onCloseAutoFocus } = useOverlayReturnFocus(open);

    // History-aware on every Sheet: back/swipe-back closes the sheet instead
    // of leaving the app (standalone PWA). closeOnPop may differ from
    // dismissible when a stacked detail must close before its parent editor.
    useHistoryAwareOverlay(open, onClose, { closeOnPop: closeOnPop ?? dismissible });

    // Overlay presence for the Layout shell (the FAB and quick-actions get out
    // of the way while any overlay is open): acquire on open, release on close
    // or unmount. Nested overlays each hold one count — the shell reacts only
    // when the LAST one closes (see lib/overlayPresence).
    useEffect(() => {
        if (!open) return;
        return acquireOverlayPresence();
    }, [open]);

    return (
        <DialogPrimitive.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
            <DialogPrimitive.Portal>
                <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm" />
                <DialogPrimitive.Content
                    // Radix 1.1 does not set aria-modal itself: the migrated
                    // copies all had aria-modal="true", keep it explicit.
                    aria-modal="true"
                    // This API has no description: silence Radix's dev warning.
                    aria-describedby={undefined}
                    onInteractOutside={dismissible ? undefined : (e) => e.preventDefault()}
                    onPointerDownOutside={dismissible ? undefined : (e) => e.preventDefault()}
                    onFocusOutside={dismissible ? undefined : (e) => e.preventDefault()}
                    // Focus lands on focusRef when the caller provides one
                    // (e.g. the amount field), otherwise on the title so screen
                    // readers announce the sheet — once, at opening only.
                    onOpenAutoFocus={(event) => {
                        const target = focusRef?.current ?? titleRef.current;
                        if (!target) return;
                        event.preventDefault();
                        target.focus();
                    }}
                    onCloseAutoFocus={onCloseAutoFocus}
                    className="fixed inset-x-0 bottom-0 z-50 max-h-[90vh] overflow-y-auto rounded-t-2xl bg-background shadow-2xl"
                >
                    <div className="flex items-center justify-between border-b border-border p-4">
                        <DialogPrimitive.Title
                            ref={titleRef}
                            tabIndex={-1}
                            className="text-lg font-semibold outline-none"
                        >
                            {title}
                        </DialogPrimitive.Title>
                        <DialogPrimitive.Close
                            aria-label={t('common:actions.close')}
                            className="rounded-full p-3 transition-colors hover:bg-surface-2"
                        >
                            <X className="h-5 w-5" />
                        </DialogPrimitive.Close>
                    </div>
                    <div className="p-4">{children}</div>
                </DialogPrimitive.Content>
            </DialogPrimitive.Portal>
        </DialogPrimitive.Root>
    );
};
