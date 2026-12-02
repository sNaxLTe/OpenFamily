import { describe, expect, it } from 'vitest';
import { buildMapLinks } from './mapLinks';

describe('buildMapLinks (H3)', () => {
    it('encode l\'adresse dans les trois liens universels', () => {
        const links = buildMapLinks('12 rue des Lilas, Paris');
        expect(links.googleMaps).toBe('https://www.google.com/maps/search/?api=1&query=12%20rue%20des%20Lilas%2C%20Paris');
        expect(links.applePlans).toBe('https://maps.apple.com/?q=12%20rue%20des%20Lilas%2C%20Paris');
        expect(links.waze).toBe('https://www.waze.com/ul?q=12%20rue%20des%20Lilas%2C%20Paris');
    });

    it('gère les accents et caractères spéciaux', () => {
        const links = buildMapLinks('Hôpital Saint-Louis — 1 av. Claude Vellefaux, Paris 10e°');
        expect(links.googleMaps).toContain('query=H%C3%B4pital%20Saint-Louis%20%E2%80%94%201%20av.%20Claude%20Vellefaux%2C%20Paris%2010e%C2%B0');
        expect(decodeURIComponent(links.waze.split('?q=')[1])).toBe('Hôpital Saint-Louis — 1 av. Claude Vellefaux, Paris 10e°');
    });

    it('trim l\'adresse et tolère une adresse vide (liens avec query vide)', () => {
        expect(buildMapLinks('  Chez nous  ').googleMaps).toContain('query=Chez%20nous');
        expect(buildMapLinks('').googleMaps).toContain('query=');
    });
});
