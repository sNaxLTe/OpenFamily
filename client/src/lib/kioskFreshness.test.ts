import { describe, expect, it } from 'vitest';
import { FRESHNESS_STALE_MS, freshnessInfo } from './kioskFreshness';

const MIN = 60_000;

describe('kioskFreshness (T4 — marqueur de fraîcheur)', () => {
    it('aucun contact réussi → unknown (rien à afficher)', () => {
        expect(freshnessInfo(null, 1_000_000)).toEqual({ state: 'unknown', minutes: 0 });
    });

    it('contact à l’instant → fresh, 0 min', () => {
        expect(freshnessInfo(1_000_000, 1_000_000)).toEqual({ state: 'fresh', minutes: 0 });
        expect(freshnessInfo(1_000_000, 1_000_000 + 30_000)).toEqual({ state: 'fresh', minutes: 0 });
    });

    it('juste sous le seuil de 5 min → fresh', () => {
        const t0 = 10_000_000;
        expect(freshnessInfo(t0, t0 + FRESHNESS_STALE_MS - 1).state).toBe('fresh');
        expect(freshnessInfo(t0, t0 + 4 * MIN)).toEqual({ state: 'fresh', minutes: 4 });
        expect(freshnessInfo(t0, t0 + 4 * MIN + 59_000)).toEqual({ state: 'fresh', minutes: 4 });
    });

    it('exactement 5 min sans contact → stale (seuil)', () => {
        const t0 = 10_000_000;
        expect(freshnessInfo(t0, t0 + FRESHNESS_STALE_MS)).toEqual({ state: 'stale', minutes: 5 });
        expect(freshnessInfo(t0, t0 + FRESHNESS_STALE_MS + 1).state).toBe('stale');
    });

    it('bien au-delà → stale avec les minutes écoulées (plancher)', () => {
        const t0 = 10_000_000;
        expect(freshnessInfo(t0, t0 + 90 * MIN)).toEqual({ state: 'stale', minutes: 90 });
        expect(freshnessInfo(t0, t0 + 12 * MIN + 45_000)).toEqual({ state: 'stale', minutes: 12 });
    });

    it('décalage d’horloge (now < lastSuccessAt) → fresh 0, jamais négatif', () => {
        expect(freshnessInfo(10_000_000, 9_999_000)).toEqual({ state: 'fresh', minutes: 0 });
    });
});
