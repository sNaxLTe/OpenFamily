import { describe, expect, it } from 'vitest';
import { prefillTimeKeepDate } from './appointmentPrefill';

describe('prefillTimeKeepDate (H1 — la suggestion ne touche jamais à la date)', () => {
    it('conserve la date du formulaire et reprend uniquement les horaires', () => {
        // Création depuis le 5 décembre, suggestion d'un rdv du 20 novembre 14:00-15:30
        expect(prefillTimeKeepDate('2026-12-05T09:00', '2026-11-20T14:00:00')).toBe('2026-12-05T14:00');
        expect(prefillTimeKeepDate('2026-12-05T10:00', '2026-11-20T15:30')).toBe('2026-12-05T15:30');
    });

    it('reprend la date du rdv suggéré quand le formulaire n\'a aucune date', () => {
        expect(prefillTimeKeepDate('', '2026-11-20T14:00')).toBe('2026-11-20T14:00');
    });

    it('utilise la date de repli (date du nouveau début) pour la fin quand elle n\'a pas de date', () => {
        // La fin du formulaire était vide : sa date = celle du start recalculé,
        // jamais celle du rdv source.
        expect(prefillTimeKeepDate('', '2026-11-20T15:30', '2026-12-05')).toBe('2026-12-05T15:30');
    });

    it('laisse la valeur inchangée quand la suggestion n\'a pas d\'horaire', () => {
        expect(prefillTimeKeepDate('2026-12-05T09:00', '')).toBe('2026-12-05T09:00');
        expect(prefillTimeKeepDate('2026-12-05T09:00', null)).toBe('2026-12-05T09:00');
        expect(prefillTimeKeepDate('2026-12-05T09:00', undefined)).toBe('2026-12-05T09:00');
        expect(prefillTimeKeepDate('2026-12-05T09:00', '2026-11-20')).toBe('2026-12-05T09:00');
    });

    it('tolère l\'espace comme séparateur date/heure et les secondes', () => {
        expect(prefillTimeKeepDate('2026-12-05 09:00:00', '2026-11-20 14:00:30')).toBe('2026-12-05T14:00');
    });

    it('conserve une fin sur plusieurs jours (seule l\'heure change)', () => {
        expect(prefillTimeKeepDate('2026-12-06T10:00', '2026-11-20T15:30')).toBe('2026-12-06T15:30');
    });
});
