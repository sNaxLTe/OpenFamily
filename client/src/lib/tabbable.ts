/**
 * Tab-order emulation for portaled overlays.
 *
 * A popover portaled to <body> (or a hand-rolled modal) cannot rely on the
 * browser's native Tab sequence: focus would jump to the end of the document.
 * This helper lists the elements a REAL Tab keypress would stop at, in DOM
 * order, so callers can move focus to the next/previous stop themselves or
 * wrap a Tab trap around a dialog panel.
 *
 * The filters mirror native tabbing, not just « focusable »:
 * - subtrees marked `inert` are skipped entirely (e.g. the Layout quick-actions
 *   panel when closed: it stays rendered with client rects, so a plain
 *   visibility check would wrongly include its buttons);
 * - `disabled` controls and elements with no client rect (display:none) are
 *   skipped;
 * - `visibility:hidden` elements are skipped too — including inherited
 *   visibility (a whole hidden subtree), because getComputedStyle resolves
 *   the inherited value; an explicit `visibility:visible` override inside a
 *   hidden subtree stays focusable, exactly like native Tab;
 * - `tabindex="-1"` (roving-tabs, menuitems, programmatic-only targets) is
 *   skipped — `el.tabIndex < 0` covers both the attribute and non-focusable
 *   elements;
 * - positive `tabindex` is skipped rather than mis-ordered: real Tab visits
 *   those first, and emulating that ordering is not worth it for an
 *   anti-pattern the codebase does not use;
 * - radio groups contribute ONE stop, like native Tab: the checked radio, or
 *   the first radio of the group when none is checked (arrow keys move inside
 *   the group afterwards). Groups are built from the already-filtered
 *   candidates only, so an inert or disabled radio cannot steal the stop.
 *
 * `exclude` removes a whole subtree (typically the portaled popover itself).
 * Pure DOM reading — no focus is moved here.
 */

/**
 * visibility:hidden check. getComputedStyle resolves inheritance, so a
 * descendant of a visibility:hidden subtree computes 'hidden' unless it
 * explicitly overrides back to 'visible' — exactly the native Tab rule.
 * Guarded for non-DOM environments (unit tests stub getComputedStyle).
 */
const isVisibilityHidden = (el: HTMLElement): boolean => {
    if (typeof getComputedStyle !== 'function') return false;
    return getComputedStyle(el).visibility !== 'visible';
};

export const tabbableElements = (root: ParentNode, exclude?: HTMLElement | null): HTMLElement[] => {
    const all = Array.from(
        root.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]')
    );

    // First pass: the basic native-Tab filters.
    const candidates = all.filter((el) => {
        if (exclude && (el === exclude || exclude.contains(el))) return false;
        if (el.closest('[inert]')) return false;
        if (el.hasAttribute('disabled')) return false;
        if (el.tabIndex < 0) return false;
        if (el.tabIndex > 0) return false;
        if (el.getClientRects().length === 0) return false;
        if (isVisibilityHidden(el)) return false;
        return true;
    });

    // Radio groups keyed by form owner + name; members kept in DOM order.
    const radioGroups = new Map<string, HTMLInputElement[]>();
    const formIds = new WeakMap<HTMLFormElement, number>();
    let formSeq = 0;
    for (const el of candidates) {
        if (el.tagName !== 'INPUT') continue;
        const input = el as HTMLInputElement;
        if (input.type !== 'radio') continue;
        let formId = 0;
        if (input.form) {
            const known = formIds.get(input.form);
            if (known === undefined) {
                formSeq += 1;
                formIds.set(input.form, formSeq);
                formId = formSeq;
            } else {
                formId = known;
            }
        }
        const key = `${formId}|${input.name}`;
        const group = radioGroups.get(key);
        if (group) group.push(input); else radioGroups.set(key, [input]);
    }
    // The single Tab stop of each group: the checked radio, else the first.
    const radioStops = new Set<HTMLInputElement>();
    for (const group of radioGroups.values()) {
        radioStops.add(group.find((r) => r.checked) ?? group[0]);
    }

    return candidates.filter((el) => {
        if (el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'radio') {
            return radioStops.has(el as HTMLInputElement);
        }
        return true;
    });
};
