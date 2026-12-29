import { describe, expect, it } from 'vitest';
import {
    appointmentKey,
    appointmentMemberIds,
    buildMyDay,
    buildTimeline,
    chooseHero,
    findLinkedProfile,
    firstName,
    HERO_SOON_MINUTES,
    isTimedAppointment,
    isVirtualBirthday,
    MY_DAY_CACHE_PREFIX,
    naiveMs,
    nowNaiveMs,
    overdueTasks,
    personalAppointments,
    personalTasks,
    readMyDayCache,
    soonMinutes,
    writeMyDayCache,
    type MyDayAppointment,
    type MyDayMember,
    type MyDayTask,
} from './myDay';

// Mer 2 déc 2026, 15:30 heure locale — le « maintenant » des tests.
const NOW = new Date(2026, 11, 2, 15, 30, 0);
const TODAY = '2026-12-02';

const ME: MyDayMember = { id: 'm-me', name: 'Léa Martin', color: '#DC4A60', linked_user_id: 'user-1' };
const MOM: MyDayMember = { id: 'm-mom', name: 'Camille', color: '#2E86AB', linked_user_id: 'user-2' };
const NO_LINK: MyDayMember = { id: 'm-kid', name: 'Noé', color: '#F18F01', linked_user_id: null };

const apt = (over: Partial<MyDayAppointment> = {}): MyDayAppointment => ({
    id: 'a1',
    title: 'Dentiste',
    start_time: `${TODAY}T16:00:00`,
    end_time: `${TODAY}T17:00:00`,
    family_member_ids: [ME.id],
    ...over,
});

const task = (over: Partial<MyDayTask> = {}): MyDayTask => ({
    id: 't1',
    title: 'Devoirs',
    is_completed: false,
    due_date: TODAY,
    created_at: '2026-11-30T09:00:00',
    assigned_to: [ME.id],
    ...over,
});

describe('findLinkedProfile', () => {
    it('trouve le profil dont linked_user_id est le compte connecté', () => {
        expect(findLinkedProfile([MOM, ME], 'user-1')).toEqual(ME);
        expect(findLinkedProfile([MOM, ME], 'user-2')).toEqual(MOM);
    });
    it('null quand aucun profil ne pointe sur le compte', () => {
        expect(findLinkedProfile([MOM, NO_LINK], 'user-1')).toBeNull();
    });
    it('null sans compte connecté', () => {
        expect(findLinkedProfile([ME], undefined)).toBeNull();
        expect(findLinkedProfile([ME], null)).toBeNull();
    });
});

describe('firstName', () => {
    it('premier mot du nom', () => {
        expect(firstName('Léa Martin')).toBe('Léa');
        expect(firstName('Camille')).toBe('Camille');
        expect(firstName('  Jean  Pierre  ')).toBe('Jean');
    });
    it('vide pour un nom absent', () => {
        expect(firstName('')).toBe('');
        expect(firstName(null)).toBe('');
        expect(firstName(undefined)).toBe('');
    });
});

describe('naiveMs — heures locales naïves, jamais converties en UTC', () => {
    it('lit le mur local sur une échelle UTC (même astuce que naiveDateTimeMs)', () => {
        expect(naiveMs('2026-12-02T14:30:00')).toBe(Date.UTC(2026, 11, 2, 14, 30, 0));
        expect(naiveMs('2026-12-02T14:30')).toBe(Date.UTC(2026, 11, 2, 14, 30, 0));
        expect(naiveMs('2026-12-02 14:30:00')).toBe(Date.UTC(2026, 11, 2, 14, 30, 0));
    });
    it('nowNaiveMs met l’horloge locale sur la même échelle', () => {
        expect(nowNaiveMs(NOW)).toBe(Date.UTC(2026, 11, 2, 15, 30, 0));
        // La différence entre deux valeurs naïves est juste, quel que soit le fuseau.
        expect(naiveMs('2026-12-02T16:00:00')! - nowNaiveMs(NOW)).toBe(30 * 60000);
    });
    it('null si invalide ou absent', () => {
        expect(naiveMs('')).toBeNull();
        expect(naiveMs(null)).toBeNull();
        expect(naiveMs(undefined)).toBeNull();
        expect(naiveMs('pas une date')).toBeNull();
        expect(naiveMs('2026-12-02')).toBeNull();
    });
});

