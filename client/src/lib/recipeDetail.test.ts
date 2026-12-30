import { describe, expect, it } from 'vitest';
import { groupItemsBySection, recipeCategoryColor, recipeDifficultyColor } from './recipeDetail';

describe('recipeDetail', () => {
    it('groups bracket and Markdown sections without losing items', () => {
        expect(groupItemsBySection([
            '100 g flour',
            '[Sauce]',
            '1 tomato',
            '## Cover',
            'Basil',
            '',
        ])).toEqual([
            { title: null, items: ['100 g flour'] },
            { title: 'Sauce', items: ['1 tomato'] },
            { title: 'Cover', items: ['Basil'] },
        ]);
    });

    it('keeps section text on the heading line and ignores blank input', () => {
        expect(groupItemsBySection(['[Dough] 200 g flour', '###'])).toEqual([
            { title: 'Dough', items: ['200 g flour'] },
        ]);
        expect(groupItemsBySection([])).toEqual([]);
    });

    it('preserves the existing badge variant mapping', () => {
        expect(recipeCategoryColor('Plat')).toBe('success');
        expect(recipeCategoryColor('Dessert')).toBe('secondary');
        expect(recipeCategoryColor('Other')).toBe('default');
        expect(recipeDifficultyColor('Facile')).toBe('success');
        expect(recipeDifficultyColor('Difficile')).toBe('danger');
        expect(recipeDifficultyColor(null)).toBe('default');
    });
});
