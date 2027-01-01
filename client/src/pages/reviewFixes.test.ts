import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Garde-fou de non-régression pour les correctifs de la revue indépendante
// (contraste dark/clair, aria-pressed, focus deep-link, cibles). Test « source »
// léger (sans DOM) : il vérifie que les motifs corrigés sont bien en place et que
// les anti-patrons ne réapparaissent pas. Le rendu n'est pas modifié par ces
// correctifs (uniquement classes/propriétés aria).
//
// Run from the client directory: npx vitest run src/pages/reviewFixes.test.ts

function read(rel: string): string {
    return readFileSync(new URL(rel, import.meta.url), 'utf8');
}

const CONTRAST_FILES = [
    './Budget.tsx',
    './budget/AnnualBudgetView.tsx',
    './budget/PaperlessPicker.tsx',
    './budget/ReportExplorer.tsx',
    '../components/app/ReminderPicker.tsx',
];

describe('revue indépendante — contraste sur bg-primary-action', () => {
    for (const rel of CONTRAST_FILES) {
        it(`${rel} : plus aucun text-white figé sur bg-primary-action`, () => {
            const lines = read(rel).split('\n');
            const bad = lines.filter((l) => l.includes('bg-primary-action') && l.includes('text-white'));
            expect(bad).toEqual([]);
        });
    }

    it('Calendar : pastille aujourd’hui en bg-primary-action/text-primary-foreground', () => {
        const src = read('./Calendar.tsx');
        expect(src).toContain('rounded-full bg-primary-action font-medium text-primary-foreground');
        expect(src).not.toContain('bg-nexus-blue font-medium text-white');
    });

    it('Kakeibo : barres de progression en primary-foreground (fill + track)', () => {
        for (const rel of ['./budget/KakeiboView.tsx', './budget/KakeiboAnnualView.tsx']) {
            const src = read(rel);
            expect(src).toContain('bg-primary-foreground/25');
            expect(src).toContain('rounded-full bg-primary-foreground transition-all');
            expect(src).not.toContain('rounded-full bg-white transition-all');
        }
    });
});

describe('revue indépendante — aria-pressed (état non porté par la couleur seule)', () => {
    it('Budget : toggle Mois/Année expose aria-pressed', () => {
        const src = read('./Budget.tsx');
        expect(src).toContain('aria-pressed={view === \'month\'}');
        expect(src).toContain('aria-pressed={view === \'year\'}');
    });

    it('Calendar : toggle dépense/revenu expose aria-pressed + min-h-11 + couleurs accessibles', () => {
        const src = read('./Calendar.tsx');
        expect(src).toContain('aria-pressed={budgetIsExpense}');
        expect(src).toContain('aria-pressed={!budgetIsExpense}');
        // pattern accessible recopié de Budget.tsx
        expect(src).toContain('bg-danger/100 text-white dark:text-[#18181a]');
        expect(src).toContain('bg-[#3d7049] text-white dark:bg-success dark:text-[#18181a]');
        // l’ancien combo non accessible a disparu du toggle
        expect(src).not.toContain("!budgetIsExpense ? 'bg-success/100 text-white'");
    });
});

describe('revue indépendante — focus deep-link Tasks ?new=1', () => {
    it('cible le champ titre par id dédié, avec cleanup au démontage, sans sélecteur global', () => {
        const src = read('./Tasks.tsx');
        expect(src).toContain("const TASK_TITLE_INPUT_ID = 'task-title-input';");
        expect(src).toContain('id={TASK_TITLE_INPUT_ID}');
        expect(src).toContain('document.getElementById(TASK_TITLE_INPUT_ID)');
        expect(src).toContain('newTaskFocusTimer');
        // cleanup au démontage présent
        expect(src).toMatch(/useEffect\(\(\) => \(\) => \{[\s\S]*?clearInterval\(newTaskFocusTimer\.current\)/);
        // plus de sélecteur global ni de timer orphelin
        expect(src).not.toContain('querySelector<HTMLElement>');
        expect(src).not.toContain('[role="dialog"] form input');
    });
});

describe('revue indépendante — divers', () => {
    it('Family : Select de rôle partagé nommé par le libellé visible', () => {
        expect(read('./Family.tsx')).toContain("aria-label={t('family:shared.roleTitle')}");
    });

    it('Posts : hover sur un token existant + cible >=44px', () => {
        const src = read('./Posts.tsx');
        expect(src).not.toContain('hover:bg-surface-3');
        expect(src).toContain('hover:bg-card');
        expect(src).toContain('min-h-11');
        expect(src).not.toContain('min-h-[40px]');
    });

    it('ReminderPicker : vraies cibles 44px sans marge négative (ajouter/annuler + puce X)', () => {
        const src = read('../components/app/ReminderPicker.tsx');
        // boutons ajouter/annuler du formulaire custom
        expect(src).toContain('bg-primary-action inline-flex min-h-11 items-center justify-center');
        expect(src).not.toContain('bg-primary-action -m-2');
        // bouton X de puce préréglage : 44x44 in-flow, plus de -m-2 / h-7 w-7
        expect(src).toContain('inline-flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-primary/10');
        expect(src).not.toContain('-m-2 h-7 w-7');
    });
});
