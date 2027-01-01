import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    Calendar, UtensilsCrossed, CheckSquare, Users, Maximize2, Minimize2, X, MapPin,
    Settings as SettingsIcon, ShoppingCart, Check, Undo2, Search, StickyNote,
    Sun, Moon, CloudSun, CloudMoon, Cloud, CloudFog, CloudDrizzle, CloudRain, CloudSnow, CloudLightning,
    ChevronUp, ChevronDown, CornerDownRight,
} from 'lucide-react';
import { api } from '../lib/api';
import { useHistoryAwareOverlay } from '../lib/useHistoryAwareOverlay';
import { useOverlayReturnFocus } from '../components/ui/Sheet';
import { tabbableElements } from '../lib/tabbable';
import { useWebSocketUpdates } from '../hooks/useWebSocketUpdates';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { dateLocale, formatTime, intlLocale, weekStartsOn } from '../i18n/format';
import { format } from 'date-fns';
import { cn } from '../lib/utils';
import { DEFAULT_EVENT_COLOR, memberLabelColor, resolveEventColor, softLabelStyle } from '../lib/eventColor';
import FamilyNotes, { type FamilyNote } from '../components/app/FamilyNotes';
import KioskScreensaver, { type ScreensaverStyle } from '../components/app/KioskScreensaver';
import LocationLink from '../components/app/LocationLink';
import { loadKioskConfig, saveKioskConfig, moveSection, type KioskConfig, type KioskSectionKey } from '../lib/kioskSections';
import { KIOSK_SCOPES, groupByDay, scopeApiRange, taskInScope, type DayGroup } from '../lib/kioskScope';
import { planningMembers } from '../lib/planningMembers';
import { appointmentVisible, firstName, planningEntryVisible, taskVisible, toggleMember } from '../lib/kioskMembers';
import { MEAL_TYPE_VALUES } from '@openfamily/shared';
import { freshnessInfo } from '../lib/kioskFreshness';
import { useHolidays } from '../hooks/useHolidays';
import { HolidayBanner, HolidayDayBadges } from '../components/app/HolidayDayBadges';
import {
    addNaiveDays,
    appointmentDayPresence,
    getPlanningEntryHolidayState,
    naiveDay,
    type AppointmentDayPresence,
} from '../lib/holidays';

interface Member { id: string; name: string; color: string }
interface Appointment { id: string; occurrence_id?: string; title: string; start_time: string; end_time?: string; location?: string; color?: string; is_all_day?: boolean; family_member_ids?: string[]; family_members_data?: Member[] }
interface Task { id: string; title: string; is_completed: boolean; priority?: string; due_date?: string; points?: number; assigned_to?: string[]; assigned_to_members?: Member[] }
interface MealPlan { id: string; date: string; meal_type: string; custom_meal?: string; recipe?: { name: string } }
interface PlanningEntry {
    id: string;
    family_member_name: string;
    family_member_color: string;
    /** Everyone taking part in the entry (round 1: multi-assignés tous affichés). */
    participants?: Array<{ id: string; name: string; color: string }>;
    schedule_type: string;
    title: string;
    day_of_week: number;
    start_time: string;
    end_time: string;
    location?: string;
    /** Lot V: date précise d'une entrée ponctuelle ; null/absent = hebdo. */
    specific_date?: string | null;
    /** Lot V: dates 'YYYY-MM-DD' où l'occurrence hebdo est annulée. */
    excluded_dates?: string[];
    /** Lot V: portée vacances ('always' | 'holidays_only' | 'term_only'). */
    holiday_scope?: string | null;
    /** Lot V: true = suspendu les jours fériés. */
    skip_public_holidays?: boolean | null;
}


interface ShoppingItem { id: string; name: string; quantity?: number; unit?: string; is_checked: boolean }

const MEAL_ORDER: readonly string[] = MEAL_TYPE_VALUES;

const isoDay = (d: Date) => ((d.getDay() + 6) % 7) + 1; // Mon=1 … Sun=7
const pad = (n: number) => String(n).padStart(2, '0');
/** ISO-8601 week number. */
const isoWeek = (d: Date): number => {
    const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    const dayNum = (date.getUTCDay() + 6) % 7; // Mon=0 … Sun=6
    date.setUTCDate(date.getUTCDate() - dayNum + 3); // Thursday of this week
    const firstThursday = new Date(Date.UTC(date.getUTCFullYear(), 0, 4));
    const firstDayNum = (firstThursday.getUTCDay() + 6) % 7;
    firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDayNum + 3);
    return 1 + Math.round((date.getTime() - firstThursday.getTime()) / (7 * 864e5));
};
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hhmm = (iso: string) => formatTime(iso);
/** A pending task whose due date is in the past shows the overdue badge. */
const isOverdue = (task: Task): boolean => {
    if (!task.due_date || task.is_completed) return false;
    return task.due_date.slice(0, 10) < ymd(new Date());
};

/** Lot V: un item de groupe rdv = le rdv + sa présence sur le jour du groupe. */
interface AppointmentGroupItem {
    appointment: Appointment;
    presence: AppointmentDayPresence;
}

/**
 * Lot V — une entrée planning a-t-elle lieu ce jour naïf concret ?
 * Ponctuelle (specific_date renseignée) : uniquement son jour exact.
 * Hebdo : son jour de semaine, sauf occurrence annulée (excluded_dates).
 */
const planningEntryOnDay = (p: PlanningEntry, dayYmd: string, dayOfWeek: number): boolean => {
    const matches = p.specific_date
        ? naiveDay(p.specific_date) === dayYmd
        : p.day_of_week === dayOfWeek;
    return matches && !(p.excluded_dates ?? []).includes(dayYmd);
};

// ── Per-device kiosk settings (localStorage — the right scope for a wall display) ──

interface KioskLocation { name: string; lat: number; lon: number }
type TemperatureUnit = 'celsius' | 'fahrenheit';
interface KioskSettings {
    location: KioskLocation | null;
    photoBackground: boolean;
    temperatureUnit: TemperatureUnit;
    /** Minutes without a touch before the screensaver starts; 0 = never. */
    screensaverMinutes: number;
    screensaverStyle: ScreensaverStyle;
}

// The delays offered in the display settings, in minutes; 0 is "off".
const SCREENSAVER_DELAYS = [0, 1, 5, 15, 30, 60];

const SETTINGS_KEY = 'openfamily.kioskSettings';

// Where the weather is read in Fahrenheit: the United States and its territories,
// the Bahamas, Belize, the Cayman Islands, Palau, Micronesia, the Marshall Islands
// and Liberia. A device set to one of these regions starts in °F; every other one,
// and any device whose language names no region, starts in °C. After that the
// display settings decide.
const FAHRENHEIT_REGIONS = new Set(['US', 'PR', 'GU', 'VI', 'AS', 'MP', 'UM', 'BS', 'BZ', 'KY', 'PW', 'FM', 'MH', 'LR']);

const defaultTemperatureUnit = (): TemperatureUnit => {
    const tag = typeof navigator !== 'undefined' ? navigator.language || '' : '';
    const region = /[-_]([A-Za-z]{2})(?:[-_]|$)/.exec(tag)?.[1].toUpperCase();
    return region && FAHRENHEIT_REGIONS.has(region) ? 'fahrenheit' : 'celsius';
};

const loadKioskSettings = (): KioskSettings => {
    try {
        const raw = localStorage.getItem(SETTINGS_KEY);
        if (raw) {
            const parsed = JSON.parse(raw) as Partial<KioskSettings>;
            const loc = parsed.location;
            return {
                location: loc && typeof loc.lat === 'number' && typeof loc.lon === 'number' && typeof loc.name === 'string' ? loc : null,
                photoBackground: Boolean(parsed.photoBackground),
                temperatureUnit: parsed.temperatureUnit === 'celsius' || parsed.temperatureUnit === 'fahrenheit'
                    ? parsed.temperatureUnit
                    : defaultTemperatureUnit(),
                screensaverMinutes: SCREENSAVER_DELAYS.includes(parsed.screensaverMinutes as number)
                    ? (parsed.screensaverMinutes as number)
                    : 0,
                screensaverStyle: parsed.screensaverStyle === 'clock' ? 'clock' : 'photos',
            };
        }
    } catch { /* corrupted settings → defaults */ }
    return {
        location: null,
        photoBackground: false,
        temperatureUnit: defaultTemperatureUnit(),
        screensaverMinutes: 0,
        screensaverStyle: 'photos',
    };
};

// ── Weather (Open-Meteo, no API key, public CORS — also works in the static demo) ──

interface WeatherHour { time: string; temp: number; code: number }
interface WeatherState { temp: number; code: number; isDay: boolean; min: number; max: number; hours: WeatherHour[] }

// Open-Meteo answers in Celsius and the display converts: switching units needs
// no new request, and what is on screen is never still in the unit just left.
const inUnit = (celsius: number, unit: TemperatureUnit): number =>
    Math.round(unit === 'fahrenheit' ? (celsius * 9) / 5 + 32 : celsius);

