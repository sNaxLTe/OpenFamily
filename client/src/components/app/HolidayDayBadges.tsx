import React from 'react';
import { format } from 'date-fns';
import { useTranslation } from 'react-i18next';
import { Badge } from '../ui';
import { cn } from '../../lib/utils';
import { dateLocale } from '../../i18n/format';
import {
    publicHolidayNameKey,
    publicHolidayOn,
    schoolHolidaysOn,
    type PublicHoliday,
    type SchoolHoliday,
} from '../../lib/holidays';

interface HolidayProps {
    date: string;
    publicHolidays: PublicHoliday[];
    schoolHolidays: SchoolHoliday[];
    className?: string;
}

const neutralBadgeStyle = {
    backgroundColor: 'color-mix(in oklch, rgb(var(--info)) 14%, transparent)',
    color: 'rgb(var(--info))',
} as const;

/** Full official name, translated when the server name is one of the 11 known days. */
export const useHolidayName = () => {
    const { t } = useTranslation('holidays');
    return (holiday: PublicHoliday): string => {
        const key = publicHolidayNameKey(holiday);
        return key ? t(`names.${key}`, { defaultValue: holiday.name }) : holiday.name;
    };
};

/** Short month-grid name (« 8 mai », « Ascension »…), never color-only. */
export const useShortHolidayName = () => {
    const { t } = useTranslation('holidays');
    return (holiday: PublicHoliday): string => {
        const key = publicHolidayNameKey(holiday);
        return key ? t(`short.${key}`, { defaultValue: holiday.name }) : holiday.name;
    };
};

/** Neutral pills under grouped day headers; other days get only a mute suffix. */
export const HolidayDayBadges: React.FC<HolidayProps & { showNames?: boolean }> = ({
    date,
    publicHolidays,
    schoolHolidays,
    showNames = false,
    className,
}) => {
    const { t } = useTranslation(['holidays', 'common']);
    const fullName = useHolidayName();
    const ranges = schoolHolidaysOn(date, schoolHolidays);
    const publicHoliday = publicHolidayOn(date, publicHolidays);
    if (ranges.length === 0 && !publicHoliday) return null;

    return (
        <div className={cn('flex flex-wrap items-center gap-1.5', className)}>
            {ranges.map((range, index) => {
                const firstDay = range.start_date === date;
                const label = firstDay
                    ? t('holidays:vacationBadge', {
                        date: format(new Date(`${range.end_date}T12:00:00`), 'd MMM', { locale: dateLocale() }),
                    })
                    : t('holidays:vacationSuffix');
                return firstDay ? (
                    <Badge
                        key={`${range.id ?? index}:${range.start_date}`}
                        variant="secondary"
                        className="!min-h-[24px] !px-2 !py-0.5 text-micro font-semibold"
                        style={neutralBadgeStyle}
                    >
                        {label}{showNames ? ` · ${range.label}` : ''}
                    </Badge>
                ) : (
                    <span key={`${range.id ?? index}:${range.start_date}`} className="text-micro text-muted-foreground">
                        {label}{showNames ? ` · ${range.label}` : ''}
                    </span>
                );
            })}
            {publicHoliday && (
                <Badge
                    variant="secondary"
                    className="!min-h-[24px] !px-2 !py-0.5 text-micro font-semibold"
                    style={neutralBadgeStyle}
                >
                    {t('holidays:holidayBadge')}{showNames ? ` · ${fullName(publicHoliday)}` : ''}
                </Badge>
            )}
        </div>
    );
};

/** Text-only banner for MyDay and e-ink kiosk: no wash and no animation. */
export const HolidayBanner: React.FC<HolidayProps> = ({
    date,
    publicHolidays,
    schoolHolidays,
    className,
}) => {
    const { t } = useTranslation('holidays');
    const fullName = useHolidayName();
    const ranges = schoolHolidaysOn(date, schoolHolidays);
    const publicHoliday = publicHolidayOn(date, publicHolidays);
    if (ranges.length === 0 && !publicHoliday) return null;

    return (
        <div
            role="note"
            className={cn('border-l-2 pl-3 text-caption text-muted-foreground', className)}
            style={{ borderColor: 'rgb(var(--info))' }}
        >
            {ranges.map((range, index) => (
                <p key={`${range.id ?? index}:${range.start_date}`}>
                    {t('holidays:schoolHolidays')} · {range.label} · {t('holidays:until')}{' '}
                    {format(new Date(`${range.end_date}T12:00:00`), 'd MMM yyyy', { locale: dateLocale() })}
                </p>
            ))}
            {publicHoliday && (
                <p>{t('holidays:publicHoliday')} · {fullName(publicHoliday)}</p>
            )}
        </div>
    );
};
