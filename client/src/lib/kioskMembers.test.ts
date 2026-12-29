import { describe, expect, it } from 'vitest';
import {
    appointmentVisible,
    firstName,
    memberFilterActive,
    planningEntryVisible,
    taskVisible,
    toggleMember,
} from './kioskMembers';

describe('firstName (T4 — redondance d’identité : pastille + prénom)', () => {
    it('premier mot du nom complet', () => {
        expect(firstName('Léa Martin')).toBe('Léa');
        expect(firstName('Jean-Pierre Dupont')).toBe('Jean-Pierre');
        expect(firstName('Madonna')).toBe('Madonna');
    });
    it('espaces superflus et chaîne vide', () => {
        expect(firstName('  Tom  ')).toBe('Tom');
        expect(firstName('')).toBe('');
        expect(firstName('   ')).toBe('');
    });
});

describe('memberFilterActive / toggleMember', () => {
    it('liste vide = pas de filtre (tout afficher)', () => {
        expect(memberFilterActive([])).toBe(false);
        expect(memberFilterActive(['m1'])).toBe(true);
    });
    it('bascule ajoute puis retire', () => {
        expect(toggleMember([], 'm1')).toEqual(['m1']);
        expect(toggleMember(['m1'], 'm2')).toEqual(['m1', 'm2']);
        expect(toggleMember(['m1', 'm2'], 'm1')).toEqual(['m2']);
    });
});

describe('appointmentVisible (ANY multi-membres)', () => {
    it('sélection vide → tout visible, même sans participant', () => {
        expect(appointmentVisible({}, [])).toBe(true);
        expect(appointmentVisible({ family_member_ids: ['a'] }, [])).toBe(true);
    });
    it('visible si AU MOINS UN participant est sélectionné', () => {
        const appt = { family_member_ids: ['a', 'b', 'c'] };
        expect(appointmentVisible(appt, ['b'])).toBe(true); // ANY, pas ALL
        expect(appointmentVisible(appt, ['x', 'c'])).toBe(true);
        expect(appointmentVisible(appt, ['x', 'y'])).toBe(false);
    });
    it('repli sur family_members_data quand family_member_ids est absent', () => {
        const appt = { family_members_data: [{ id: 'a' }, { id: 'b' }] };
        expect(appointmentVisible(appt, ['b'])).toBe(true);
        expect(appointmentVisible(appt, ['z'])).toBe(false);
    });
    it('family_member_ids prioritaire sur family_members_data', () => {
        const appt = { family_member_ids: ['a'], family_members_data: [{ id: 'b' }] };
        expect(appointmentVisible(appt, ['a'])).toBe(true);
        expect(appointmentVisible(appt, ['b'])).toBe(false);
    });
    it('sans aucun participant et filtre actif → masqué', () => {
        expect(appointmentVisible({}, ['a'])).toBe(false);
        expect(appointmentVisible({ family_member_ids: [] }, ['a'])).toBe(false);
    });
});

describe('taskVisible (non assignée TOUJOURS visible)', () => {
    it('sélection vide → tout visible', () => {
        expect(taskVisible({}, [])).toBe(true);
        expect(taskVisible({ assigned_to_members: [{ id: 'a' }] }, [])).toBe(true);
    });
    it('tâche non assignée → toujours visible, même avec un filtre actif', () => {
        expect(taskVisible({}, ['a'])).toBe(true);
        expect(taskVisible({ assigned_to_members: [] }, ['a', 'b'])).toBe(true);
        expect(taskVisible({ assigned_to_members: undefined }, ['a'])).toBe(true);
    });
    it('tâche assignée → visible si au moins un assigné est sélectionné', () => {
        const task = { assigned_to_members: [{ id: 'a' }, { id: 'b' }] };
        expect(taskVisible(task, ['b'])).toBe(true); // ANY
        expect(taskVisible(task, ['z'])).toBe(false);
    });
    it('ids assigned_to canoniques, avec repli sur les membres enrichis', () => {
        expect(taskVisible({ assigned_to: ['a'] }, ['a'])).toBe(true);
        expect(taskVisible({ assigned_to: ['a'] }, ['z'])).toBe(false);
        expect(taskVisible({ assigned_to: [], assigned_to_members: [{ id: 'a' }] }, ['a'])).toBe(true);
        expect(taskVisible({ assigned_to: ['a'], assigned_to_members: [{ id: 'b' }] }, ['b'])).toBe(false);
    });
});

describe('planningEntryVisible (qui est où)', () => {
    const members = [
        { id: 'a', name: 'Léa' },
        { id: 'b', name: 'Tom' },
    ];
    it('sélection vide → tout visible', () => {
        expect(planningEntryVisible({ family_member_name: 'Léa' }, [], members)).toBe(true);
    });
    it('participants présents → ANY sur les ids', () => {
        const entry = { family_member_name: 'Léa', participants: [{ id: 'a' }, { id: 'b' }] };
        expect(planningEntryVisible(entry, ['b'], members)).toBe(true);
        expect(planningEntryVisible(entry, ['z'], members)).toBe(false);
    });
    it('vieux payload sans participants → repli sur le nom du membre historique', () => {
        const legacy = { family_member_name: 'Léa' };
        expect(planningEntryVisible(legacy, ['a'], members)).toBe(true);
        expect(planningEntryVisible(legacy, ['b'], members)).toBe(false);
        // sans liste de membres passé, impossible de matcher → masqué
        expect(planningEntryVisible(legacy, ['a'])).toBe(false);
    });
    it('participants vides [] → même repli nom que absent', () => {
        const entry = { family_member_name: 'Tom', participants: [] };
        expect(planningEntryVisible(entry, ['b'], members)).toBe(true);
        expect(planningEntryVisible(entry, ['a'], members)).toBe(false);
    });
});