// WMO weather codes → lucide icon
const weatherIcon = (code: number, isDay: boolean, className: string): React.ReactElement => {
    if (code === 0) return isDay ? <Sun className={className} /> : <Moon className={className} />;
    if (code === 1 || code === 2) return isDay ? <CloudSun className={className} /> : <CloudMoon className={className} />;
    if (code === 45 || code === 48) return <CloudFog className={className} />;
    if (code >= 51 && code <= 57) return <CloudDrizzle className={className} />;
    if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return <CloudRain className={className} />;
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) return <CloudSnow className={className} />;
    if (code >= 95) return <CloudLightning className={className} />;
    return <Cloud className={className} />;
};

const fetchWeather = async (loc: KioskLocation): Promise<WeatherState> => {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}`
        + '&current=temperature_2m,weather_code,is_day'
        + '&hourly=temperature_2m,weather_code'
        + '&daily=temperature_2m_max,temperature_2m_min'
        + '&forecast_days=2&timezone=auto';
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const d = await resp.json() as {
        current: { temperature_2m: number; weather_code: number; is_day: number };
        hourly: { time: string[]; temperature_2m: number[]; weather_code: number[] };
        daily: { temperature_2m_max: number[]; temperature_2m_min: number[] };
    };
    // hourly.time is local to the location (timezone=auto) — a kiosk lives in the
    // same timezone as its location, so comparing against the device clock is fine.
    const now = new Date();
    const hours: WeatherHour[] = [];
    for (let i = 0; i < d.hourly.time.length && hours.length < 4; i++) {
        if (new Date(d.hourly.time[i]) > now) {
            hours.push({ time: d.hourly.time[i], temp: d.hourly.temperature_2m[i], code: d.hourly.weather_code[i] });
        }
    }
    return {
        temp: d.current.temperature_2m,
        code: d.current.weather_code,
        isDay: d.current.is_day === 1,
        min: d.daily.temperature_2m_min[0],
        max: d.daily.temperature_2m_max[0],
        hours,
    };
};

interface GeoResult { id: number; name: string; latitude: number; longitude: number; admin1?: string; country?: string }

// ── Photo background layer ──
// K2 e-ink: no crossfade — the photo swaps instantly (a transition on an
// e-ink panel only causes ghosting).

const PhotoLayer: React.FC<{ url: string }> = ({ url }) => (
    <div
        className="absolute inset-0 bg-cover bg-center"
        style={{ backgroundImage: `url(${url})` }}
    />
);

/** Compact visual switch with a real 44×44 px target (e-ink: no transition). */
const SettingsSwitch: React.FC<{ checked: boolean; onChange: () => void; label: string }> = ({
    checked, onChange, label,
}) => (
    <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={onChange}
        className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-input active:bg-surface-2"
    >
        <span
            className={cn(
                'relative h-7 w-12 rounded-full',
                checked ? 'bg-primary-action' : 'border border-border bg-surface-2'
            )}
            aria-hidden="true"
        >
            <span
                className={cn(
                    'absolute top-1 h-5 w-5 rounded-full bg-white shadow',
                    checked ? 'left-6' : 'left-1'
                )}
            />
        </span>
    </button>
);

const Kiosk: React.FC = () => {
    const { t, i18n } = useTranslation(['kiosk', 'meals', 'notes', 'common', 'holidays']);
    const { isModuleEnabled, user } = useAuth();
    const { actualTheme } = useTheme();
    const isDark = actualTheme === 'dark';
    const navigate = useNavigate();
    const [now, setNow] = useState(new Date());
    const [appointments, setAppointments] = useState<Appointment[]>([]);
    const [tasks, setTasks] = useState<Task[]>([]);
    const [meals, setMeals] = useState<MealPlan[]>([]);
    const [planning, setPlanning] = useState<PlanningEntry[]>([]);
    const [shopping, setShopping] = useState<ShoppingItem[]>([]);
    const [notes, setNotes] = useState<FamilyNote[]>([]);
    const [isFullscreen, setIsFullscreen] = useState(false);
    // T4: membres de la famille (pour les interrupteurs du filtre global) et
    // horodatage du dernier chargement réussi (marqueur de fraîcheur du pied).
    const [familyMembers, setFamilyMembers] = useState<Member[]>([]);
    const [lastSuccessAt, setLastSuccessAt] = useState<number | null>(null);

    // Per-device settings + weather + photo background
    const [settings, setSettings] = useState<KioskSettings>(loadKioskSettings);
    const [settingsOpen, setSettingsOpen] = useState(false);
    // K2/K3/T4: sections shown, their order, their scopes and the global
    // member filter — per device AND per account (localStorage
    // openfamily.kioskSections.<userId>, format v3 rétro-compatible v2 et
    // ancienne clé plate).
    const [kioskCfg, setKioskCfg] = useState<KioskConfig>(() => loadKioskConfig(user?.id));
    const kioskLoadedUserRef = useRef(user?.id);
    const skipKioskSaveRef = useRef(false);
    useEffect(() => {
        if (kioskLoadedUserRef.current === user?.id) return;
        kioskLoadedUserRef.current = user?.id;
        // The reload and the save effect run in the same commit. Skip that
        // first save so the previous account's fallback cannot transiently
        // clobber the stored v3 config before the reload render lands.
        skipKioskSaveRef.current = true;
        setKioskCfg(loadKioskConfig(user?.id));
    }, [user?.id]);
    useEffect(() => {
        if (skipKioskSaveRef.current) {
            skipKioskSaveRef.current = false;
            return;
        }
        if (user?.id) saveKioskConfig(user.id, kioskCfg);
    }, [kioskCfg, user?.id]);
    // B1: settings overlay is protected — back/swipe-back consumed silently,
    // backdrop tap no longer closes; X or Escape only.
    useHistoryAwareOverlay(settingsOpen, () => setSettingsOpen(false), { closeOnPop: false });
    useEffect(() => {
        if (!settingsOpen) return;
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSettingsOpen(false); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [settingsOpen]);
    // Modal semantics for the settings overlay: it covers the whole display
    // behind a backdrop, so it IS a modal (role="dialog" + aria-modal on the
    // panel below). The focus plumbing reuses the shared helpers instead of
    // duplicating them: useOverlayReturnFocus (Sheet.tsx) captures the opener
    // at opening and hands focus back on close; tabbableElements (lib/tabbable)
    // lists the panel's real Tab stops for the trap. B1 above is untouched.
    const settingsButtonRef = useRef<HTMLButtonElement>(null);
    const settingsPanelRef = useRef<HTMLDivElement>(null);
    const { onCloseAutoFocus } = useOverlayReturnFocus(settingsOpen);
    // Entering focus, once at opening: the panel itself (APG — the dialog
    // starts with static content, the title is announced via aria-labelledby).
    useEffect(() => {
        if (!settingsOpen) return;
        settingsPanelRef.current?.focus();
    }, [settingsOpen]);
    // Focus restoration on EVERY close path (X, Escape, B1 callback): the
    // shared hook returns focus to what was focused before opening (the
    // trigger in practice); fall back to the trigger button if that element
    // is gone or focus was lost to <body> when the panel unmounted.
    const settingsWasOpenRef = useRef(false);
    useEffect(() => {
        if (settingsWasOpenRef.current && !settingsOpen) {
            onCloseAutoFocus(new Event('kiosk-settings-closed'));
            if (document.activeElement === document.body) settingsButtonRef.current?.focus();
        }
        settingsWasOpenRef.current = settingsOpen;
    }, [settingsOpen, onCloseAutoFocus]);
    const [weather, setWeather] = useState<WeatherState | null>(null);
    const [photos, setPhotos] = useState<{ id: number; url: string }[]>([]);
    const photosRef = useRef(photos);
    photosRef.current = photos;
    // True while the screensaver covers the display
    const [idle, setIdle] = useState(false);

    // City search (settings overlay)
    const [citySearch, setCitySearch] = useState('');
    const [cityResults, setCityResults] = useState<GeoResult[]>([]);
    const [searchingCity, setSearchingCity] = useState(false);

    // Tap-to-complete confirmations ("✓ done — undo", visible ~5s)
    const [doneTasks, setDoneTasks] = useState<{ id: string; title: string }[]>([]);
    const [doneShopping, setDoneShopping] = useState<{ id: string; name: string }[]>([]);
    const [dismissedNotes, setDismissedNotes] = useState<FamilyNote[]>([]);
    const noteTimers = useRef(new Map<string, number>());
    useEffect(() => {
        const timers = noteTimers.current;
        return () => {
            timers.forEach((timer) => window.clearTimeout(timer));
            timers.clear();
        };
    }, []);

    // Live clock (K2: refreshed every minute — enough to flip the minute,
    // and kind to an e-ink panel that repaints on every change)
    useEffect(() => {
        const id = setInterval(() => setNow(new Date()), 60_000);
        return () => clearInterval(id);
    }, []);

    // K2: voluntary exit with Escape too (the X link stays); the settings
    // overlay keeps its own Escape handler and B1 protection.
    useEffect(() => {
        if (settingsOpen) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') navigate('/');
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [settingsOpen, navigate]);

    // K3: the appointments query window follows the section's scope.
    const apptScopeRef = useRef(kioskCfg.scopes.appointments);
    apptScopeRef.current = kioskCfg.scopes.appointments;

    const loadAll = async () => {
        const today = new Date();
        // Naive local bounds — appointment times are stored as local
        // "YYYY-MM-DDTHH:mm:ss" strings, so the window must not be UTC.
        const { start, end } = scopeApiRange(apptScopeRef.current, today);
        const weekStart = new Date(today);
        weekStart.setDate(today.getDate() - ((today.getDay() - weekStartsOn() + 7) % 7));
        try {
            const [apptRes, taskRes, mealRes, planRes, shopRes, notesRes] = await Promise.all([
                api.get<{ success: boolean; data: Appointment[] }>(`/api/appointments?start_date=${start}&end_date=${end}`),
                api.get<{ success: boolean; data: Task[] }>('/api/tasks'),
                api.get<{ success: boolean; data: MealPlan[] }>(`/api/meal-plans?start_date=${ymd(today)}&end_date=${ymd(today)}`),
                api.get<{ success: boolean; data: PlanningEntry[] }>(`/api/planning?week_start=${ymd(weekStart)}`),
                api.get<{ success: boolean; data: ShoppingItem[] }>('/api/shopping'),
                api.get<{ success: boolean; data: FamilyNote[] }>('/api/notes'),
            ]);
            if (apptRes.success) setAppointments(apptRes.data);
            if (taskRes.success) setTasks(taskRes.data);
            if (mealRes.success) setMeals(mealRes.data);
            if (planRes.success) setPlanning(planRes.data);
            if (shopRes.success) setShopping(shopRes.data);
            if (notesRes.success) setNotes(notesRes.data);
            // T4: le serveur a répondu → le marqueur de fraîcheur repart à zéro.
            setLastSuccessAt(Date.now());
        } catch (e) {
            console.error('Kiosk load error:', e);
        }
    };

    // T4: liste des membres pour les interrupteurs du filtre global. Chargée
    // à part : un échec ici ne doit jamais faire tomber le reste de l'écran.
    const loadFamily = async () => {
        try {
            const res = await api.get<{ success: boolean; data: Member[] }>('/api/family');
            if (res.success) setFamilyMembers(res.data);
        } catch { /* le filtre reste simplement sans interrupteurs */ }
    };

    useEffect(() => {
        void loadAll();
        const id = setInterval(() => void loadAll(), 60_000); // refresh every minute
        return () => clearInterval(id);
    }, [kioskCfg.scopes.appointments]);
    // T4: membres rechargés à l'ouverture et à chaque ouverture des réglages
    // (un membre ajouté en cours de route doit apparaître dans les interrupteurs).
    useEffect(() => {
        void loadFamily();
    }, [settingsOpen]);
    useWebSocketUpdates('appointments', () => void loadAll());
    useWebSocketUpdates('tasks', () => void loadAll());
    useWebSocketUpdates('meal-plans', () => void loadAll());
    useWebSocketUpdates('planning', () => void loadAll());
    useWebSocketUpdates('shopping', () => void loadAll());
    useWebSocketUpdates('notes', () => void loadAll());

    // Persist per-device settings
    useEffect(() => {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    }, [settings]);

    // Weather — refresh every 30 min; on failure hide the card, retry next cycle
    useEffect(() => {
        const loc = settings.location;
        if (!loc) { setWeather(null); return; }
        const load = () => { fetchWeather(loc).then(setWeather).catch(() => setWeather(null)); };
        load();
        const id = setInterval(load, 30 * 60_000);
        return () => clearInterval(id);
    }, [settings.location]);

    // Screensaver: starts after the chosen time without a touch, a key or a
    // mouse movement. The open settings overlay counts as someone being there.
    useEffect(() => {
        const delay = settings.screensaverMinutes * 60_000;
        if (!delay || idle || settingsOpen) return undefined;
        let last = Date.now();
        const seen = () => { last = Date.now(); };
        const events = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const;
        events.forEach((name) => window.addEventListener(name, seen, { passive: true }));
        const id = window.setInterval(() => { if (Date.now() - last >= delay) setIdle(true); }, 5_000);
        return () => {
            window.clearInterval(id);
            events.forEach((name) => window.removeEventListener(name, seen));
        };
    }, [settings.screensaverMinutes, idle, settingsOpen]);

    // Immich photo background — new photo every ~2 min, crossfaded.
    // Errors (no integration, demo mode, server down) silently keep the plain background.
    useEffect(() => {
        if (!settings.photoBackground) {
            setPhotos((prev) => { prev.forEach((p) => URL.revokeObjectURL(p.url)); return []; });
            return;
        }
        // Hidden behind the screensaver, which asks for its own photos.
        if (idle) return;
        const loadPhoto = async () => {
            try {
                const blob = await api.getBlob('/api/integrations/immich/photo');
                const url = URL.createObjectURL(blob);
                setPhotos((prev) => {
                    const next = [...prev, { id: Date.now(), url }];
                    while (next.length > 2) URL.revokeObjectURL(next.shift()!.url);
                    return next;
                });
            } catch { /* graceful fallback to the plain background */ }
        };
        void loadPhoto();
        const id = setInterval(() => void loadPhoto(), 120_000);
        return () => clearInterval(id);
    }, [settings.photoBackground, idle]);

    // Revoke any remaining object URLs on unmount
    useEffect(() => () => { photosRef.current.forEach((p) => URL.revokeObjectURL(p.url)); }, []);

    // City search — debounced geocoding lookup (Open-Meteo, no API key)
    useEffect(() => {
        if (!settingsOpen) return;
        const q = citySearch.trim();
        if (q.length < 2) { setCityResults([]); return; }
        const lang = (i18n.language || 'en').slice(0, 2);
        const id = setTimeout(() => {
            setSearchingCity(true);
            fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=${lang}&format=json`)
                .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
                .then((d: { results?: GeoResult[] }) => setCityResults(d.results || []))
                .catch(() => setCityResults([]))
                .finally(() => setSearchingCity(false));
        }, 350);
        return () => clearTimeout(id);
    }, [citySearch, settingsOpen, i18n.language]);

    // ── Touch interactions (optimistic, with a ~5s undo affordance) ──

    const completeTask = (task: Task) => {
        setTasks((prev) => prev.map((x) => (x.id === task.id ? { ...x, is_completed: true } : x)));
        setDoneTasks((prev) => [...prev.filter((d) => d.id !== task.id), { id: task.id, title: task.title }]);
        window.setTimeout(() => setDoneTasks((prev) => prev.filter((d) => d.id !== task.id)), 5_000);
        api.put(`/api/tasks/${task.id}`, { is_completed: true }).catch(() => void loadAll());
    };

    const undoTask = (id: string) => {
        setDoneTasks((prev) => prev.filter((d) => d.id !== id));
        setTasks((prev) => prev.map((x) => (x.id === id ? { ...x, is_completed: false } : x)));
        api.put(`/api/tasks/${id}`, { is_completed: false }).catch(() => void loadAll());
    };

    const checkShoppingItem = (item: ShoppingItem) => {
        setShopping((prev) => prev.map((x) => (x.id === item.id ? { ...x, is_checked: true } : x)));
        setDoneShopping((prev) => [...prev.filter((d) => d.id !== item.id), { id: item.id, name: item.name }]);
        window.setTimeout(() => setDoneShopping((prev) => prev.filter((d) => d.id !== item.id)), 5_000);
        api.put(`/api/shopping/${item.id}`, { is_checked: true }).catch(() => void loadAll());
    };

    const undoShoppingItem = (id: string) => {
        setDoneShopping((prev) => prev.filter((d) => d.id !== id));
        setShopping((prev) => prev.map((x) => (x.id === id ? { ...x, is_checked: false } : x)));
        api.put(`/api/shopping/${id}`, { is_checked: false }).catch(() => void loadAll());
    };

    // Notes use the same T2 semantics as the full page: immediate DELETE,
    // then the inline kiosk undo row restores through POST during five seconds.
    // Never a delayed delete (and no toast/animation on the e-ink display).
    const dismissNote = (note: FamilyNote) => {
        setNotes((prev) => prev.filter((item) => item.id !== note.id));
        setDismissedNotes((prev) => [...prev.filter((item) => item.id !== note.id), note]);
        const previousTimer = noteTimers.current.get(note.id);
        if (previousTimer !== undefined) window.clearTimeout(previousTimer);
        const timer = window.setTimeout(() => {
            noteTimers.current.delete(note.id);
            setDismissedNotes((prev) => prev.filter((item) => item.id !== note.id));
        }, 5_000);
        noteTimers.current.set(note.id, timer);
        void api.delete(`/api/notes/${note.id}`).catch(() => {
            window.clearTimeout(timer);
            noteTimers.current.delete(note.id);
            setDismissedNotes((prev) => prev.filter((item) => item.id !== note.id));
            void loadAll();
        });
    };

    const undoNote = (id: string) => {
        const note = dismissedNotes.find((item) => item.id === id);
        const timer = noteTimers.current.get(id);
        if (timer !== undefined) {
            window.clearTimeout(timer);
            noteTimers.current.delete(id);
        }
        setDismissedNotes((prev) => prev.filter((item) => item.id !== id));
        if (!note) return;
        setNotes((prev) => [note, ...prev.filter((item) => item.id !== id)]);
        void api.post('/api/notes', {
            content: note.content,
            color: note.color,
            expires_at: note.expires_at ?? null,
        }).then(() => loadAll()).catch(() => loadAll());
    };

    useEffect(() => {
        const onChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
        document.addEventListener('fullscreenchange', onChange);
        return () => document.removeEventListener('fullscreenchange', onChange);
    }, []);

    const toggleFullscreen = () => {
        if (document.fullscreenElement) void document.exitFullscreen();
        else void document.documentElement.requestFullscreen().catch(() => {});
    };

    // K3: scopes of the two scopeable sections (indépendantes).
    const apptScope = kioskCfg.scopes.appointments;
    const taskScope = kioskCfg.scopes.tasks;

    // Lot V: vacances/jours fériés de CHAQUE année touchée par la portée rdv
    // (bornes scopeApiRange), plus demain (« qui est où demain »). Le hook
    // garde les dernières données visibles pendant les rechargements.
    const holidayYears = useMemo(() => {
        const { start, end } = scopeApiRange(apptScope, now);
        const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
        return [...new Set([
            Number(start.slice(0, 4)),
            Number(end.slice(0, 4)),
            tomorrow.getFullYear(),
        ])].sort((a, b) => a - b);
    }, [apptScope, now]);
    const holidayState = useHolidays(holidayYears);
    const { publicHolidays, schoolHolidays } = holidayState;

    // T4: filtre global membres — liste vide = tout afficher (défaut).
    const memberIds = kioskCfg.members;
    const sortedAppointments = useMemo(
        () => appointments
            .filter((a) => appointmentVisible(a, memberIds))
            .sort((a, b) => a.start_time.localeCompare(b.start_time)),
        [appointments, memberIds]
    );
    // Portée today → liste plate (rendu actuel) ; week/month → Lot V : un
    // groupe par jour NAÏF de la portée (bornes scopeApiRange), jours vides
    // inclus. Un rdv multi-jours apparaît sur chaque jour qu'il couvre, avec
    // sa présence (appointmentDayPresence) ; l'ordre trié et le filtre
    // membres T4 de sortedAppointments sont préservés.
    const appointmentGroups = useMemo(() => {
        if (apptScope === 'today') return null;
        const { start, end } = scopeApiRange(apptScope, now);
        const lastDay = end.slice(0, 10);
        const groups: DayGroup<AppointmentGroupItem>[] = [];
        for (let day = start.slice(0, 10); day && day <= lastDay; day = addNaiveDays(day, 1)) {
            const items: AppointmentGroupItem[] = [];
            for (const appointment of sortedAppointments) {
                const presence = appointmentDayPresence(appointment, day);
                if (presence) items.push({ appointment, presence });
            }
            groups.push({ date: day, items });
        }
        return groups;
    }, [sortedAppointments, apptScope, now]);

    // Tâches dans la portée (retards toujours inclus) ; today → liste plate,
    // week/month → groupe « En retard » d'abord, puis par jour d'échéance.
    // T4: filtre membres en plus — une tâche non assignée reste toujours visible.
    const scopedTasks = useMemo(
        () => tasks.filter((t) => taskInScope(t, taskScope, new Date()) && taskVisible(t, memberIds)),
        [tasks, taskScope, memberIds]
    );
    const pendingTasks = useMemo(
        () => (taskScope === 'today' ? scopedTasks.slice(0, 8) : scopedTasks),
        [scopedTasks, taskScope]
    );
    const taskGroups = useMemo(() => {
        if (taskScope === 'today') return null;
        const todayYmd = ymd(new Date());
        const overdue = scopedTasks.filter((t) => t.due_date && t.due_date.slice(0, 10) < todayYmd);
        const rest = scopedTasks.filter((t) => !t.due_date || t.due_date.slice(0, 10) >= todayYmd);
        const byDay = groupByDay(rest, (t) => t.due_date || todayYmd);
        return { overdue, byDay };
    }, [scopedTasks, taskScope]);
    const pendingShopping = useMemo(() => shopping.filter((s) => !s.is_checked).slice(0, 6), [shopping]);
    const todayMeals = useMemo(
        () => [...meals].sort((a, b) => MEAL_ORDER.indexOf(a.meal_type) - MEAL_ORDER.indexOf(b.meal_type)),
        [meals]
    );
    // Lot V: n'apparaissent que les entrées qui ont lieu CE jour concret
    // (specific_date null ou jour exact, excluded_dates), visibles pour le
    // filtre membres, et 'active' au regard des vacances (getPlanningEntryHolidayState)
    // — les suspendues ou hors portée disparaissent. Les tâches et rdv ne
    // sont PAS filtrés par holiday_scope : ce sont d'autres entités.
    const todayPlanning = useMemo(() => {
        const today = now;
        const dayYmd = ymd(today);
        const day = isoDay(today);
        return planning
            .filter((p) => planningEntryOnDay(p, dayYmd, day)
                && planningEntryVisible(p, memberIds, familyMembers)
                && (!holidayState.ready
                    || getPlanningEntryHolidayState(p, dayYmd, publicHolidays, schoolHolidays) === 'active'))
            .sort((a, b) => a.start_time.localeCompare(b.start_time));
    }, [planning, memberIds, familyMembers, publicHolidays, schoolHolidays, holidayState.ready, now]);
    // K3 §4: « Qui est où demain » — même logique pour J+1.
    const tomorrowPlanning = useMemo(() => {
        const tomorrow = new Date(now);
        tomorrow.setDate(tomorrow.getDate() + 1);
        const dayYmd = ymd(tomorrow);
        const day = isoDay(tomorrow);
        return planning
            .filter((p) => planningEntryOnDay(p, dayYmd, day)
                && planningEntryVisible(p, memberIds, familyMembers)
                && (!holidayState.ready
                    || getPlanningEntryHolidayState(p, dayYmd, publicHolidays, schoolHolidays) === 'active'))
            .sort((a, b) => a.start_time.localeCompare(b.start_time));
    }, [planning, memberIds, familyMembers, publicHolidays, schoolHolidays, holidayState.ready, now]);
    // Keep the fridge glanceable: hide pending-dismissed notes, cap at the 6 most recent
    const visibleNotes = useMemo(
        () => notes.filter((n) => !dismissedNotes.some((d) => d.id === n.id)).slice(0, 6),
        [notes, dismissedNotes]
    );

    const clock = formatTime(now);
    const dateLabel = new Intl.DateTimeFormat(intlLocale(), { weekday: 'long', day: 'numeric', month: 'long' }).format(now);
    // ISO week number, for the "which week is it" glance (K2 header).
    const weekLabel = t('kiosk:week', { week: isoWeek(now) });
    // T4: fraîcheur dérivée du dernier contact réussi (WS/poll) ; `now`
    // ticke chaque minute, donc le marqueur vieillit tout seul à l'écran.
    const freshness = freshnessInfo(lastSuccessAt, now.getTime());
    // Lot V: jours naïfs concrets des bandeaux vacances (dérivés de l'horloge
    // `now`, rafraîchie chaque minute — justes après minuit).
    const todayYmd = ymd(now);
    const tomorrowYmd = ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));

    const mealLabel = (v: string) => t(`meals:mealTypes.${v}`, { defaultValue: v });

    const photoActive = settings.photoBackground && photos.length > 0;
    // K2 e-ink: solid panels, no blur, no transparency stacking, no transitions.
    const panelClass = cn(
        'rounded-card border p-5',
        photoActive ? 'border-white/20 bg-card' : 'border-border bg-card'
    );
    // K2: top buttons are ≥ 44 px and static (no transition — e-ink).
    const topButtonClass = cn(
        'flex min-h-11 min-w-11 items-center justify-center rounded-input border p-2.5',
        photoActive
            ? 'border-white/20 bg-black/50 text-white/80'
            : 'border-border bg-card text-muted-foreground'
    );

            {/* K2/K3: sections rendered in the persisted order — the first enabled
                section takes the wide column on a tablet, the rest stack to its
                right, all stacked on a narrow screen. */}
            const orderedKeys = kioskCfg.order.filter(
                (k) => kioskCfg.sections[k] && (k !== 'notes' || isModuleEnabled('notes'))
            );
            const wideKey = orderedKeys[0] ?? null;
            const restKeys = orderedKeys.slice(1);

            {/* En-tête de groupe jour lisible : « Aujourd'hui · mer. 2 déc. » ou « jeu. 10 déc. » */}
            const dayHeader = (dateStr: string): string => {
                const d = new Date(`${dateStr}T12:00:00`);
                const label = format(d, 'EEE d MMM', { locale: dateLocale() });
                return dateStr === ymd(new Date()) ? `${t('kiosk:todayGroup')} · ${label}` : label;
            };

            {/* Ligne rdv (tuile) — partagée entre portée jour (liste plate) et
                semaine/mois (groupes par jour). Lot V: `presence` optionnelle =
                présence du rdv sur le jour du groupe ; au-delà d'un jour, le
                premier jour annonce la fin inclusive, les suivants une suite
                atténuée avec marqueur de continuation (forme, pas couleur seule).
                Un rdv d'un seul jour garde son rendu actuel, à l'identique. */}
            const appointmentRow = (a: Appointment, presence?: AppointmentDayPresence) => {
                // H2 round 1: couleur DU MEMBRE, repli couleur du rdv.
                const aptColor = resolveEventColor({
                    color: a.color || DEFAULT_EVENT_COLOR,
                    colorTouched: Boolean(a.color),
                    memberIds: a.family_member_ids ?? a.family_members_data?.map((m) => m.id) ?? [],
                    members: a.family_members_data ?? [],
                });
                const totalDays = presence?.totalDays ?? 1;
                const dayIndex = presence?.dayIndex ?? 1;
                const multiDay = totalDays > 1;
                const continuation = multiDay && dayIndex > 1;
                // Dernier jour INCLUS d'un rdv multi-jours (jour naïf local).
                const endDay = multiDay ? addNaiveDays(naiveDay(a.start_time), totalDays - 1) : '';
                return (
                    <div key={a.occurrence_id || a.id} className="grid grid-cols-[clamp(90px,10vw,130px)_1fr] items-baseline gap-4 py-3">
                        <div className="font-serif text-[clamp(1.6rem,3vw,2.4rem)] font-bold tabular-nums text-foreground">
                            {continuation ? (
                                // Jour 2+ : l'heure de début d'origine tromperait —
                                // un marqueur de FORME dit que le rdv continue.
                                <CornerDownRight className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
                            ) : (
                                hhmm(a.start_time)
                            )}
                        </div>
                        <div className="min-w-0">
                            <p className="truncate text-[clamp(1.25rem,2.4vw,2rem)] font-semibold">{a.title}</p>
                            {multiDay && !continuation && endDay !== '' && (
                                <p className="mt-1 text-caption font-medium">
                                    {t('holidays:multiDayUntil', {
                                        date: format(new Date(`${endDay}T12:00:00`), 'd MMM', { locale: dateLocale() }),
                                    })}
                                </p>
                            )}
                            {continuation && (
                                <p className="mt-1 flex items-center gap-1.5 text-caption text-muted-foreground">
                                    <CornerDownRight className="h-4 w-4 shrink-0" aria-hidden="true" />
                                    {t('holidays:multiDaySuite', { day: dayIndex, total: totalDays })}
                                </p>
                            )}
                            {multiDay && a.is_all_day && (
                                <p className="mt-1 text-caption text-muted-foreground">{t('holidays:allDay')}</p>
                            )}
                            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-body text-muted-foreground">
                                {a.location && <LocationLink address={a.location} />}
                                {(a.family_members_data || []).map((m) => (
                                    <span
                                        key={m.id}
                                        className="inline-flex min-h-[26px] items-center rounded-pill border border-transparent px-2 py-0.5 text-micro font-semibold"
                                        style={softLabelStyle(memberLabelColor(m.color, aptColor), isDark)}
                                    >
                                        {firstName(m.name)}
                                    </span>
                                ))}
                            </div>
                        </div>
                    </div>
                );
            };

            {/* Ligne tâche — titre pleine largeur, étiquettes membres en ligne
                dédiée (round 1), badge retard, tap = cocher. */}
            const taskRow = (task: Task) => (
                <li key={task.id}>
                    <button
                        type="button"
                        onClick={() => completeTask(task)}
                        className="flex min-h-11 w-full flex-col items-stretch gap-1.5 rounded-input px-3 py-2.5 text-left active:bg-surface-2"
                    >
                        <span className="flex items-center gap-3">
                            <span className="h-5 w-5 shrink-0 rounded-full border-2 border-muted-foreground/50" />
                            <span className="min-w-0 flex-1 break-words text-[1.05rem] font-medium leading-snug">{task.title}</span>
                            {isOverdue(task) && (
                                <span className="shrink-0 rounded-pill bg-danger/15 px-2 py-0.5 text-micro font-semibold text-danger-ink">
                                    {t('kiosk:overdue')}
                                </span>
                            )}
                            {(task.points ?? 0) > 0 && (
                                <span className="shrink-0 tabular-nums text-caption text-warning-ink">⭐ {task.points}</span>
                            )}
                        </span>
                        {(task.assigned_to_members || []).length > 0 && (
                            <span className="flex flex-wrap items-center gap-1 pl-8">
                                {(task.assigned_to_members || []).map((m) => (
                                    <span
                                        key={m.id}
                                        className="inline-flex min-h-[26px] items-center rounded-pill border border-transparent px-2 py-0.5 text-micro font-semibold"
                                        style={softLabelStyle(m.color || '#64748B', isDark)}
                                    >
                                        {firstName(m.name)}
                                    </span>
                                ))}
                            </span>
                        )}
                    </button>
                </li>
            );

            const doneTaskRows = doneTasks.map((d) => (
                <li key={`done-${d.id}`} className="flex items-center gap-3 rounded-input bg-success/10 px-3 py-2.5 text-success-ink">
                    <Check className="h-5 w-5 shrink-0" />
                    <span className="min-w-0 flex-1 truncate line-through">{d.title}</span>
                    <button
                        type="button"
                        onClick={() => undoTask(d.id)}
                        className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-input px-2.5 py-1.5 text-caption font-medium underline-offset-2"
                    >
                        <Undo2 className="h-4 w-4" /> {t('kiosk:undo')}
                    </button>
                </li>
            ));

            {/* Planning d'un jour donné (multi-membres via planningMembers).
                Lot V: bandeau vacances/férié du jour concret en tête de section
                (texte seul, pas de fond — écran e-ink). */}
            const planningSection = (entries: PlanningEntry[], titleKey: string, date: string) => (
                <section className={panelClass}>
                    <h2 className="mb-4 flex items-center gap-2.5 font-serif text-h2">
                        <Users className="h-6 w-6 text-primary" /> {t(titleKey)}
                    </h2>
                    <HolidayBanner
                        date={date}
                        publicHolidays={publicHolidays}
                        schoolHolidays={schoolHolidays}
                        className="mb-4"
                    />
                    {entries.length === 0 ? (
                        <p className="py-4 text-center text-body text-muted-foreground">{t('kiosk:empty.whereabouts')}</p>
                    ) : (
                        <ul className="space-y-2.5">
                            {entries.map((p) => (
                                <li key={p.id} className="flex items-start gap-3">
                                    <span className="mt-1.5 h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: planningMembers(p)[0]?.color }} />
                                    <div className="min-w-0 flex-1">
                                        <span className="block truncate font-medium">{p.title}</span>
                                        {/* Tous les membres de l'horaire, pastille + prénom
                                            à la couleur de chacun, avec wrap. */}
                                        <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                                            {planningMembers(p).map((m) => (
                                                <span key={m.id} className="inline-flex items-center gap-1.5 text-caption">
                                                    <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: m.color }} />
                                                    {firstName(m.name)}
                                                </span>
                                            ))}
                                        </span>
                                    </div>
                                    <span className="shrink-0 tabular-nums text-muted-foreground">{formatTime(p.start_time)}–{formatTime(p.end_time)}</span>
                                </li>
                            ))}
                        </ul>
                    )}
                </section>
            );

            const sectionViews: Record<KioskSectionKey, React.ReactNode> = {
                // K3: titre dynamique selon la portée (aujourd'hui / semaine / mois)
                appointments: (
                    <section className={cn(panelClass, 'lg:p-6')}>
                        <h2 className="mb-4 flex items-center gap-3 font-serif text-h1">
                            <Calendar className="h-7 w-7 text-primary" /> {t(`kiosk:scheduleScope.${apptScope}`)}
                        </h2>
                        {/* Lot V: bandeau vacances/férié du jour (texte seul, pas de fond). */}
                        <HolidayBanner
                            date={todayYmd}
                            publicHolidays={publicHolidays}
                            schoolHolidays={schoolHolidays}
                            className="mb-4"
                        />
                        {appointmentGroups ? (
                            // Portée semaine/mois : CHAQUE jour naïf de la portée,
                            // jours vides inclus (holidays:emptyDay explicite).
                            <div className="space-y-5">
                                {appointmentGroups.map((g) => (
                                    <div key={g.date}>
                                        <h3 className="mb-2 text-caption font-semibold uppercase tracking-wide text-muted-foreground capitalize">
                                            {dayHeader(g.date)}
                                        </h3>
                                        {/* Lot V: pastilles vacances/férié sous l'en-tête du jour. */}
                                        <HolidayDayBadges
                                            date={g.date}
                                            publicHolidays={publicHolidays}
                                            schoolHolidays={schoolHolidays}
                                            showNames={false}
                                            className="mb-2"
                                        />
                                        {g.items.length === 0 ? (
                                            <p className="py-2 text-body text-muted-foreground">
                                                {g.date === todayYmd ? t('holidays:emptyDay') : t('holidays:emptyDayFuture')}
                                            </p>
                                        ) : (
                                            <div className="divide-y divide-border">
                                                {g.items.map((item) => appointmentRow(item.appointment, item.presence))}
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>
                        ) : sortedAppointments.length === 0 ? (
                            <p className="py-10 text-center text-h2 text-muted-foreground">{t('kiosk:empty.appointments')}</p>
                        ) : (
                            <div className="divide-y divide-border">{sortedAppointments.map((a) => appointmentRow(a))}</div>
                        )}
                    </section>
                ),
                tasks: (
                    <section className={panelClass}>
                        <h2 className="mb-3 flex items-center gap-2.5 font-serif text-h2">
                            <CheckSquare className="h-6 w-6 text-primary" /> {t(`kiosk:tasksScope.${taskScope}`)}
                        </h2>
                        {pendingTasks.length === 0 && doneTasks.length === 0 ? (
                            <p className="py-4 text-center text-body text-muted-foreground">{t('kiosk:empty.tasks')}</p>
                        ) : taskGroups ? (
                            // Portée semaine/mois : « En retard » d'abord, puis par jour d'échéance.
                            <div className="space-y-4">
                                {doneTaskRows.length > 0 && <ul className="space-y-1">{doneTaskRows}</ul>}
                                {taskGroups.overdue.length > 0 && (
                                    <div>
                                        <h3 className="mb-2 text-caption font-semibold uppercase tracking-wide text-danger-ink">
                                            {t('kiosk:overdue')}
                                        </h3>
                                        <ul className="space-y-1">{taskGroups.overdue.map(taskRow)}</ul>
                                    </div>
                                )}
                                {taskGroups.byDay.map((g) => (
                                    <div key={g.date}>
                                        <h3 className="mb-2 text-caption font-semibold uppercase tracking-wide text-muted-foreground capitalize">
                                            {dayHeader(g.date)}
                                        </h3>
                                        <ul className="space-y-1">{g.items.map(taskRow)}</ul>
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <ul className="space-y-1">
                                {doneTaskRows}
                                {pendingTasks.map(taskRow)}
                            </ul>
                        )}
                    </section>
                ),
                meals: (
                    <section className={panelClass}>
                        <h2 className="mb-4 flex items-center gap-2.5 font-serif text-h2">
                            <UtensilsCrossed className="h-6 w-6 text-primary" /> {t('kiosk:meals')}
                        </h2>
                        {todayMeals.length === 0 ? (
                            <p className="py-4 text-center text-body text-muted-foreground">{t('kiosk:empty.meals')}</p>
                        ) : (
                            <ul className="space-y-2.5">
                                {todayMeals.map((m) => (
                                    <li key={m.id} className="flex items-baseline justify-between gap-3">
                                        <span className="text-caption uppercase tracking-wide text-muted-foreground">{mealLabel(m.meal_type)}</span>
                                        <span className="min-w-0 flex-1 truncate text-right text-body font-medium">{m.recipe?.name || m.custom_meal}</span>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </section>
                ),
                planning: planningSection(todayPlanning, 'kiosk:whereabouts', todayYmd),
                planningTomorrow: planningSection(tomorrowPlanning, 'kiosk:whereaboutsTomorrow', tomorrowYmd),
                shopping: (
                    <section className={panelClass}>
                        <h2 className="mb-3 flex items-center gap-2.5 font-serif text-h2">
                            <ShoppingCart className="h-6 w-6 text-primary" /> {t('kiosk:shopping')}
                        </h2>
                        {pendingShopping.length === 0 && doneShopping.length === 0 ? (
                            <p className="py-4 text-center text-body text-muted-foreground">{t('kiosk:empty.shopping')}</p>
                        ) : (
                            <ul className="space-y-1">
                                {doneShopping.map((d) => (
                                    <li key={`done-${d.id}`} className="flex items-center gap-3 rounded-input bg-success/10 px-3 py-2.5 text-success-ink">
                                        <Check className="h-5 w-5 shrink-0" />
                                        <span className="min-w-0 flex-1 truncate line-through">{d.name}</span>
                                        <button
                                            type="button"
                                            onClick={() => undoShoppingItem(d.id)}
                                            className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-input px-2.5 py-1.5 text-caption font-medium underline-offset-2"
                                        >
                                            <Undo2 className="h-4 w-4" /> {t('kiosk:undo')}
                                        </button>
                                    </li>
                                ))}
                                {pendingShopping.map((item) => (
                                    <li key={item.id}>
                                        <button
                                            type="button"
                                            onClick={() => checkShoppingItem(item)}
                                            className="flex min-h-11 w-full items-center gap-3 rounded-input px-3 py-2.5 text-left active:bg-surface-2"
                                        >
                                            <span className="h-5 w-5 shrink-0 rounded-[6px] border-2 border-muted-foreground/50" />
                                            <span className="min-w-0 flex-1 truncate">{item.name}</span>
                                            {item.quantity ? (
                                                <span className="shrink-0 tabular-nums text-caption text-muted-foreground">
                                                    {item.quantity}{item.unit ? ` ${item.unit}` : ''}
                                                </span>
                                            ) : null}
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </section>
                ),
                notes: (visibleNotes.length > 0 || dismissedNotes.length > 0) && (
                    <section className={panelClass}>
                        <h2 className="mb-4 flex items-center gap-3 font-serif text-h1">
                            <StickyNote className="h-7 w-7 text-primary" /> {t('notes:title')}
                        </h2>
                        {dismissedNotes.map((d) => (
                            <div key={`done-${d.id}`} className="mb-3 flex items-center gap-3 rounded-input bg-success/10 px-3 py-2.5 text-success-ink">
                                <Check className="h-5 w-5 shrink-0" />
                                <span className="min-w-0 flex-1 truncate line-through">{d.content}</span>
                                <button
                                    type="button"
                                    onClick={() => undoNote(d.id)}
                                    className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-input px-2.5 py-1.5 text-caption font-medium underline-offset-2"
                                >
                                    <Undo2 className="h-4 w-4" /> {t('kiosk:undo')}
                                </button>
                            </div>
                        ))}
                        <FamilyNotes notes={visibleNotes} variant="kiosk" onDismiss={dismissNote} />
                    </section>
                ),
            };

    return (
        <div className="relative min-h-screen bg-background text-foreground">
            {/* Immich photo background (dimmed, behind everything) — K2: solid
                overlay, no gradient (e-ink ghosts on animated/gradient layers) */}
            {photoActive && (
                <div className="fixed inset-0 z-0" aria-hidden="true">
                    {photos.map((p) => <PhotoLayer key={p.id} url={p.url} />)}
                    <div className="absolute inset-0 bg-black/50" />
                </div>
            )}

            <div className="relative z-10">
            {/* Top bar — K2: very large date + clock, readable from 1-2 m */}
            <header className="flex flex-wrap items-end justify-between gap-4 px-6 pt-4 lg:px-10 lg:pt-6">
                <div>
                    <div className={cn(
                        'font-serif text-[clamp(2.5rem,7vw,5rem)] font-bold leading-none tracking-tight tabular-nums',
                        photoActive && 'text-white'
                    )}>
                        {clock}
                    </div>
                    <p className={cn(
                        'mt-1.5 text-[clamp(1rem,2vw,1.5rem)] capitalize tabular-nums',
                        photoActive ? 'text-white/90' : 'text-muted-foreground'
                    )}>
                        {dateLabel} · {weekLabel}
                    </p>
                </div>

                {/* Weather — only when a location is configured and the API answered */}
                {weather && settings.location && (
                    <div className={cn(panelClass, 'hidden items-center gap-4 px-5 py-3 sm:flex')}>
                        {weatherIcon(weather.code, weather.isDay, 'h-10 w-10 shrink-0 text-primary')}
                        <div>
                            <div className="font-serif text-[clamp(1.6rem,3vw,2.4rem)] font-bold leading-none tabular-nums">
                                {inUnit(weather.temp, settings.temperatureUnit)}°
                            </div>
                            <p className="mt-1 whitespace-nowrap text-caption tabular-nums text-muted-foreground">
                                {settings.location.name} · ↑ {inUnit(weather.max, settings.temperatureUnit)}° ↓ {inUnit(weather.min, settings.temperatureUnit)}°
                            </p>
                        </div>
                        {weather.hours.length > 0 && (
                            <div className={cn('hidden items-center gap-4 border-l pl-4 xl:flex', photoActive ? 'border-white/10' : 'border-border')}>
                                {weather.hours.map((h) => (
                                    <div key={h.time} className="flex flex-col items-center gap-1">
                                        <span className="whitespace-nowrap text-micro tabular-nums text-muted-foreground">
                                            {new Intl.DateTimeFormat(intlLocale(), { hour: 'numeric' }).format(new Date(h.time))}
                                        </span>
                                        {weatherIcon(h.code, true, 'h-4 w-4 text-muted-foreground')}
                                        <span className="text-caption tabular-nums">{inUnit(h.temp, settings.temperatureUnit)}°</span>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                )}

                <div className="flex items-center gap-2">
                    <img src={`${import.meta.env.BASE_URL}OpenFamily.png`} alt="OpenFamily" className="hidden h-10 w-10 object-contain sm:block" />
                    <button
                        type="button"
                        ref={settingsButtonRef}
                        onClick={() => setSettingsOpen(true)}
                        aria-label={t('kiosk:displaySettings.open')}
                        className={topButtonClass}
                    >
                        <SettingsIcon className="h-5 w-5" />
                    </button>
                    <button
                        type="button"
                        onClick={toggleFullscreen}
                        aria-label={isFullscreen ? t('kiosk:exitFullscreen') : t('kiosk:fullscreen')}
                        className={topButtonClass}
                    >
                        {isFullscreen ? <Minimize2 className="h-5 w-5" /> : <Maximize2 className="h-5 w-5" />}
                    </button>
                    <Link
                        to="/"
                        aria-label={t('kiosk:exit')}
                        className={topButtonClass}
                    >
                        <X className="h-5 w-5" />
                    </Link>
                </div>
            </header>

            {holidayState.error ? (
                <p role="alert" className="mx-6 mt-4 rounded-input border border-danger/30 bg-card px-4 py-3 text-caption text-danger-ink lg:mx-10">
                    {t('holidays:error')}
                </p>
            ) : null}

            <main className={cn(
                'grid grid-cols-1 gap-4 px-6 pb-6 pt-4 lg:px-10',
                restKeys.length > 0 ? 'lg:grid-cols-[3fr_2fr] lg:gap-5' : ''
            )}>
                {/* This chrome-less page has no Layout h1. Keep its own
                    level-one heading inside the main landmark (axe region);
                    sr-only preserves the visual clock/section hierarchy. */}
                <h1 className="sr-only">{t('kiosk:settings.title')}</h1>
                {wideKey && sectionViews[wideKey]}
                {restKeys.length > 0 && (
                    <div className="flex flex-col gap-4 lg:gap-5">
                        {restKeys.map((k) => <React.Fragment key={k}>{sectionViews[k]}</React.Fragment>)}
                    </div>
                )}
            </main>

            {/* T4: marqueur de fraîcheur, dérivé du dernier contact réussi
                (WS/poll). Discret tant que c'est frais ; passé ~5 min sans
                contact, plus visible pour qu'un écran figé ne puisse pas être
                pris pour des données vides. Le texte porte le sens (pas la
                couleur seule). */}
            <footer className="px-6 pb-5 lg:px-10">
                {freshness.state !== 'unknown' && (
                    <p
                        className={cn(
                            'text-right tabular-nums',
                            freshness.state === 'stale'
                                ? cn('text-body font-semibold', photoActive ? 'text-amber-300' : 'text-warning-ink')
                                : cn('text-caption', photoActive ? 'text-white/70' : 'text-muted-foreground')
                        )}
                    >
                        {freshness.state === 'stale'
                            ? t('kiosk:freshness.stale', { minutes: freshness.minutes })
                            : freshness.minutes < 1
                                ? t('kiosk:freshness.justNow')
                                : t('kiosk:freshness.fresh', { minutes: freshness.minutes })}
                    </p>
                )}
            </footer>

            </div>

            {/* Settings overlay (per-device) */}
            {settingsOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
                    <div className="absolute inset-0 bg-black/60" />
                    <div
                        ref={settingsPanelRef}
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="kiosk-settings-title"
                        tabIndex={-1}
                        className="relative max-h-full w-full max-w-md overflow-y-auto rounded-card border border-border bg-card p-6 shadow-lg"
                        onKeyDown={(e) => {
                            // Tab trap (APG modal dialog): Tab wraps around the panel's real Tab
                            // stops (lib/tabbable — inert/disabled/tabindex<0 excluded, radio groups
                            // count once), so focus never leaves the dialog while it is open.
                            if (e.key !== 'Tab') return;
                            const panel = settingsPanelRef.current;
                            if (!panel) return;
                            const stops = tabbableElements(panel);
                            if (stops.length === 0) { e.preventDefault(); panel.focus(); return; }
                            const first = stops[0];
                            const last = stops[stops.length - 1];
                            const active = document.activeElement as HTMLElement | null;
                            if (e.shiftKey) {
                                if (active === first || active === panel || !panel.contains(active)) {
                                    e.preventDefault();
                                    last.focus();
                                }
                            } else if (active === last || !panel.contains(active)) {
                                e.preventDefault();
                                first.focus();
                            }
                        }}
                    >
                        <div className="mb-5 flex items-center justify-between gap-3">
                            <h2 id="kiosk-settings-title" className="font-serif text-h2">{t('kiosk:displaySettings.title')}</h2>
                            <button
                                type="button"
                                onClick={() => setSettingsOpen(false)}
                                aria-label={t('kiosk:displaySettings.close')}
                                className="flex min-h-11 min-w-11 items-center justify-center rounded-input text-muted-foreground active:bg-surface-2"
                            >
                                <X className="h-5 w-5" />
                            </button>
                        </div>

                        {/* K2/K3: which sections the display shows, in which order,
                            and the scope of the two scopeable ones (per device + account) */}
                        <div className="space-y-1">
                            <p className="text-caption font-medium">{t('kiosk:sections.title')}</p>
                            <p className="mb-2 text-micro text-muted-foreground">{t('kiosk:sections.hint')}</p>
                            {(() => {
                                // Flèches actives sur les sections affichées ; les bords sont
                                // désactivés par rapport à la sous-suite des sections actives.
                                const activeKeys = kioskCfg.order.filter((k) => kioskCfg.sections[k]);
                                return kioskCfg.order.map((key) => {
                                    const label = t(`kiosk:sections.${key}`);
                                    const on = kioskCfg.sections[key];
                                    const pos = activeKeys.indexOf(key);
                                    const scopeable = key === 'appointments' || key === 'tasks';
                                    return (
                                        /* Fix round 2: [↑] [↓] [titre + switch] sur UNE ligne,
                                           sélecteur de portée sur sa propre rangée dessous —
                                           zéro chevauchement à toute largeur. */
                                        <div key={key} className="py-2">
                                            <div className="flex items-center gap-2">
                                                {/* K3: réordonnancement par flèches ↑↓ (≥ 44 px, pattern
                                                    Listes), sections actives seulement, pas de drag&drop. */}
                                                {on && (
                                                    <>
                                                        <button
                                                            type="button"
                                                            aria-label={t('kiosk:sections.moveUp', { text: label })}
                                                            title={t('kiosk:sections.moveUp', { text: label })}
                                                            disabled={pos <= 0}
                                                            onClick={() => setKioskCfg((c) => ({ ...c, order: moveSection(c.order, key, 'up') }))}
                                                            className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-30"
                                                        >
                                                            <ChevronUp className="h-4 w-4" />
                                                        </button>
                                                        <button
                                                            type="button"
                                                            aria-label={t('kiosk:sections.moveDown', { text: label })}
                                                            title={t('kiosk:sections.moveDown', { text: label })}
                                                            disabled={pos < 0 || pos >= activeKeys.length - 1}
                                                            onClick={() => setKioskCfg((c) => ({ ...c, order: moveSection(c.order, key, 'down') }))}
                                                            className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-30"
                                                        >
                                                            <ChevronDown className="h-4 w-4" />
                                                        </button>
                                                    </>
                                                )}
                                                <span className="min-w-0 flex-1 truncate text-body">{label}</span>
                                                <SettingsSwitch
                                                    checked={on}
                                                    label={label}
                                                    onChange={() => setKioskCfg((c) => ({ ...c, sections: { ...c.sections, [key]: !on } }))}
                                                />
                                            </div>
                                            {/* K3: portée de la section (rdv / tâches) — rangée
                                                dédiée sous le titre, jamais à côté des flèches. */}
                                            {scopeable && on && (
                                                <div
                                                    role="group"
                                                    aria-label={t('kiosk:scope.label', { section: label })}
                                                    className="mt-2 flex flex-wrap items-center gap-1 rounded-input border border-border p-0.5"
                                                >
                                                    {KIOSK_SCOPES.map((sc) => (
                                                        <button
                                                            key={sc}
                                                            type="button"
                                                            aria-pressed={kioskCfg.scopes[key] === sc}
                                                            onClick={() => setKioskCfg((c) => ({ ...c, scopes: { ...c.scopes, [key]: sc } }))}
                                                            className={cn(
                                                                'min-h-11 flex-1 whitespace-nowrap rounded px-3 py-1.5 text-caption font-medium',
                                                                kioskCfg.scopes[key] === sc
                                                                    ? 'bg-primary-soft text-primary-ink'
                                                                    : 'text-muted-foreground active:bg-surface-2'
                                                            )}
                                                        >
                                                            {t(`kiosk:scope.${sc}`)}
                                                        </button>
                                                    ))}
                                                </div>
                                            )}
                                        </div>
                                    );
                                });
                            })()}
                        </div>

                        {/* T4: filtre global membres — UNIQUEMENT ici dans les
                            réglages, aucune puce sur l'affichage. Un
                            interrupteur par membre ; sélection vide = tout
                            afficher. Rdv, tâches et planning filtrés ;
                            horloge/repas/courses/notes jamais. */}
                        {familyMembers.length > 0 && (
                            <div className="mt-6 space-y-1">
                                <p className="text-caption font-medium">{t('kiosk:members.title')}</p>
                                <p className="mb-2 text-micro text-muted-foreground">{t('kiosk:members.hint')}</p>
                                <ul className="space-y-1">
                                    {familyMembers.map((m) => {
                                        const on = kioskCfg.members.includes(m.id);
                                        return (
                                            <li key={m.id}>
                                                {/* The whole 44 px row is the switch: the visual
                                                    track stays compact without shrinking the tap
                                                    target. Color is always redundant with the name. */}
                                                <button
                                                    type="button"
                                                    role="switch"
                                                    aria-checked={on}
                                                    aria-label={t('kiosk:members.toggle', { name: m.name })}
                                                    onClick={() => setKioskCfg((c) => ({ ...c, members: toggleMember(c.members, m.id) }))}
                                                    className="flex min-h-11 w-full items-center gap-3 rounded-input px-2 text-left active:bg-surface-2"
                                                >
                                                    <span
                                                        className="h-4 w-4 shrink-0 rounded-full"
                                                        style={{ backgroundColor: m.color }}
                                                        aria-hidden="true"
                                                    />
                                                    <span className="min-w-0 flex-1 truncate text-body">{m.name}</span>
                                                    <span
                                                        className={cn(
                                                            'relative h-7 w-12 shrink-0 rounded-full',
                                                            on ? 'bg-primary-action' : 'border border-border bg-surface-2'
                                                        )}
                                                        aria-hidden="true"
                                                    >
                                                        <span
                                                            className={cn(
                                                                'absolute top-1 h-5 w-5 rounded-full bg-white shadow',
                                                                on ? 'left-6' : 'left-1'
                                                            )}
                                                        />
                                                    </span>
                                                </button>
                                            </li>
                                        );
                                    })}
                                </ul>
                            </div>
                        )}

                        {/* Weather location */}
                        <div className="mt-6 space-y-2">
                            <p className="text-caption font-medium">{t('kiosk:displaySettings.location')}</p>
                            {settings.location ? (
                                <div className="flex items-center justify-between gap-3 rounded-input border border-border bg-surface-2 px-3 py-2.5">
                                    <span className="inline-flex min-w-0 items-center gap-2">
                                        <MapPin className="h-4 w-4 shrink-0 text-primary" />
                                        <span className="truncate font-medium">{settings.location.name}</span>
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => setSettings((s) => ({ ...s, location: null }))}
                                        className="inline-flex min-h-11 shrink-0 items-center rounded-input px-2 py-1 text-caption text-muted-foreground underline-offset-2 active:underline"
                                    >
                                        {t('kiosk:displaySettings.change')}
                                    </button>
                                </div>
                            ) : (
                                <>
                                    <div className="relative">
                                        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                                        <input
                                            value={citySearch}
                                            onChange={(e) => setCitySearch(e.target.value)}
                                            placeholder={t('kiosk:displaySettings.searchPlaceholder')}
                                            className="w-full rounded-input border border-border bg-background py-2.5 pl-9 pr-3 text-body outline-none focus:border-border-strong"
                                        />
                                    </div>
                                    {citySearch.trim().length >= 2 && !searchingCity && (
                                        cityResults.length === 0 ? (
                                            <p className="px-1 text-caption text-muted-foreground">{t('kiosk:displaySettings.noResults')}</p>
                                        ) : (
                                            <div className="divide-y divide-border overflow-hidden rounded-input border border-border">
                                                {cityResults.map((r) => (
                                                    <button
                                                        key={r.id}
                                                        type="button"
                                                        onClick={() => {
                                                            setSettings((s) => ({ ...s, location: { name: r.name, lat: r.latitude, lon: r.longitude } }));
                                                            setCitySearch('');
                                                            setCityResults([]);
                                                        }}
                                                        className="flex w-full items-baseline gap-2 px-3 py-2.5 text-left active:bg-surface-2"
                                                    >
                                                        <span className="font-medium">{r.name}</span>
                                                        <span className="min-w-0 flex-1 truncate text-caption text-muted-foreground">
                                                            {[r.admin1, r.country].filter(Boolean).join(', ')}
                                                        </span>
                                                    </button>
                                                ))}
                                            </div>
                                        )
                                    )}
                                    <p className="text-caption text-muted-foreground">{t('kiosk:displaySettings.noLocation')}</p>
                                </>
                            )}
                        </div>

                        {/* Temperature unit */}
                        <div className="mt-6 flex items-center justify-between gap-4">
                            <p className="text-caption font-medium">{t('kiosk:displaySettings.temperatureUnit')}</p>
                            <div
                                role="group"
                                aria-label={t('kiosk:displaySettings.temperatureUnit')}
                                className="flex shrink-0 items-center gap-1 rounded-input border border-border p-0.5"
                            >
                                {(['celsius', 'fahrenheit'] as const).map((unit) => (
                                    <button
                                        key={unit}
                                        type="button"
                                        aria-pressed={settings.temperatureUnit === unit}
                                        onClick={() => setSettings((s) => ({ ...s, temperatureUnit: unit }))}
                                        className={cn(
                                            'min-h-11 min-w-[3rem] rounded px-3 py-2 text-body ',
                                            settings.temperatureUnit === unit
                                                ? 'bg-primary-soft font-medium text-primary-ink'
                                                : 'text-muted-foreground active:bg-surface-2'
                                        )}
                                    >
                                        {unit === 'celsius' ? '°C' : '°F'}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {/* Photo background toggle */}
                        <div className="mt-6 flex items-start justify-between gap-4">
                            <div>
                                <p className="text-caption font-medium">{t('kiosk:displaySettings.photoBackground')}</p>
                                <p className="mt-0.5 text-micro text-muted-foreground">{t('kiosk:displaySettings.photoBackgroundHint')}</p>
                            </div>
                            <SettingsSwitch
                                checked={settings.photoBackground}
                                label={t('kiosk:displaySettings.photoBackground')}
                                onChange={() => setSettings((s) => ({ ...s, photoBackground: !s.photoBackground }))}
                            />
                        </div>

                        {/* Screensaver: when it starts, and what it shows */}
                        <div className="mt-6">
                            <p className="text-caption font-medium">{t('kiosk:displaySettings.screensaver')}</p>
                            <p className="mt-0.5 text-micro text-muted-foreground">{t('kiosk:displaySettings.screensaverHint')}</p>
                            <div
                                role="group"
                                aria-label={t('kiosk:displaySettings.screensaver')}
                                className="mt-3 flex flex-wrap items-center gap-1 rounded-input border border-border p-0.5"
                            >
                                {SCREENSAVER_DELAYS.map((minutes) => (
                                    <button
                                        key={minutes}
                                        type="button"
                                        aria-pressed={settings.screensaverMinutes === minutes}
                                        onClick={() => setSettings((s) => ({ ...s, screensaverMinutes: minutes }))}
                                        className={cn(
                                            'min-h-11 flex-1 whitespace-nowrap rounded px-2 py-2 text-body ',
                                            settings.screensaverMinutes === minutes
                                                ? 'bg-primary-soft font-medium text-primary-ink'
                                                : 'text-muted-foreground active:bg-surface-2'
                                        )}
                                    >
                                        {minutes === 0
                                            ? t('kiosk:displaySettings.screensaverOff')
                                            : t('kiosk:displaySettings.screensaverMinutes', { minutes })}
                                    </button>
                                ))}
                            </div>
                            {settings.screensaverMinutes > 0 && (
                                <>
                                    <div
                                        role="group"
                                        aria-label={t('kiosk:displaySettings.screensaverStyle')}
                                        className="mt-2 flex items-center gap-1 rounded-input border border-border p-0.5"
                                    >
                                        {(['photos', 'clock'] as const).map((style) => (
                                            <button
                                                key={style}
                                                type="button"
                                                aria-pressed={settings.screensaverStyle === style}
                                                onClick={() => setSettings((s) => ({ ...s, screensaverStyle: style }))}
                                                className={cn(
                                                    'min-h-11 flex-1 rounded px-3 py-2 text-body ',
                                                    settings.screensaverStyle === style
                                                        ? 'bg-primary-soft font-medium text-primary-ink'
                                                        : 'text-muted-foreground active:bg-surface-2'
                                                )}
                                            >
                                                {style === 'photos'
                                                    ? t('kiosk:displaySettings.screensaverPhotos')
                                                    : t('kiosk:displaySettings.screensaverClock')}
                                            </button>
                                        ))}
                                    </div>
                                    <p className="mt-2 text-micro text-muted-foreground">{t('kiosk:displaySettings.screensaverStyleHint')}</p>
                                </>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {idle && <KioskScreensaver style={settings.screensaverStyle} onWake={() => setIdle(false)} />}
        </div>
    );
};

export default Kiosk;
