import { describe, expect, it } from 'vitest';
import { tabbableElements } from './tabbable';

// Unit tests for the Tab-order emulation used by the portaled store menu
// (ShoppingList) and the kiosk settings dialog trap. The node test
// environment has no DOM, so minimal fake elements implement exactly the
// members the helper reads: closest('[inert]'), hasAttribute('disabled'),
// tabIndex, getClientRects(), tagName, the radio input fields — and
// getComputedStyle is stubbed below so the visibility filter can be tested
// (the stub returns each fake's simulated COMPUTED visibility, which is how
// inheritance from a hidden subtree already appears to the helper).
// Run from the repo root: npx vitest run client/src/lib/tabbable.test.ts

(globalThis as { getComputedStyle?: unknown }).getComputedStyle = (el: HTMLElement) =>
    ({ visibility: (el as unknown as { __vis?: string }).__vis ?? 'visible' }) as CSSStyleDeclaration;

interface FakeOpts {
    tagName?: string;
    tabIndex?: number;
    disabled?: boolean;
    /** This element (or an ancestor) sits in an inert subtree. */
    inert?: boolean;
    /** display:none — no client rects. */
    hidden?: boolean;
    /** Simulated computed visibility ('hidden' also simulates inheritance). */
    vis?: string;
    type?: string;
    name?: string;
    checked?: boolean;
    form?: object | null;
    id?: string;
}

const makeEl = (opts: FakeOpts = {}): HTMLElement =>
    ({
        tagName: (opts.tagName ?? 'BUTTON').toUpperCase(),
        tabIndex: opts.tabIndex ?? 0,
        hasAttribute: (attr: string) => (attr === 'disabled' ? Boolean(opts.disabled) : false),
        closest: (selector: string) => (selector === '[inert]' && opts.inert ? {} : null),
        getClientRects: () => (opts.hidden ? [] : [{}]),
        __vis: opts.vis,
        type: opts.type,
        name: opts.name ?? '',
        checked: Boolean(opts.checked),
        form: opts.form ?? null,
        id: opts.id ?? '',
    }) as unknown as HTMLElement;

const rootOf = (els: HTMLElement[]): ParentNode =>
    ({ querySelectorAll: () => els }) as unknown as ParentNode;

const ids = (els: HTMLElement[]): string[] => els.map((el) => el.id);

