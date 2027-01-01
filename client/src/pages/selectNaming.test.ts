import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Garde-fou de non-régression pour les 8 combobox signalés par axe (button-name :
// « Element does not have inner text… / aria-label absent / aria-labelledby absent »).
// Le span de valeur du trigger Radix reste vide tant que la listbox n'a pas été
// ouverte ; sans prop de nommage forwardée par <Select> au trigger, ces boutons
// n'ont aucun nom accessible. Ce test « source » léger (sans DOM) vérifie que
// chacun des 8 appels conserve sa prop de nommage, pour empêcher une régression
// silencieuse. Le forwarding lui-même est couvert par components/ui/Select.test.tsx.
//
// Run from the client directory: npx vitest run src/pages/selectNaming.test.ts

function readSource(name: string): string {
    return readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');
}

// Extrait le bloc d'ouverture <Select … /> qui contient value={anchor}.
function selectBlockFor(source: string, valueAnchor: string): string {
    const lines = source.split('\n');
    const idx = lines.findIndex((l) => l.includes(`value={${valueAnchor}}`));
    if (idx === -1) throw new Error(`ancre value={${valueAnchor}} introuvable`);
    let start = idx;
    while (start >= 0 && !lines[start].includes('<Select')) start--;
    let end = idx;
    while (end < lines.length && !lines[end].includes('/>')) end++;
    if (start < 0 || end >= lines.length) throw new Error(`bloc <Select> introuvable pour ${valueAnchor}`);
    return lines.slice(start, end + 1).join('\n');
}

const CASES: Array<{ file: string; anchor: string; expected: string }> = [
    { file: 'Tasks.tsx', anchor: 'filterStatus', expected: "aria-label={t('tasks:filters.statusLabel')}" },
    { file: 'Tasks.tsx', anchor: 'filterPriority', expected: "aria-label={t('tasks:form.priority')}" },
    { file: 'Tasks.tsx', anchor: 'filterFrequency', expected: "aria-label={t('tasks:form.frequency')}" },
    { file: 'Tasks.tsx', anchor: 'filterCategory', expected: "aria-label={t('common:labels.category')}" },
    { file: 'Planning.tsx', anchor: 'selectedMemberId', expected: "aria-label={t('planning:form.member')}" },
    { file: 'Planning.tsx', anchor: 'selectedType', expected: "aria-label={t('planning:form.type')}" },
    { file: 'Pantry.tsx', anchor: 'state.location', expected: 'aria-labelledby={`${idPrefix}-location-label`}' },
    { file: 'Family.tsx', anchor: 'inviteRole', expected: 'aria-labelledby={inviteRoleLabelId}' },
];

describe('nommage des 8 combobox signalés (garde-fou source)', () => {
    for (const { file, anchor, expected } of CASES) {
        it(`${file} — value={${anchor}} porte un nom accessible`, () => {
            const block = selectBlockFor(readSource(file), anchor);
            expect(block).toMatch(/aria-label=|aria-labelledby=/);
            expect(block).toContain(expected);
        });
    }

    it('les libellés visible référencés par aria-labelledby portent bien un id', () => {
        const pantry = readSource('Pantry.tsx');
        expect(pantry).toContain('id={`${idPrefix}-location-label`}');
        const family = readSource('Family.tsx');
        expect(family).toContain('const inviteRoleLabelId = useId();');
        expect(family).toContain('id={inviteRoleLabelId}');
    });
});