describe('personalAppointments', () => {
    it('garde les rdv du profil, datés du jour', () => {
        const list = [apt(), apt({ id: 'a2', family_member_ids: [ME.id, MOM.id] })];
        expect(personalAppointments(list, ME.id, TODAY).map((a) => a.id)).toEqual(['a1', 'a2']);
    });
    it('exclut les anniversaires virtuels (kind: birthday), même assignés au profil', () => {
        const birthday = apt({ id: 'b1', kind: 'birthday', is_all_day: true, start_time: `${TODAY}T00:00:00` });
        expect(isVirtualBirthday(birthday)).toBe(true);
        expect(personalAppointments([birthday, apt()], ME.id, TODAY).map((a) => a.id)).toEqual(['a1']);
    });
    it('exclut les rdv des autres membres et des autres jours', () => {
        const other = apt({ id: 'a2', family_member_ids: [MOM.id] });
        const tomorrow = apt({ id: 'a3', start_time: '2026-12-03T09:00:00' });
        expect(personalAppointments([other, tomorrow, apt()], ME.id, TODAY).map((a) => a.id)).toEqual(['a1']);
    });
    it('repli sur family_members_data quand family_member_ids est absent', () => {
        const legacy = apt({ id: 'a9', family_member_ids: undefined, family_members_data: [{ id: ME.id, name: 'Léa', color: '#DC4A60' }] });
        expect(appointmentMemberIds(legacy)).toEqual([ME.id]);
        expect(personalAppointments([legacy], ME.id, TODAY)).toHaveLength(1);
        expect(personalAppointments([legacy], MOM.id, TODAY)).toHaveLength(0);
    });
});

describe('personalTasks', () => {
    it('garde les tâches assignées au profil, non cochées', () => {
        const list = [task(), task({ id: 't2', assigned_to: [ME.id, MOM.id] })];
        expect(personalTasks(list, ME.id).map((t) => t.id)).toEqual(['t1', 't2']);
    });
    it('exclut les cochées et les tâches des autres', () => {
        const done = task({ id: 't2', is_completed: true });
        const other = task({ id: 't3', assigned_to: [MOM.id] });
        const unassigned = task({ id: 't4', assigned_to: [] });
        expect(personalTasks([done, other, unassigned, task()], ME.id).map((t) => t.id)).toEqual(['t1']);
    });
});

describe('isTimedAppointment', () => {
    it('un rdv toute la journée n’est pas « timed »', () => {
        expect(isTimedAppointment(apt({ is_all_day: true, start_time: `${TODAY}T00:00` }))).toBe(false);
        expect(isTimedAppointment(apt())).toBe(true);
    });
});

