export interface RecipeDetailRecipe {
    id: string;
    name: string;
    category: string;
    description?: string | null;
    ingredients: string[];
    instructions: string[];
    prep_time?: number | null;
    cook_time?: number | null;
    servings?: number | null;
    difficulty?: string | null;
    tags?: string[] | null;
    image_url?: string | null;
}

export type RecipeBadgeVariant = 'default' | 'primary' | 'success' | 'warning' | 'danger' | 'secondary';

export interface RecipeSectionGroup {
    title: string | null;
    items: string[];
}

export function groupItemsBySection(items: string[]): RecipeSectionGroup[] {
    if (!Array.isArray(items)) return [];
    const groups: RecipeSectionGroup[] = [];
    let currentGroup: RecipeSectionGroup = { title: null, items: [] };

    for (const rawItem of items) {
        const item = rawItem ? rawItem.trim() : '';
        if (!item) continue;

        const match = item.match(/^\[([^\]]+)\]\s*(.*)/) || item.match(/^(?:##|###)\s*(.*)/);
        if (match) {
            const sectionTitle = match[1].trim();
            const textContent = match[2] ? match[2].trim() : '';
            if (currentGroup.title !== sectionTitle) {
                if (currentGroup.items.length > 0) groups.push(currentGroup);
                currentGroup = { title: sectionTitle, items: [] };
            }
            if (textContent) currentGroup.items.push(textContent);
        } else {
            currentGroup.items.push(item);
        }
    }

    if (currentGroup.items.length > 0) groups.push(currentGroup);
    return groups;
}

export const recipeDifficultyColor = (difficulty?: string | null): RecipeBadgeVariant => {
    switch (difficulty) {
        case 'Facile': return 'success';
        case 'Moyen': return 'warning';
        case 'Difficile': return 'danger';
        default: return 'default';
    }
};

export const recipeCategoryColor = (category: string): RecipeBadgeVariant => {
    switch (category) {
        case 'Entrée': return 'primary';
        case 'Plat': return 'success';
        case 'Dessert': return 'secondary';
        case 'Snack': return 'warning';
        default: return 'default';
    }
};
