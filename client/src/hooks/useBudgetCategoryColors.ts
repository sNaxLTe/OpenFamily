import { useCallback, useMemo } from 'react';
import { useCategories } from './useCategories';
import { useTheme } from '../contexts/ThemeContext';
import {
    buildSharedCategoryColorMap,
    getOtherCategoryColor,
} from '../lib/budgetCategoryColors';

/**
 * One family-wide Budget category colour source for every view.
 *
 * The full family list is always included, never only the rows visible in the
 * current chart. Stored manual colours are included too, so reserving one of
 * them cannot change another view's automatic family assignments. Additional
 * names carry legacy/raw categories that are absent from the settings list;
 * each probes the same fixed base, never the other names visible in its view.
 */
export function useBudgetCategoryColors(additionalCategories: readonly string[] = []) {
    const { categories, categoryColors } = useCategories();
    const { actualTheme } = useTheme();
    const budgetCategories = categories.budget;
    const isDark = actualTheme === 'dark';
    // Callers commonly derive a fresh array while rendering. The serialized
    // key keeps the memo stable without asking every view to add its own memo.
    const additionalKey = JSON.stringify(additionalCategories);

    const colorMap = useMemo(() => {
        const additional = JSON.parse(additionalKey) as string[];
        return buildSharedCategoryColorMap(
            budgetCategories,
            additional,
            isDark,
            categoryColors.budget,
        );
    }, [budgetCategories, additionalKey, isDark, categoryColors.budget]);

    const colorFor = useCallback(
        (category: string) => colorMap.get(category) ?? getOtherCategoryColor(isDark),
        [colorMap, isDark],
    );

    return { budgetCategories, colorMap, colorFor, isDark };
}