describe('chooseHero — choix déterministe documenté', () => {
    it('le prochain rdv timed du jour (à venir)', () => {
        const hero = chooseHero({
            appointments: [apt({ id: 'a-late', start_time: `${TODAY}T18:00:00` }), apt()],
            tasks: [task()],
            profileId: ME.id,
            now: NOW,
        });
        expect(hero).toMatchObject({ kind: 'appointment', key: 'a1' });
    });
    it('un rdv en cours (commencé, pas fini) est « Maintenant »', () => {
        const ongoing = apt({ id: 'a-now', start_time: `${TODAY}T15:00:00`, end_time: `${TODAY}T16:00:00` });
        const hero = chooseHero({ appointments: [ongoing, apt()], tasks: [], profileId: ME.id, now: NOW });
        expect(hero).toMatchObject({ kind: 'appointment', key: 'a-now' });
    });
    it('un rdv terminé n’est pas choisi', () => {
        const finished = apt({ id: 'a-done', start_time: `${TODAY}T14:00:00`, end_time: `${TODAY}T15:00:00` });
        const hero = chooseHero({ appointments: [finished], tasks: [task()], profileId: ME.id, now: NOW });
        expect(hero).toMatchObject({ kind: 'task', key: 't1' });
    });
    it('un rdv sans heure de fin est « pas fini » tant que son début est à venir ; dépassé, il ne l’est plus', () => {
        const noEnd = apt({ id: 'a-noend', end_time: undefined, start_time: `${TODAY}T16:00:00` });
        expect(chooseHero({ appointments: [noEnd], tasks: [], profileId: ME.id, now: NOW })).toMatchObject({ key: 'a-noend' });
        const late = new Date(2026, 11, 2, 17, 0, 0);
        expect(chooseHero({ appointments: [noEnd], tasks: [], profileId: ME.id, now: late })).toBeNull();
    });
    it('jamais de rdv toute la journée ni d’anniversaire en hero', () => {
        const allDay = apt({ id: 'a-allday', is_all_day: true, start_time: `${TODAY}T00:00`, end_time: `${TODAY}T23:59` });
        const birthday = apt({ id: 'b1', kind: 'birthday', is_all_day: true, start_time: `${TODAY}T00:00:00` });
        expect(chooseHero({ appointments: [allDay, birthday], tasks: [], profileId: ME.id, now: NOW })).toBeNull();
    });
    it('à défaut de rdv, la première tâche en retard… non : due AUJOURD’HUI, created_at puis id', () => {
        const newest = task({ id: 't-new', created_at: '2026-12-01T09:00:00' });
        const oldest = task({ id: 't-old', created_at: '2026-11-20T09:00:00' });
        const hero = chooseHero({ appointments: [], tasks: [newest, oldest], profileId: ME.id, now: NOW });
        expect(hero).toMatchObject({ kind: 'task', key: 't-old' });
    });
    it('une tâche due un autre jour ou en retard n’est pas le hero', () => {
        const tomorrow = task({ id: 't-demain', due_date: '2026-12-03' });
        const late = task({ id: 't-late', due_date: '2026-11-30' });
        const noDate = task({ id: 't-nodate', due_date: null });
        expect(chooseHero({ appointments: [], tasks: [tomorrow, late, noDate], profileId: ME.id, now: NOW })).toBeNull();
    });
    it('null quand rien ne convient', () => {
        expect(chooseHero({ appointments: [], tasks: [], profileId: ME.id, now: NOW })).toBeNull();
    });
});

