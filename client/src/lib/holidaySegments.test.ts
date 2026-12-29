import { describe, expect, it } from 'vitest';
import {
    addNaiveDays,
    diffNaiveDays,
    naiveDay,
    segmentRanges,
    type EventSegment,
    type SegmentEvent,
} from './holidaySegments';

interface TestEvent extends SegmentEvent {
    title?: string;
}

const evt = (over: Partial<TestEvent> = {}): TestEvent => ({
    id: 'e1',
    title: 'Vacances',
    start_time: '2026-12-02T10:00:00',
    end_time: '2026-12-05T18:00:00',
    ...over,
});

// Grille de décembre 2026, semaines du lundi au dimanche (1er déc = mardi).
const DEC_2026_WEEKS = [
    ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'],
    ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'],
    ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20'],
    ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27'],
    ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'],
];

// Grille de février 2028 (année bissextile : le 29 février existe, un mardi).
const FEB_2028_WEEKS = [
    ['2028-01-31', '2028-02-01', '2028-02-02', '2028-02-03', '2028-02-04', '2028-02-05', '2028-02-06'],
    ['2028-02-07', '2028-02-08', '2028-02-09', '2028-02-10', '2028-02-11', '2028-02-12', '2028-02-13'],
    ['2028-02-14', '2028-02-15', '2028-02-16', '2028-02-17', '2028-02-18', '2028-02-19', '2028-02-20'],
    ['2028-02-21', '2028-02-22', '2028-02-23', '2028-02-24', '2028-02-25', '2028-02-26', '2028-02-27'],
    ['2028-02-28', '2028-02-29', '2028-03-01', '2028-03-02', '2028-03-03', '2028-03-04', '2028-03-05'],
];

const lanesById = (segments: EventSegment<TestEvent>[]): Record<string, number> =>
    Object.fromEntries(segments.map((s) => [s.event.id, s.lane]));

describe('naiveDay — jour local naïf, dates réelles uniquement', () => {
    it('lit la date des datetime naïfs et des clés jour', () => {
        expect(naiveDay('2026-12-02T14:30:00')).toBe('2026-12-02');
        expect(naiveDay('2026-12-02 14:30')).toBe('2026-12-02');
        expect(naiveDay('2026-12-02T14:30')).toBe('2026-12-02');
        expect(naiveDay('2026-12-02')).toBe('2026-12-02');
    });
    it('valide les vraies dates calendrier, y compris le 29 février', () => {
        expect(naiveDay('2028-02-29')).toBe('2028-02-29'); // bissextile
        expect(naiveDay('2027-02-29')).toBeNull(); // non bissextile
        expect(naiveDay('2026-02-30')).toBeNull();
        expect(naiveDay('2026-13-01')).toBeNull();
        expect(naiveDay('2026-00-10')).toBeNull();
        expect(naiveDay('2026-12-00')).toBeNull();
    });
    it('rejette les heures invalides et les chaînes illisibles', () => {
        expect(naiveDay('2026-12-02T24:00:00')).toBeNull();
        expect(naiveDay('2026-12-02T10:60:00')).toBeNull();
        expect(naiveDay('pas une date')).toBeNull();
        expect(naiveDay('')).toBeNull();
        expect(naiveDay(null)).toBeNull();
        expect(naiveDay(undefined)).toBeNull();
    });
});