describe('tabbableElements', () => {
    it('keeps DOM order and plain focusable elements', () => {
        const a = makeEl({ id: 'a' });
        const b = makeEl({ id: 'b', tagName: 'A' });
        const c = makeEl({ id: 'c', tagName: 'INPUT' });
        expect(ids(tabbableElements(rootOf([a, b, c])))).toEqual(['a', 'b', 'c']);
    });

    it('excludes every element of an inert subtree (closed quick-actions panel)', () => {
        // The Layout quick-actions panel stays rendered when closed (opacity-0,
        // client rects present) but is inert: its buttons must NOT be Tab stops.
        const before = makeEl({ id: 'before' });
        const panelButton1 = makeEl({ id: 'panel-1', inert: true });
        const panelButton2 = makeEl({ id: 'panel-2', inert: true, tagName: 'A' });
        const after = makeEl({ id: 'after' });
        expect(ids(tabbableElements(rootOf([before, panelButton1, panelButton2, after])))).toEqual(['before', 'after']);
    });

    it('skips the inert panel when looking for the next stop after a trigger', () => {
        // Reviewer scenario: Tab out of the portaled menu must land on the
        // real next control, not on a button of the closed inert panel that
        // sits between the trigger and that control in DOM order.
        const trigger = makeEl({ id: 'trigger' });
        const inertPanelButton = makeEl({ id: 'inert-panel-button', inert: true });
        const nextControl = makeEl({ id: 'next-control' });
        const candidates = tabbableElements(rootOf([trigger, inertPanelButton, nextControl]));
        const i = candidates.indexOf(trigger);
        expect(candidates[i + 1].id).toBe('next-control');
        expect(candidates[i - 1]?.id).toBeUndefined();
    });

    it('excludes tabindex=-1 (roving tabs, menuitems) and positive tabindex', () => {
        const zero = makeEl({ id: 'zero' });
        const roving = makeEl({ id: 'roving', tabIndex: -1 });
        const positive = makeEl({ id: 'positive', tabIndex: 2 });
        const alsoZero = makeEl({ id: 'also-zero', tabIndex: 0 });
        expect(ids(tabbableElements(rootOf([zero, roving, positive, alsoZero])))).toEqual(['zero', 'also-zero']);
    });

    it('excludes disabled controls and elements without client rects', () => {
        const disabled = makeEl({ id: 'disabled', disabled: true });
        const hidden = makeEl({ id: 'hidden', hidden: true });
        const visible = makeEl({ id: 'visible' });
        expect(ids(tabbableElements(rootOf([disabled, hidden, visible])))).toEqual(['visible']);
    });

    it('removes the excluded subtree (the portaled popover itself)', () => {
        const trigger = makeEl({ id: 'trigger' });
        const menuItem = makeEl({ id: 'menu-item' });
        const next = makeEl({ id: 'next' });
        const popover = { contains: (el: HTMLElement) => el === menuItem } as unknown as HTMLElement;
        expect(ids(tabbableElements(rootOf([trigger, menuItem, next]), popover))).toEqual(['trigger', 'next']);
    });

    it('gives a radio group a single stop: the first radio when none is checked', () => {
        const r1 = makeEl({ id: 'r1', tagName: 'INPUT', type: 'radio', name: 'scope' });
        const r2 = makeEl({ id: 'r2', tagName: 'INPUT', type: 'radio', name: 'scope' });
        const r3 = makeEl({ id: 'r3', tagName: 'INPUT', type: 'radio', name: 'scope' });
        const other = makeEl({ id: 'other' });
        expect(ids(tabbableElements(rootOf([r1, r2, r3, other])))).toEqual(['r1', 'other']);
    });

    it('gives a radio group a single stop: the checked radio', () => {
        const r1 = makeEl({ id: 'r1', tagName: 'INPUT', type: 'radio', name: 'scope' });
        const r2 = makeEl({ id: 'r2', tagName: 'INPUT', type: 'radio', name: 'scope', checked: true });
        const r3 = makeEl({ id: 'r3', tagName: 'INPUT', type: 'radio', name: 'scope' });
        expect(ids(tabbableElements(rootOf([r1, r2, r3])))).toEqual(['r2']);
    });

    it('treats same-name radios in different forms as separate groups', () => {
        const formA = {};
        const formB = {};
        const a1 = makeEl({ id: 'a1', tagName: 'INPUT', type: 'radio', name: 'scope', form: formA });
        const a2 = makeEl({ id: 'a2', tagName: 'INPUT', type: 'radio', name: 'scope', form: formA, checked: true });
        const b1 = makeEl({ id: 'b1', tagName: 'INPUT', type: 'radio', name: 'scope', form: formB });
        expect(ids(tabbableElements(rootOf([a1, a2, b1])))).toEqual(['a2', 'b1']);
    });

    it('still excludes a checked radio that sits in an inert subtree', () => {
        const live = makeEl({ id: 'live', tagName: 'INPUT', type: 'radio', name: 'scope' });
        const inertChecked = makeEl({ id: 'inert-checked', tagName: 'INPUT', type: 'radio', name: 'scope', checked: true, inert: true });
        expect(ids(tabbableElements(rootOf([live, inertChecked])))).toEqual(['live']);
    });

    it('excludes visibility:hidden elements (native Tab skips them too)', () => {
        const hiddenVis = makeEl({ id: 'hidden-vis', vis: 'hidden' });
        const visible = makeEl({ id: 'visible' });
        expect(ids(tabbableElements(rootOf([hiddenVis, visible])))).toEqual(['visible']);
    });

    it('excludes every element of a visibility:hidden subtree (inherited visibility)', () => {
        // getComputedStyle resolves inheritance, so children of a hidden
        // subtree compute 'hidden' — the stub simulates that computed value.
        const child1 = makeEl({ id: 'child-1', vis: 'hidden' });
        const child2 = makeEl({ id: 'child-2', vis: 'hidden', tagName: 'A' });
        const outside = makeEl({ id: 'outside' });
        expect(ids(tabbableElements(rootOf([child1, child2, outside])))).toEqual(['outside']);
    });

    it('keeps an element that overrides back to visibility:visible inside a hidden subtree', () => {
        const hiddenSibling = makeEl({ id: 'hidden-sibling', vis: 'hidden' });
        const override = makeEl({ id: 'override', vis: 'visible' });
        expect(ids(tabbableElements(rootOf([hiddenSibling, override])))).toEqual(['override']);
    });

    it('skips hidden probes when looking for the next stop after a trigger', () => {
        // Browser-check scenario: probes injected between the trigger and the
        // real next control must not receive focus, visible or hidden subtree.
        const trigger = makeEl({ id: 'trigger' });
        const hiddenProbe = makeEl({ id: 'hidden-probe', vis: 'hidden' });
        const subtreeProbe = makeEl({ id: 'subtree-probe', vis: 'hidden' });
        const nextControl = makeEl({ id: 'next-control' });
        const candidates = tabbableElements(rootOf([trigger, hiddenProbe, subtreeProbe, nextControl]));
        const i = candidates.indexOf(trigger);
        expect(candidates[i + 1].id).toBe('next-control');
    });
});
