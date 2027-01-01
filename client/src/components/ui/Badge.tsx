import React from 'react';
import { cn } from '../../lib/utils';

interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
    children: React.ReactNode;
    variant?: 'default' | 'primary' | 'success' | 'warning' | 'danger' | 'secondary';
    /** Inline style wins over the variant's colors (H2 soft labels). */
    style?: React.CSSProperties;
}

export const Badge: React.FC<BadgeProps> = ({
    children,
    variant = 'default',
    className,
    style,
    ...spanProps
}) => {
    const variantClasses = {
        default: 'bg-surface-2 text-foreground border-border',
        primary: 'bg-primary-soft text-primary-ink border-primary/20',
        success: 'bg-success/10 text-success-ink border-success/20',
        warning: 'bg-warning/10 text-warning-ink border-warning/20',
        danger: 'bg-danger/10 text-danger-ink border-danger/20',
        secondary: 'bg-muted text-muted-foreground border-border',
    };

    return (
        <span
            {...spanProps}
            style={style}
            className={cn(
                'inline-flex min-h-[24px] items-center whitespace-nowrap rounded-pill border px-2.5 py-0.5 text-micro font-medium',
                variantClasses[variant],
                className
            )}
        >
            {children}
        </span>
    );
};