describe('addNaiveDays / diffNaiveDays — arithmétique de jours naïfs', () => {
    it('ajoute et retire des jours', () => {
        expect(addNaiveDays('2026-12-02', 4)).toBe('2026-12-06');
        expect(addNaiveDays('2026-12-02', -2)).toBe('2026-11-30');
        expect(addNaiveDays('2026-12-02', 0)).toBe('2026-12-02');
    });
    it('traverse les frontières de mois, d’année et le jour bissextile', () => {
        expect(addNaiveDays('2026-12-31', 1)).toBe('2027-01-01');
        expect(addNaiveDays('2028-02-28', 1)).toBe('2028-02-29');
        expect(addNaiveDays('2028-02-29', 1)).toBe('2028-03-01');
        expect(addNaiveDays('2027-02-28', 1)).toBe('2027-03-01'); // non bissextile
        expect(diffNaiveDays('2028-02-28', '2028-03-01')).toBe(2); // 29 février compté
        expect(diffNaiveDays('2027-02-28', '2027-03-01')).toBe(1);
        expect(diffNaiveDays('2026-12-31', '2027-01-01')).toBe(1);
    });
    it('diff signée et nulle le même jour', () => {
        expect(diffNaiveDays('2026-12-02', '2026-12-06')).toBe(4);
        expect(diffNaiveDays('2026-12-06', '2026-12-02')).toBe(-4);
        expect(diffNaiveDays('2026-12-02', '2026-12-02')).toBe(0);
    });
    it('null sur entrée invalide', () => {
        expect(addNaiveDays('2026-02-30', 1)).toBeNull();
        expect(addNaiveDays('garbage', 1)).toBeNull();
        expect(addNaiveDays('2026-12-02', 1.5)).toBeNull();
        expect(diffNaiveDays('2026-12-02', 'garbage')).toBeNull();
        expect(diffNaiveDays('garbage', '2026-12-02')).toBeNull();
    });
});

describe('segmentRanges — événement d’un jour = point', () => {
    it('un seul segment point dans sa semaine, lane -1, sans consommer de lane', () => {
        const event = evt({ start_time: '2026-12-02T10:00:00', end_time: '2026-12-02T11:00:00' });
        const segments = segmentRanges([event], DEC_2026_WEEKS);
        expect(segments).toHaveLength(1);
        expect(segments[0]).toMatchObject({
            key: 'e1',
            weekIndex: 0,
            startColumn: 2, // mercredi 2 décembre
            endColumn: 2,
            lane: -1,
            kind: 'point',
            continuesBefore: false,
            continuesAfter: false,
            dayIndex: 1,
            totalDays: 1,
        });
        expect(segments[0].event).toBe(event);
    });
    it('même jour de début et de fin (heures différentes) = point, pas barre', () => {
        const segments = segmentRanges(
            [evt({ start_time: '2026-12-02T08:00:00', end_time: '2026-12-02T23:59:00' })],
            DEC_2026_WEEKS
        );
        expect(segments).toHaveLength(1);
        expect(segments[0].kind).toBe('point');
        expect(segments[0].totalDays).toBe(1);
    });
    it('point dans une semaine ultérieure : weekIndex et colonne exacts', () => {
        const segments = segmentRanges(
            [evt({ start_time: '2026-12-09T10:00:00', end_time: null })],
            DEC_2026_WEEKS
        );
        expect(segments).toHaveLength(1);
        expect(segments[0]).toMatchObject({ weekIndex: 1, startColumn: 2, endColumn: 2, kind: 'point' });
    });
    it('occurrence_id sert de clé stable (occurrences récurrentes)', () => {
        const segments = segmentRanges(
            [evt({ id: 'a1', occurrence_id: 'a1-2026-12-02', start_time: '2026-12-02T10:00:00', end_time: null })],
            DEC_2026_WEEKS
        );
        expect(segments[0].key).toBe('a1-2026-12-02');
    });
});

describe('segmentRanges — barre continue de 4 jours', () => {
    it('un seul segment barre clampé dans la semaine, bouts vrais arrondis', () => {
        const segments = segmentRanges([evt()], DEC_2026_WEEKS); // 2 → 5 décembre
        expect(segments).toHaveLength(1);
        expect(segments[0]).toMatchObject({
            key: 'e1:0',
            weekIndex: 0,
            startColumn: 2,
            endColumn: 5,
            lane: 0,
            kind: 'bar',
            continuesBefore: false,
            continuesAfter: false,
            dayIndex: 1,
            totalDays: 4,
        });
    });
    it('les dates sont inclusives : fin le 5 = le 5 est couvert', () => {
        const segments = segmentRanges(
            [evt({ start_time: '2026-12-02T00:00:00', end_time: '2026-12-05T00:00:00' })],
            DEC_2026_WEEKS
        );
        expect(segments[0].endColumn).toBe(5);
        expect(segments[0].totalDays).toBe(4);
    });
});

