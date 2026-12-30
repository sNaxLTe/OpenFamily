// Shopping List Categories
export const SHOPPING_CATEGORIES = {
    BABY: 'Bébé',
    FOOD: 'Alimentation',
    HOUSEHOLD: 'Ménage',
    HEALTH: 'Santé',
    OTHER: 'Autre',
} as const;

export type ShoppingCategory = typeof SHOPPING_CATEGORIES[keyof typeof SHOPPING_CATEGORIES];

// Recipe Categories
export const RECIPE_CATEGORIES = {
    STARTER: 'Entrée',
    MAIN: 'Plat',
    DESSERT: 'Dessert',
    SNACK: 'Snack',
} as const;

export type RecipeCategory = typeof RECIPE_CATEGORIES[keyof typeof RECIPE_CATEGORIES];

// Budget Categories
// NOTE: these are the DEFAULTS — families can customize their category lists
// (Settings → Categories, stored in users.custom_categories, see issue #68).
export const BUDGET_CATEGORIES = {
    HOUSING: 'Logement',
    FOOD: 'Alimentation',
    TRANSPORT: 'Transport',
    HEALTH: 'Santé',
    LEISURE: 'Loisirs',
    SUBSCRIPTIONS: 'Abonnements',
    INSURANCE: 'Assurance',
    CHILDREN: 'Enfants',
    HOUSE: 'Maison',
    OTHER: 'Autre',
} as const;

export type BudgetCategory = typeof BUDGET_CATEGORIES[keyof typeof BUDGET_CATEGORIES];

// Meal Types
export const MEAL_TYPES = {
    BREAKFAST: 'Petit-déjeuner',
    LUNCH: 'Déjeuner',
    DINNER: 'Dîner',
    SNACK: 'Snack',
    DESSERT: 'Dessert',
} as const;

export type MealType = typeof MEAL_TYPES[keyof typeof MEAL_TYPES];
/** Canonical display/generation order; stored meal types keep their French names. */
export const MEAL_TYPE_VALUES: readonly MealType[] = Object.values(MEAL_TYPES);

// Task Frequencies
export const TASK_FREQUENCIES = {
    DAILY: 'Quotidien',
    WEEKLY: 'Hebdomadaire',
    MONTHLY: 'Mensuel',
    YEARLY: 'Annuel',
    ONCE: 'Une fois',
} as const;

export type TaskFrequency = typeof TASK_FREQUENCIES[keyof typeof TASK_FREQUENCIES];

// Days of Week
export const DAYS_OF_WEEK = {
    MONDAY: 'Lundi',
    TUESDAY: 'Mardi',
    WEDNESDAY: 'Mercredi',
    THURSDAY: 'Jeudi',
    FRIDAY: 'Vendredi',
    SATURDAY: 'Samedi',
    SUNDAY: 'Dimanche',
} as const;

export type DayOfWeek = typeof DAYS_OF_WEEK[keyof typeof DAYS_OF_WEEK];

// Recipe Difficulty
export const RECIPE_DIFFICULTY = {
    EASY: 'Facile',
    MEDIUM: 'Moyen',
    HARD: 'Difficile',
} as const;

export type RecipeDifficulty = typeof RECIPE_DIFFICULTY[keyof typeof RECIPE_DIFFICULTY];

// Task Priority
export const TASK_PRIORITY = {
    LOW: 'Basse',
    MEDIUM: 'Moyenne',
    HIGH: 'Haute',
} as const;

export type TaskPriority = typeof TASK_PRIORITY[keyof typeof TASK_PRIORITY];

// Blood Types
export const BLOOD_TYPES = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const;

export type BloodType = typeof BLOOD_TYPES[number];

// ─── Lists module (fonctionnalité 15 du fork) ────────────────────────────────
// The fixed icon set of a list: emojis only, chosen once here so the client
// grid and the server-side CHECK (migration annual/0009) always agree.
export const LIST_ICONS = [
    '📝', '🛒', '🎒', '✅', '🏠', '🚗', '🎁', '💊',
    '📚', '🧸', '🍽️', '🔧', '🌳', '🐶', '✈️', '💼',
    '❄️', '🎬', '👨', '👩', '👦', '👧', '🪴', '🧺',
    '🥐', '🍖', '🎄', '🍼', '🧴', '🛁', '⚽', '🎵',
    '💻', '🏥', '🧹', '🍎',
] as const;

export type ListIcon = typeof LIST_ICONS[number];

/** Validation bounds, shared by the client form and the server API. */
export const LIST_NAME_MAX = 120;
export const LIST_ITEM_TEXT_MAX = 200;
export const LIST_CATEGORY_MAX = 60;

// ─── Shopping stores (fonctionnalité 16 du fork) ─────────────────────────────
// A shopping store is a tab ("magasin") on the Shopping page. The icon set is
// the same fixed set as the Lists module (LIST_ICONS), so the client grid and
// the server-side CHECK (migration annual/0010) always agree.
export const SHOPPING_STORE_NAME_MAX = 60;
