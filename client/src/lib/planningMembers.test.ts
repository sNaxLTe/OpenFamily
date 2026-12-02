import { describe, expect, it } from 'vitest';
import { planningMembers } from './planningMembers';

describe('planningMembers (round 1 — multi-assignés)', () => {
    it('renvoie tous les participants quand ils existent', () => {
        const entry = {
            family_member_name: 'Léa',
            family_member_color: '#EC4899',
            participants: [
                { id: 'a', name: 'Léa', color: '#EC4899' },
                { id: 'b', name: 'Tom', color: '#3B82F6' },
                { id: 'c', name: 'Axel', color: '#16A34A' },
            ],
        };
        expect(planningMembers(entry).map((m) => m.name)).toEqual(['Léa', 'Tom', 'Axel']);
        expect(planningMembers(entry).map((m) => m.color)).toEqual(['#EC4899', '#3B82F6', '#16A34A']);
    });

    it('repli sur le membre historique si participants est absent ou vide', () => {
        const base = { family_member_name: 'Léa', family_member_color: '#EC4899' };
        expect(planningMembers(base)).toEqual([{ id: 'primary', name: 'Léa', color: '#EC4899' }]);
        expect(planningMembers({ ...base, participants: [] })).toEqual([{ id: 'primary', name: 'Léa', color: '#EC4899' }]);
    });
});
