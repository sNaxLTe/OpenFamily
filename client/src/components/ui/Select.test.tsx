import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Select } from './Select';

// The project Select wraps a Radix trigger that renders as <button role="combobox">`.
// These tests lock in that the naming/description props are forwarded from the
// wrapper to the Radix trigger button and that the selected label is present on
// the very first render (Radix otherwise portals it only after content mount).
// They render server-side (node env), without a DOM.

const OPTIONS = [
    { value: 'all', label: 'Toutes' },
    { value: 'pending', label: 'En cours' },
];

type SelectProps = React.ComponentProps<typeof Select>;

const renderTriggerTag = (props: Partial<SelectProps> = {}): string => {
    const html = renderToStaticMarkup(
        <Select value="all" onValueChange={() => {}} options={OPTIONS} {...props} />
    );
    const match = html.match(/<button[^>]*role="combobox"[^>]*>/);
    if (!match) {
        throw new Error(`No combobox trigger rendered in: ${html}`);
    }
    return match[0];
};

describe('Select trigger accessible-name forwarding', () => {
    it('forwards aria-label to the combobox trigger', () => {
        expect(renderTriggerTag({ 'aria-label': 'Filtrer par statut' })).toContain('aria-label="Filtrer par statut"');
    });

    it('forwards aria-labelledby to the combobox trigger', () => {
        expect(renderTriggerTag({ 'aria-labelledby': 'status-label' })).toContain('aria-labelledby="status-label"');
    });

    it('forwards aria-describedby to the combobox trigger', () => {
        expect(renderTriggerTag({ 'aria-describedby': 'status-hint' })).toContain('aria-describedby="status-hint"');
    });

    it('forwards id to the combobox trigger', () => {
        expect(renderTriggerTag({ id: 'status-select' })).toContain('id="status-select"');
    });

    it('uses the label prop as the aria-label when aria-label is absent', () => {
        expect(renderTriggerTag({ label: 'Statut' })).toContain('aria-label="Statut"');
    });

    it('lets aria-label win over the label prop', () => {
        const tag = renderTriggerTag({ label: 'Statut', 'aria-label': 'Filtrer par statut' });
        expect(tag).toContain('aria-label="Filtrer par statut"');
        expect(tag).not.toContain('aria-label="Statut"');
    });

    it('still renders the combobox trigger with its class and no naming attr when none is passed (backward compatibility)', () => {
        const tag = renderTriggerTag({ className: 'min-h-11 w-28' });
        expect(tag).toContain('role="combobox"');
        expect(tag).toContain('min-h-11 w-28');
        expect(tag).not.toContain('aria-label');
        expect(tag).not.toContain('aria-labelledby');
        expect(tag).not.toContain('aria-describedby');
    });
});

describe('Select value on the first render', () => {
    it('renders the selected option label immediately, without waiting for the listbox', () => {
        const html = renderToStaticMarkup(<Select value="pending" onValueChange={() => {}} options={OPTIONS} />);
        expect(html).toContain('<span style="pointer-events:none">En cours</span>');
    });

    it('renders the placeholder immediately when the empty value has no option', () => {
        const html = renderToStaticMarkup(
            <Select value="" onValueChange={() => {}} options={OPTIONS} placeholder="Choisir" />,
        );
        expect(html).toContain('<span style="pointer-events:none">Choisir</span>');
    });

    it('renders the label of an explicit empty-value option instead of the placeholder', () => {
        const html = renderToStaticMarkup(
            <Select
                value=""
                onValueChange={() => {}}
                options={[{ value: '', label: 'Toutes' }, ...OPTIONS]}
                placeholder="Choisir"
            />,
        );
        expect(html).toContain('<span style="pointer-events:none">Toutes</span>');
        expect(html).not.toContain('>Choisir</span>');
    });
});