describe('segmentRanges — coupure de semaine', () => {
    it('une barre par semaine intersectée, continuesBefore/After et dayIndex/totalDays', () => {
        // 5 décembre (samedi, semaine 0) → 10 décembre (jeudi, semaine 1) : 6 jours.
        const segments = segmentRanges(
            [evt({ start_time: '2026-12-05T10:00:00', end_time: '2026-12-10T18:00:00' })],
            DEC_2026_WEEKS
        );
        expect(segments).toHaveLength(2);
        expect(segments[0]).toMatchObject({
            key: 'e1:0',
            weekIndex: 0,
            startColumn: 5,
            endColumn: 6,
            kind: 'bar',
            continuesBefore: false,
            continuesAfter: true, // se termine après la semaine 0 → bout cassé
            dayIndex: 1,
            totalDays: 6,
        });
        expect(segments[1]).toMatchObject({
            key: 'e1:1',
            weekIndex: 1,
            startColumn: 0,
            endColumn: 3,
            kind: 'bar',
            continuesBefore: true, // a commencé avant la semaine 1 → bout cassé
            continuesAfter: false,
            dayIndex: 3, // 5, 6, puis 7 décembre = 3e jour de l’événement
            totalDays: 6,
        });
    });
    it('un segment clampé à une seule colonne reste une barre', () => {
        // 20 décembre (dimanche, dernière colonne de la semaine 2) → 22 décembre.
        const segments = segmentRanges(
            [evt({ start_time: '2026-12-20T10:00:00', end_time: '2026-12-22T18:00:00' })],
            DEC_2026_WEEKS
        );
        expect(segments).toHaveLength(2);
        expect(segments[0]).toMatchObject({
            weekIndex: 2,
            startColumn: 6,
            endColumn: 6,
            kind: 'bar',
            continuesAfter: true,
            dayIndex: 1,
            totalDays: 3,
        });
        expect(segments[1]).toMatchObject({
            weekIndex: 3,
            startColumn: 0,
            endColumn: 1,
            continuesBefore: true,
            continuesAfter: false,
            dayIndex: 2,
            totalDays: 3,
        });
    });
});

describe('segmentRanges — drapeaux de bouts vrais (arrondis) vs cassés', () => {
    it('événement sur 3 semaines : vrais bouts aux extrémités, cassés au milieu', () => {
        // 20 décembre → 2 janvier : 14 jours, semaines 2, 3 et 4.
        const segments = segmentRanges(
            [evt({ start_time: '2026-12-20T10:00:00', end_time: '2027-01-02T18:00:00' })],
            DEC_2026_WEEKS
        );
        expect(segments).toHaveLength(3);
        expect(segments[0]).toMatchObject({
            weekIndex: 2,
            startColumn: 6,
            endColumn: 6,
            continuesBefore: false, // vrai début → arrondi
            continuesAfter: true,
            dayIndex: 1,
            totalDays: 14,
        });
        expect(segments[1]).toMatchObject({
            weekIndex: 3,
            startColumn: 0,
            endColumn: 6,
            continuesBefore: true,
            continuesAfter: true, // milieu : deux bouts cassés (« … », talon)
            dayIndex: 2,
            totalDays: 14,
        });
        expect(segments[2]).toMatchObject({
            weekIndex: 4,
            startColumn: 0,
            endColumn: 5, // 2 janvier = colonne 5
            continuesBefore: true,
            continuesAfter: false, // vraie fin → arrondi
            dayIndex: 9, // 28 décembre = 9e jour (20→28 = 8 jours écoulés)
            totalDays: 14,
        });
    });
    it('événement calé exactement sur une semaine : aucun bout cassé (égalités incluses)', () => {
        const segments = segmentRanges(
            [evt({ start_time: '2026-12-07T00:00:00', end_time: '2026-12-13T23:59:00' })],
            DEC_2026_WEEKS
        );
        expect(segments).toHaveLength(1);
        expect(segments[0]).toMatchObject({
            weekIndex: 1,
            startColumn: 0,
            endColumn: 6,
            continuesBefore: false,
            continuesAfter: false,
            dayIndex: 1,
            totalDays: 7,
        });
    });
});

