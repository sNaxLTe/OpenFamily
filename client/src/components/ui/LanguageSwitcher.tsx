import React from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/utils';
import { SUPPORTED_LANGUAGES } from '../../i18n';
import { LANGUAGE_CONFIG } from '../../i18n/languages';
import { changeAppLanguage } from '../../lib/language';
import { useToast } from './Toast';

interface LanguageSwitcherProps {
    className?: string;
}

export const LanguageSwitcher: React.FC<LanguageSwitcherProps> = ({ className }) => {
    const { i18n, t } = useTranslation('common');
    const { showToast } = useToast();
    const current = (i18n.resolvedLanguage || i18n.language || 'en').split('-')[0];

    const handleChange = (lng: string) => {
        void (async () => {
            const synced = await changeAppLanguage(lng);
            if (!synced) showToast({ title: t('language.syncError') });
        })();
    };

    return (
        <div
            className={cn(
                'inline-flex flex-wrap items-center rounded-input border border-border bg-card p-0.5',
                className
            )}
            role="group"
            aria-label={t('language.label')}
        >
            {SUPPORTED_LANGUAGES.map((lng) => (
                <button
                    key={lng}
                    type="button"
                    onClick={() => handleChange(lng)}
                    aria-pressed={current === lng}
                    className={cn(
                        // 44px minimum target (was ~24px tall); horizontal padding
                        // and the group spacing are unchanged, the label stays centered.
                        'inline-flex min-h-11 min-w-11 items-center justify-center whitespace-nowrap rounded-[6px] px-2.5 text-micro font-semibold uppercase tracking-wide transition-colors',
                        current === lng
                            ? 'bg-primary-action text-primary-foreground'
                            : 'text-muted-foreground hover:text-foreground'
                    )}
                >
                    {LANGUAGE_CONFIG[lng]?.label ?? lng.toUpperCase()}
                </button>
            ))}
        </div>
    );
};