describe('buildTimeline — ordre déterministe documenté', () => {
    it('rdv par heure naive croissante ; les toute-journée (00:00) ouvrent la journée', () => {
        const items = buildTimeline({
            appointments: [
                apt({ id: 'a-pm', start_time: `${TODAY}T18:00:00` }),
                apt({ id: 'a-allday', is_all_day: true, start_time: `${TODAY}T00:00`, end_time: `${TODAY}T23:59` }),
                apt({ id: 'a-am', start_time: `${TODAY}T09:00:00` }),
            ],
            tasks: [],
            profileId: ME.id,
            now: NOW,
        });
        expect(items.map((i) => i.key)).toEqual(['a-allday', 'a-am', 'a-pm']);
    });
    it('tâches sans heure APRÈS tous les rdv (fin de journée), created_at puis id', () => {
        const items = buildTimeline({
            appointments: [apt({ id: 'a-pm', start_time: `${TODAY}T18:00:00` })],
            tasks: [
                task({ id: 't-new', created_at: '2026-12-01T09:00:00' }),
                task({ id: 't-old', created_at: '2026-11-20T09:00:00' }),
            ],
            profileId: ME.id,
            now: NOW,
        });
        expect(items.map((i) => i.key)).toEqual(['a-pm', 't-old', 't-new']);
    });
    it('à heure égale : titre puis clé', () => {
        const items = buildTimeline({
            appointments: [
                apt({ id: 'a2', title: 'B', start_time: `${TODAY}T16:00:00` }),
                apt({ id: 'a1', title: 'A', start_time: `${TODAY}T16:00:00` }),
            ],
            tasks: [],
            profileId: ME.id,
            now: NOW,
        });
        expect(items.map((i) => i.key)).toEqual(['a1', 'a2']);
    });
    it('exclut le hero (déjà mis en avant) via excludeKey', () => {
        const items = buildTimeline({
            appointments: [apt(), apt({ id: 'a2', start_time: `${TODAY}T18:00:00` })],
            tasks: [task()],
            profileId: ME.id,
            now: NOW,
            excludeKey: 'a1',
        });
        expect(items.map((i) => i.key)).toEqual(['a2', 't1']);
    });
    it('ignore anniversaires, rdv des autres, tâches cochées ou d’un autre jour', () => {
        const items = buildTimeline({
            appointments: [
                apt({ id: 'b1', kind: 'birthday' }),
                apt({ id: 'a-other', family_member_ids: [MOM.id] }),
                apt(),
            ],
            tasks: [
                task({ id: 't-done', is_completed: true }),
                task({ id: 't-tomorrow', due_date: '2026-12-03' }),
                task({ id: 't-late', due_date: '2026-11-30' }),
                task(),
            ],
            profileId: ME.id,
            now: NOW,
        });
        expect(items.map((i) => i.key)).toEqual(['a1', 't1']);
    });
    it('utilise occurrence_id comme clé stable des occurrences récurrentes', () => {
        const recurring = apt({ id: 'a1', occurrence_id: 'a1-2026-12-02' });
        expect(appointmentKey(recurring)).toBe('a1-2026-12-02');
        const items = buildTimeline({ appointments: [recurring], tasks: [], profileId: ME.id, now: NOW });
        expect(items.map((i) => i.key)).toEqual(['a1-2026-12-02']);
    });
});

describe('overdueTasks — section « En retard », masquée quand vide', () => {
    it('tâches personnelles en retard, date d’échéance croissante', () => {
        const list = [
            task({ id: 't-recent', due_date: '2026-12-01' }),
            task({ id: 't-old', due_date: '2026-11-20' }),
            task({ id: 't-today', due_date: TODAY }),
        ];
        expect(overdueTasks(list, ME.id, NOW).map((t) => t.id)).toEqual(['t-old', 't-recent']);
    });
    it('vide (section masquée) quand rien en retard', () => {
        expect(overdueTasks([task()], ME.id, NOW)).toEqual([]);
        expect(overdueTasks([], ME.id, NOW)).toEqual([]);
    });
    it('ignore les cochées, les autres membres et les sans-échéance', () => {
        const list = [
            task({ id: 't-done', due_date: '2026-11-20', is_completed: true }),
            task({ id: 't-other', due_date: '2026-11-20', assigned_to: [MOM.id] }),
            task({ id: 't-nodate', due_date: null }),
        ];
        expect(overdueTasks(list, ME.id, NOW)).toEqual([]);
    });
});

describe('soonMinutes — « dans X min » quand proche', () => {
    const nowMs = nowNaiveMs(NOW);
    it('dans 30 min → 30', () => {
        expect(soonMinutes(naiveMs(`${TODAY}T16:00:00`), nowMs)).toBe(30);
    });
    it(`au-delà de ${HERO_SOON_MINUTES} min → null`, () => {
        expect(soonMinutes(naiveMs(`${TODAY}T17:00:00`), nowMs)).toBeNull();
    });
    it('commencé ou en cours → null (pas de « dans 0 min »)', () => {
        expect(soonMinutes(naiveMs(`${TODAY}T15:30:00`), nowMs)).toBeNull();
        expect(soonMinutes(naiveMs(`${TODAY}T15:00:00`), nowMs)).toBeNull();
    });
    it('heure illisible → null', () => {
        expect(soonMinutes(null, nowMs)).toBeNull();
    });
});