describe('segmentRanges — lanes par semaine (first-fit déterministe)', () => {
    it('deux barres qui se chevauchent ont des lanes différentes, sans chevauchement elles partagent', () => {
        const a = evt({ id: 'a', start_time: '2026-12-02T10:00:00', end_time: '2026-12-04T10:00:00' }); // cols 2-4
        const b = evt({ id: 'b', start_time: '2026-12-03T10:00:00', end_time: '2026-12-05T10:00:00' }); // cols 3-5, chevauche a
        const c = evt({ id: 'c', start_time: '2026-12-05T10:00:00', end_time: '2026-12-06T10:00:00' }); // cols 5-6, chevauche b mais pas a
        const segments = segmentRanges([c, b, a], DEC_2026_WEEKS);
        expect(lanesById(segments)).toEqual({ a: 0, b: 1, c: 0 });
        // Ordre de sortie déterministe : weekIndex puis startColumn.
        expect(segments.map((s) => s.event.id)).toEqual(['a', 'b', 'c']);
    });
    it('à startColumn égal, la barre la plus longue prend la lane 0', () => {
        const long = evt({ id: 'long', start_time: '2026-12-02T10:00:00', end_time: '2026-12-06T10:00:00' }); // cols 2-6
        const short = evt({ id: 'short', start_time: '2026-12-02T10:00:00', end_time: '2026-12-03T10:00:00' }); // cols 2-3
        const segments = segmentRanges([short, long], DEC_2026_WEEKS);
        expect(lanesById(segments)).toEqual({ long: 0, short: 1 });
    });
    it('à colonnes et durée égales, la clé départage', () => {
        const f = evt({ id: 'f', start_time: '2026-12-02T10:00:00', end_time: '2026-12-03T10:00:00' });
        const g = evt({ id: 'g', start_time: '2026-12-02T10:00:00', end_time: '2026-12-03T10:00:00' });
        const segments = segmentRanges([g, f], DEC_2026_WEEKS);
        expect(lanesById(segments)).toEqual({ f: 0, g: 1 });
    });
    it('les points ne consomment pas de lane', () => {
        const point = evt({ id: 'p', start_time: '2026-12-03T10:00:00', end_time: null });
        const bar = evt({ id: 'bar', start_time: '2026-12-02T10:00:00', end_time: '2026-12-04T10:00:00' });
        const segments = segmentRanges([point, bar], DEC_2026_WEEKS);
        expect(lanesById(segments)).toEqual({ p: -1, bar: 0 });
    });
    it('les lanes sont indépendantes d’une semaine à l’autre', () => {
        const segments = segmentRanges(
            [evt({ start_time: '2026-12-05T10:00:00', end_time: '2026-12-10T18:00:00' })],
            DEC_2026_WEEKS
        );
        expect(segments.map((s) => s.lane)).toEqual([0, 0]);
    });
});

describe('segmentRanges — événement hors de toutes les semaines', () => {
    it('événement multi-jours hors grille : absent', () => {
        const segments = segmentRanges(
            [evt({ start_time: '2026-11-10T10:00:00', end_time: '2026-11-12T10:00:00' })],
            DEC_2026_WEEKS
        );
        expect(segments).toEqual([]);
    });
    it('événement d’un jour hors grille : absent', () => {
        const segments = segmentRanges(
            [evt({ start_time: '2026-11-10T10:00:00', end_time: null })],
            DEC_2026_WEEKS
        );
        expect(segments).toEqual([]);
    });
    it('entrée vide : tableau vide', () => {
        expect(segmentRanges([], DEC_2026_WEEKS)).toEqual([]);
        expect(segmentRanges([evt()], [])).toEqual([]);
    });
});

describe('segmentRanges — fin nulle', () => {
    it('end_time null ou absent = fin = début, donc un point', () => {
        for (const end of [null, undefined, ''] as const) {
            const segments = segmentRanges(
                [evt({ start_time: '2026-12-02T10:00:00', end_time: end })],
                DEC_2026_WEEKS
            );
            expect(segments).toHaveLength(1);
            expect(segments[0]).toMatchObject({ kind: 'point', totalDays: 1, dayIndex: 1, lane: -1 });
        }
    });
});

