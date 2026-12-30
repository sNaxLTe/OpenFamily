import React from 'react';
import { Badge } from '../ui';
import { intlLocale } from '../../i18n/format';
import { cn } from '../../lib/utils';
import { formatRelativeEventTime } from '../../lib/relativeEventTime';

interface RelativeEventTimeBadgeProps {
    startTime: string;
    allDay?: boolean;
    now: Date;
    className?: string;
}

/** Visible text countdown; past and invalid events deliberately render nothing. */
const RelativeEventTimeBadge: React.FC<RelativeEventTimeBadgeProps> = ({
    startTime,
    allDay = false,
    now,
    className,
}) => {
    const label = formatRelativeEventTime(startTime, now, { allDay, locale: intlLocale() });
    if (!label) return null;
    return <Badge variant="secondary" className={cn('tabular-nums', className)}>{label}</Badge>;
};

export default RelativeEventTimeBadge;
