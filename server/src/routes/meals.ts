import { Router } from 'express';
import { withTransaction } from '../db';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { broadcast } from '../lib/broadcaster';
import { parseCustomCategories } from './categories';
import {
    buildMealGeneratorPools,
    mealGeneratorDays,
    MealGeneratorError,
    parseMealGeneratorTypes,
    planMealGeneration,
} from '../lib/mealGenerator';

const router = Router();
router.use(authMiddleware);

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

const validWeekStart = (value: unknown): value is string => {
    if (typeof value !== 'string' || !ISO_DAY.test(value)) return false;
    const year = Number(value.slice(0, 4));
    // Four-digit PostgreSQL dates with a full seven-day range: no 0–99
    // Date.UTC ambiguity and no +010000 ISO date at the upper boundary.
    if (year < 1000 || value > '9999-12-25') return false;
    const parsed = Date.parse(`${value}T00:00:00Z`);
    return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
};

// POST /api/meals/generate
// Body: { week: 'YYYY-MM-DD' (first day), types: MealType[], replace: boolean }
// Permissions intentionally match the existing meal-plan edit routes: every
// authenticated family member, including child accounts, may generate.
router.post('/generate', async (req: AuthRequest, res) => {
    const types = parseMealGeneratorTypes(req.body?.types);
    if (!validWeekStart(req.body?.week) || !types || typeof req.body?.replace !== 'boolean') {
        return res.status(400).json({ success: false, error: 'invalid_generate_request' });
    }
    const week = req.body.week as string;
    const replace = req.body.replace as boolean;
    const days = mealGeneratorDays(week);

    try {
        const result = await withTransaction(async (tx) => {
            // Serialise generators of one family. The unique slot constraint
            // still protects against a manual edit racing a generation.
            await tx.query(
                'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
                ['openfamily-meal-generator', req.userId],
            );

            const family = await tx.query('SELECT custom_categories FROM users WHERE id = $1', [req.userId]);
            if (family.rows.length === 0) return null;

            const recipeResult = await tx.query(
                'SELECT id, category, tags, updated_at FROM recipes WHERE user_id = $1',
                [req.userId],
            );
            const existingResult = await tx.query(
                `SELECT date, meal_type, recipe_id FROM meal_plans
                 WHERE user_id = $1 AND date >= $2::date AND date <= $3::date
                   AND meal_type = ANY($4::text[])`,
                [req.userId, week, days[days.length - 1], types],
            );

            const categories = parseCustomCategories(family.rows[0]?.custom_categories).recipe;
            const pools = buildMealGeneratorPools(recipeResult.rows, categories, types);
            const plan = planMealGeneration({
                week,
                types,
                replace,
                pools,
                existing: existingResult.rows,
            });

            const generated: any[] = [];
            const unfilled = [...plan.unfilled];
            for (const assignment of plan.assignments) {
                const conflict = replace
                    ? `DO UPDATE SET recipe_id = EXCLUDED.recipe_id,
                                      custom_meal = NULL`
                    : 'DO NOTHING';
                const written = await tx.query(
                    `INSERT INTO meal_plans (user_id, date, meal_type, recipe_id, custom_meal, notes)
                     VALUES ($1, $2::date, $3, $4, NULL, NULL)
                     ON CONFLICT (user_id, date, meal_type) ${conflict}
                     RETURNING *`,
                    [req.userId, assignment.date, assignment.meal_type, assignment.recipe_id],
                );
                if (written.rows[0]) {
                    generated.push(written.rows[0]);
                } else {
                    // A manual edit won the race for this previously empty cell:
                    // preserve it and report the slot instead of overwriting it.
                    unfilled.push({ date: assignment.date, meal_type: assignment.meal_type });
                }
            }

            if (generated.length > 0) {
                tx.afterCommit(() => {
                    broadcast(req.userId!, { type: 'update', entity: 'meal-plans', action: 'updated' });
                });
            }

            return {
                week,
                end: days[days.length - 1],
                replace,
                generated,
                unfilled,
                pools: plan.pools,
            };
        });

        if (!result) return res.status(404).json({ success: false, error: 'Family not found' });
        return res.json({ success: true, data: result });
    } catch (error) {
        if (error instanceof MealGeneratorError) {
            return res.status(409).json({
                success: false,
                error: error.code,
                meal_type: error.mealType,
                available: error.available,
                required: error.required,
            });
        }
        console.error('Generate meal plans error:', error);
        return res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

export default router;