describe('segmentRanges — frontières de mois/semaine et jour bissextile', () => {
    it('frontière d’année dans une même semaine (31 déc → 2 jan)', () => {
        const segments = segmentRanges(
            [evt({ start_time: '2026-12-31T10:00:00', end_time: '2027-01-02T10:00:00' })],
            DEC_2026_WEEKS
        );
        expect(segments).toHaveLength(1);
        expect(segments[0]).toMatchObject({
            weekIndex: 4,
            startColumn: 3, // jeudi 31 décembre
            endColumn: 5, // samedi 2 janvier
            continuesBefore: false,
            continuesAfter: false,
            dayIndex: 1,
            totalDays: 3,
        });
    });
    it('barre traversant le 29 février (année bissextile)', () => {
        // 27 février → 1er mars 2028 : 27, 28, 29, 1er = 4 jours.
        const segments = segmentRanges(
            [evt({ start_time: '2028-02-27T10:00:00', end_time: '2028-03-01T10:00:00' })],
            FEB_2028_WEEKS
        );
        expect(segments).toHaveLength(2);
        expect(segments[0]).toMatchObject({
            weekIndex: 3,
            startColumn: 6,
            endColumn: 6,
            continuesBefore: false,
            continuesAfter: true,
            dayIndex: 1,
            totalDays: 4,
        });
        expect(segments[1]).toMatchObject({
            weekIndex: 4,
            startColumn: 0,
            endColumn: 2, // 28 fév (col 0), 29 fév (col 1), 1er mars (col 2)
            continuesBefore: true,
            continuesAfter: false,
            dayIndex: 2,
            totalDays: 4, // le 29 février est bien compté
        });
    });
    it('frontière de mois dans la grille de février (31 jan → 2 fév)', () => {
        const segments = segmentRanges(
            [evt({ start_time: '2028-01-31T10:00:00', end_time: '2028-02-02T10:00:00' })],
            FEB_2028_WEEKS
        );
        expect(segments).toHaveLength(1);
        expect(segments[0]).toMatchObject({
            weekIndex: 0,
            startColumn: 0, // lundi 31 janvier
            endColumn: 2, // mercredi 2 février
            totalDays: 3,
            continuesBefore: false,
            continuesAfter: false,
        });
    });
});

describe('segmentRanges — saute défensivement les entrées invalides', () => {
    it('semaine incomplète ignorée, weekIndex = position dans le tableau d’entrée', () => {
        const sixDays = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12'];
        const weeks = [DEC_2026_WEEKS[0], sixDays, DEC_2026_WEEKS[2]];
        const segments = segmentRanges(
            [evt({ start_time: '2026-12-15T10:00:00', end_time: '2026-12-16T10:00:00' })],
            weeks
        );
        expect(segments).toHaveLength(1);
        expect(segments[0]).toMatchObject({ weekIndex: 2, startColumn: 1, endColumn: 2 });
        // Un événement qui ne touche que la semaine invalide est absent.
        expect(
            segmentRanges([evt({ start_time: '2026-12-08T10:00:00', end_time: '2026-12-09T10:00:00' })], weeks)
        ).toEqual([]);
    });
    it('semaine contenant une date irréelle ignorée', () => {
        const badWeek = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-02-30'];
        const weeks = [DEC_2026_WEEKS[0], badWeek];
        expect(
            segmentRanges([evt({ start_time: '2026-12-08T10:00:00', end_time: '2026-12-09T10:00:00' })], weeks)
        ).toEqual([]);
        expect(segmentRanges([evt()], weeks)).toHaveLength(1); // semaine 0 toujours valide
    });
    it('événements invalides ignorés sans casser les valides', () => {
        const valid = evt({ id: 'valid' });
        const invalids = [
            evt({ id: 'bad-start', start_time: 'garbage' }),
            evt({ id: 'bad-end', end_time: 'not-a-date' }),
            evt({ id: 'backwards', start_time: '2026-12-10T10:00:00', end_time: '2026-12-01T10:00:00' }),
            evt({ id: '' }),
            { start_time: '2026-12-02T10:00:00' } as TestEvent, // id manquant
            null as unknown as TestEvent,
        ];
        const segments = segmentRanges([...invalids, valid], DEC_2026_WEEKS);
        expect(segments).toHaveLength(1);
        expect(segments[0].event.id).toBe('valid');
    });
    it('entrées non-tableaux : tableau vide sans jeter', () => {
        expect(segmentRanges(null as unknown as TestEvent[], DEC_2026_WEEKS)).toEqual([]);
        expect(segmentRanges([evt()], null as unknown as readonly (readonly string[])[])).toEqual([]);
    });
});
