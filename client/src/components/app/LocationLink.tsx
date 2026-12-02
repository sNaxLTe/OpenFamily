import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { MapPin, Copy, Check, Navigation } from 'lucide-react';
import { cn } from '../../lib/utils';
import { buildMapLinks } from '../../lib/mapLinks';
import { useToast } from '../ui';

/**
 * H3 — lieu d'un rendez-vous : l'adresse est cliquable et ouvre un petit menu
 * maison FIXE (une PWA ne peut pas lister les apps installées) avec des liens
 * universels — l'app native s'ouvre si elle est installée, sinon le repli web
 * du service — plus « Copier l'adresse ». Un bouton copier séparé (icône)
 * reste à côté de l'adresse. Cibles ≥ 44 px, menu en portail fixe (jamais
 * absolute dans un conteneur scrollable), fermeture au clic extérieur/Escape.
 */
const LocationLink: React.FC<{ address: string; className?: string }> = ({ address, className }) => {
    const { t } = useTranslation(['calendar', 'common']);
    const { showToast } = useToast();
    const [menuOpen, setMenuOpen] = useState(false);
    const [copied, setCopied] = useState(false);
    const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
    const btnRef = useRef<HTMLButtonElement>(null);
    const popRef = useRef<HTMLDivElement>(null);

    const copy = async () => {
        try {
            await navigator.clipboard.writeText(address);
        } catch {
            // Fallback presse-papier pour les contextes non sécurisés.
            const ta = document.createElement('textarea');
            ta.value = address;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
        }
        setCopied(true);
        showToast({ title: t('calendar:location.copied') });
        window.setTimeout(() => setCopied(false), 2000);
    };

    const openMenu = () => {
        const rect = btnRef.current?.getBoundingClientRect();
        if (rect) {
            // Coordonnées relues à l'ouverture, position fixe : le menu reste
            // ancré même si la page scrolle (leçon 4cac196).
            const menuWidth = 240;
            setPos({
                top: rect.bottom + 4,
                left: Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - menuWidth - 8)),
            });
        }
        setMenuOpen(true);
    };

    useEffect(() => {
        if (!menuOpen) return;
        const onDoc = (e: MouseEvent | TouchEvent) => {
            const target = e.target as Node;
            if (btnRef.current?.contains(target) || popRef.current?.contains(target)) return;
            setMenuOpen(false);
        };
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false); };
        document.addEventListener('mousedown', onDoc);
        document.addEventListener('touchstart', onDoc);
        window.addEventListener('keydown', onKey);
        // The menu is position:fixed (coords read at open time), so a page
        // scroll does NOT detach it — no scroll-close needed (a scroll-into-view
        // right after the tap must not close it instantly).
        window.addEventListener('resize', () => setMenuOpen(false));
        return () => {
            document.removeEventListener('mousedown', onDoc);
            document.removeEventListener('touchstart', onDoc);
            window.removeEventListener('keydown', onKey);
            window.removeEventListener('resize', () => setMenuOpen(false));
        };
    }, [menuOpen]);

    const links = buildMapLinks(address);
    const entries = [
        { key: 'googleMaps', label: t('calendar:location.apps.googleMaps'), href: links.googleMaps },
        { key: 'applePlans', label: t('calendar:location.apps.applePlans'), href: links.applePlans },
        { key: 'waze', label: t('calendar:location.apps.waze'), href: links.waze },
    ];

    return (
        <span className={cn('inline-flex items-center gap-1', className)}>
            <button
                ref={btnRef}
                type="button"
                onClick={(e) => { e.stopPropagation(); menuOpen ? setMenuOpen(false) : openMenu(); }}
                aria-expanded={menuOpen}
                aria-label={t('calendar:location.openWith', { address })}
                title={t('calendar:location.openWith', { address })}
                className="-m-1.5 flex min-h-11 items-center gap-1 rounded-input px-1.5 text-left text-body-sm text-foreground underline-offset-4 hover:bg-surface-2 hover:underline"
            >
                <MapPin className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span className="break-words">{address}</span>
            </button>
            <button
                type="button"
                onClick={(e) => { e.stopPropagation(); void copy(); }}
                aria-label={t('calendar:location.copy')}
                title={t('calendar:location.copy')}
                className="-m-1.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-surface-2"
            >
                {copied ? <Check className="h-4 w-4 text-success" /> : <Copy className="h-4 w-4 text-muted-foreground" />}
            </button>
            {menuOpen && pos && createPortal(
                <div
                    ref={popRef}
                    role="menu"
                    aria-label={t('calendar:location.openWith', { address })}
                    className="fixed z-50 w-60 overflow-hidden rounded-card border border-border bg-popover shadow-surface-hover"
                    style={{ top: pos.top, left: pos.left }}
                >
                    <p className="border-b border-border px-3 py-2 text-micro font-medium text-muted-foreground">
                        {t('calendar:location.openWithLabel')}
                    </p>
                    {entries.map((entry) => (
                        <a
                            key={entry.key}
                            href={entry.href}
                            target="_blank"
                            rel="noopener noreferrer"
                            role="menuitem"
                            onClick={() => setMenuOpen(false)}
                            className="flex min-h-11 w-full items-center gap-2 px-3 text-left text-body-sm text-foreground hover:bg-surface-2"
                        >
                            <Navigation className="h-4 w-4 shrink-0 text-primary" />
                            {entry.label}
                        </a>
                    ))}
                    <button
                        type="button"
                        role="menuitem"
                        onClick={() => { setMenuOpen(false); void copy(); }}
                        className="flex min-h-11 w-full items-center gap-2 border-t border-border px-3 text-left text-body-sm text-foreground hover:bg-surface-2"
                    >
                        <Copy className="h-4 w-4 shrink-0 text-primary" />
                        {t('calendar:location.copy')}
                    </button>
                </div>,
                document.body
            )}
        </span>
    );
};

export default LocationLink;
