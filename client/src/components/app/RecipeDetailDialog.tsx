import React from 'react';
import { useTranslation } from 'react-i18next';
import { Edit2, ShoppingCart } from 'lucide-react';
import { Badge, Button, Dialog } from '../ui';
import { cn } from '../../lib/utils';
import {
    groupItemsBySection,
    recipeCategoryColor,
    recipeDifficultyColor,
    type RecipeDetailRecipe,
} from '../../lib/recipeDetail';

interface RecipeDetailDialogProps {
    recipe: RecipeDetailRecipe | null;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onAddToShopping?: (recipe: RecipeDetailRecipe) => void;
    onEdit?: (recipe: RecipeDetailRecipe) => void;
}

/** Shared read-only recipe detail used by Recettes and MealPlanning (W1/W2). */
const RecipeDetailDialog: React.FC<RecipeDetailDialogProps> = ({
    recipe,
    open,
    onOpenChange,
    onAddToShopping,
    onEdit,
}) => {
    const { t } = useTranslation(['recipes', 'common']);
    if (!recipe) return null;

    const categoryLabel = (value: string) => t(`recipes:categories.${value}`, { defaultValue: value });
    const difficultyLabel = (value?: string | null) => (value ? t(`recipes:difficulties.${value}`, { defaultValue: value }) : '');

    return (
        <Dialog
            open={open}
            onOpenChange={onOpenChange}
            title={recipe.name}
            description={recipe.description ?? undefined}
        >
            <div className="space-y-6">
                <div className="flex flex-wrap gap-2">
                    <Badge variant={recipeCategoryColor(recipe.category)}>
                        {categoryLabel(recipe.category)}
                    </Badge>
                    {recipe.difficulty && (
                        <Badge variant={recipeDifficultyColor(recipe.difficulty)}>
                            {difficultyLabel(recipe.difficulty)}
                        </Badge>
                    )}
                    {recipe.tags?.map((tag) => (
                        <Badge key={tag} variant="default">{tag}</Badge>
                    ))}
                </div>

                <div className="flex gap-6 text-body-sm">
                    {recipe.prep_time && (
                        <div>
                            <span className="text-muted-foreground">{t('recipes:detail.prep')}</span>{' '}
                            <span className="font-medium">{recipe.prep_time} {t('recipes:detail.minUnit')}</span>
                        </div>
                    )}
                    {recipe.cook_time && (
                        <div>
                            <span className="text-muted-foreground">{t('recipes:detail.cook')}</span>{' '}
                            <span className="font-medium">{recipe.cook_time} {t('recipes:detail.minUnit')}</span>
                        </div>
                    )}
                    {recipe.servings && (
                        <div>
                            <span className="text-muted-foreground">{t('recipes:detail.servings')}</span>{' '}
                            <span className="font-medium">{recipe.servings}</span>
                        </div>
                    )}
                </div>

                <div>
                    <h3 className="text-body font-semibold mb-3">{t('recipes:detail.ingredients')}</h3>
                    {groupItemsBySection(recipe.ingredients).map((group, groupIdx) => (
                        <div key={groupIdx} className="mb-4 last:mb-0">
                            {group.title && (
                                <h4 className="text-body-sm font-semibold text-nexus-blue border-b border-border/40 pb-1 mb-2 flex items-center gap-1.5">
                                    <span className="w-2 h-2 rounded-full bg-nexus-blue inline-block" />
                                    {group.title}
                                </h4>
                            )}
                            <ul className="space-y-2">
                                {group.items.map((ingredient, index) => (
                                    <li key={index} className="flex items-start gap-2 text-body-sm">
                                        <span className="text-nexus-blue mt-1">•</span>
                                        <span>{ingredient}</span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    ))}
                </div>

                <div>
                    <h3 className="text-body font-semibold mb-3">{t('recipes:detail.instructions')}</h3>
                    {groupItemsBySection(recipe.instructions).map((group, groupIdx) => (
                        <div key={groupIdx} className="mb-4 last:mb-0">
                            {group.title && (
                                <h4 className="text-body-sm font-semibold text-nexus-blue border-b border-border/40 pb-1 mb-2 flex items-center gap-1.5">
                                    <span className="w-2 h-2 rounded-full bg-nexus-blue inline-block" />
                                    {group.title}
                                </h4>
                            )}
                            <ol className="space-y-3">
                                {group.items.map((instruction, index) => (
                                    <li key={index} className="flex gap-3 text-body-sm">
                                        <span className="flex-shrink-0 w-6 h-6 rounded-full bg-nexus-blue text-white flex items-center justify-center text-label font-medium">
                                            {index + 1}
                                        </span>
                                        <span className="flex-1 pt-0.5">{instruction}</span>
                                    </li>
                                ))}
                            </ol>
                        </div>
                    ))}
                </div>

                <div className={cn(
                    'flex flex-col sm:flex-row sm:items-center gap-3 pt-4 border-t',
                    onAddToShopping ? 'sm:justify-between' : 'sm:justify-end',
                )}>
                    {onAddToShopping && (
                        <Button
                            variant="secondary"
                            onClick={() => onAddToShopping(recipe)}
                            title={t('recipes:shopping.button')}
                            className="w-full sm:w-auto whitespace-nowrap"
                        >
                            <ShoppingCart className="h-4 w-4 mr-2 text-emerald-600 flex-shrink-0" />
                            {t('recipes:shopping.button')}
                        </Button>
                    )}
                    <div className="flex gap-2 w-full sm:w-auto">
                        <Button
                            variant="secondary"
                            onClick={() => onOpenChange(false)}
                            className="flex-1 sm:flex-none whitespace-nowrap"
                        >
                            {t('common:actions.close')}
                        </Button>
                        {onEdit && (
                            <Button
                                onClick={() => {
                                    onOpenChange(false);
                                    onEdit(recipe);
                                }}
                                className="flex-1 sm:flex-none whitespace-nowrap"
                            >
                                <Edit2 className="h-4 w-4 mr-2 flex-shrink-0" />
                                {t('common:actions.edit')}
                            </Button>
                        )}
                    </div>
                </div>
            </div>
        </Dialog>
    );
};

export default RecipeDetailDialog;
