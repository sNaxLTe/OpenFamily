import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// react-i18next keeps its real exports (i18n/index.ts, pulled in through
// lib/utils, needs initReactI18next); only useTranslation is stubbed so the
// assertions see the translation KEYS deterministically.
vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-i18next')>();
    return {
        ...actual,
        useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
    };
});

import { DatePicker } from './DatePicker';

const timeInputTag = (html: string): string => html.match(/<input[^>]*type="time"[^>]*>/)?.[0] ?? '';

describe('DatePicker datetime-local branch', () => {
    it('names the time input with an i18n aria-label (the visible label only targets the date input)', () => {
        const html = renderToStaticMarkup(
            <DatePicker value="2026-12-02T14:30" onChange={() => {}} label="Start" type="datetime-local" />,
        );
        // The visible label still points at the date input…
        expect(html).toContain('for="start"');
        expect(html.match(/<input[^>]*type="date"[^>]*>/)?.[0]).toContain('id="start"');
        // …and the time input carries its own accessible name, prefixed with
        // the field label so several pickers stay distinguishable.
        expect(timeInputTag(html)).toContain('aria-label="Start — labels.time"');
    });

    it('falls back to the plain time label when no field label is provided', () => {
        const html = renderToStaticMarkup(
            <DatePicker value="2026-12-02T14:30" onChange={() => {}} type="datetime-local" />,
        );
        expect(timeInputTag(html)).toContain('aria-label="labels.time"');
    });

    it('leaves the single-input branches untouched (no extra aria-label)', () => {
        const html = renderToStaticMarkup(<DatePicker value="2026-12-02" onChange={() => {}} label="Due" />);
        expect(html).toContain('for="due"');
        expect(html).not.toContain('aria-label');
    });
});