describe('buildMyDay — vue complète et états vides', () => {
    it('sans profil lié : vue vide expliquée, jamais de repli sur toute la famille', () => {
        const view = buildMyDay({
            members: [MOM, NO_LINK],
            appointments: [apt({ family_member_ids: [MOM.id] })],
            tasks: [task({ assigned_to: [MOM.id] })],
            userId: 'user-1',
            now: NOW,
        });
        expect(view.profile).toBeNull();
        expect(view.hero).toBeNull();
        expect(view.timeline).toEqual([]);
        expect(view.overdue).toEqual([]);
        expect(view.isEmpty).toBe(true);
    });
    it('profil lié sans rien aujourd’hui : état vide expliqué', () => {
        const view = buildMyDay({
            members: [ME],
            appointments: [apt({ family_member_ids: [MOM.id] })],
            tasks: [task({ assigned_to: [MOM.id] })],
            userId: 'user-1',
            now: NOW,
        });
        expect(view.profile).toEqual(ME);
        expect(view.isEmpty).toBe(true);
    });
    it('vue complète : hero, timeline sans le hero, retard', () => {
        const view = buildMyDay({
            members: [ME, MOM],
            appointments: [apt(), apt({ id: 'a2', start_time: `${TODAY}T18:00:00` })],
            tasks: [task(), task({ id: 't-late', due_date: '2026-11-30' })],
            userId: 'user-1',
            now: NOW,
        });
        expect(view.isEmpty).toBe(false);
        expect(view.hero).toMatchObject({ kind: 'appointment', key: 'a1' });
        expect(view.timeline.map((i) => i.key)).toEqual(['a2', 't1']);
        expect(view.overdue.map((t) => t.id)).toEqual(['t-late']);
    });
    it('seulement des tâches en retard : pas vide, pas de hero, section retard remplie', () => {
        const view = buildMyDay({
            members: [ME],
            appointments: [],
            tasks: [task({ id: 't-late', due_date: '2026-11-30' })],
            userId: 'user-1',
            now: NOW,
        });
        expect(view.isEmpty).toBe(false);
        expect(view.hero).toBeNull();
        expect(view.timeline).toEqual([]);
        expect(view.overdue).toHaveLength(1);
    });
});

describe('cache local (cached-first)', () => {
    const fakeStorage = () => {
        const map = new Map<string, string>();
        return {
            getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
            setItem: (k: string, v: string) => void map.set(k, v),
            map,
        };
    };

    it('aller-retour par compte', () => {
        const storage = fakeStorage();
        const value = { members: [ME], appointments: [apt()], tasks: [task()], savedAt: 42 };
        writeMyDayCache(storage, 'user-1', value);
        expect(storage.map.has(MY_DAY_CACHE_PREFIX + 'user-1')).toBe(true);
        expect(readMyDayCache(storage, 'user-1')).toEqual(value);
        // Un autre compte ne lit pas le cache du premier.
        expect(readMyDayCache(storage, 'user-2')).toBeNull();
    });
    it('JSON corrompu ou forme inattendue → null', () => {
        const storage = fakeStorage();
        storage.setItem(MY_DAY_CACHE_PREFIX + 'user-1', '{pas du json');
        expect(readMyDayCache(storage, 'user-1')).toBeNull();
        storage.setItem(MY_DAY_CACHE_PREFIX + 'user-1', JSON.stringify({ members: 'non' }));
        expect(readMyDayCache(storage, 'user-1')).toBeNull();
        expect(readMyDayCache(storage, 'user-absent')).toBeNull();
    });
    it('un stockage qui refuse (navigation privée) ne jette pas', () => {
        const refusing = {
            getItem: () => null,
            setItem: () => { throw new Error('denied'); },
        };
        expect(() => writeMyDayCache(refusing, 'user-1', { members: [], appointments: [], tasks: [], savedAt: 0 })).not.toThrow();
    });
});
