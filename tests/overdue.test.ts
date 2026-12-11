import { describe, expect, it } from 'vitest';
import { OVERDUE_FROM, overdueItems } from '../src/lib/overdue';
import { computeSchedule, type Schedule } from '../src/lib/schedule';
import { seedHousehold, seedTasks } from '../src/lib/seed';

const hh = seedHousehold('x');
const DAY = 86_400_000;

function scheduleAt(now: string): Schedule {
  return computeSchedule({
    members: hh.members,
    tasks: seedTasks(),
    absences: [],
    startDate: hh.startDate,
    snapshots: [],
    until: new Date(new Date(now).getTime() + 40 * DAY),
    now: new Date(now),
  });
}

const NONE = new Set<string>();

describe('overdueItems', () => {
  it('Stichtag ist 07.12.2026', () => {
    expect(OVERDUE_FROM).toBe('2026-12-07');
  });

  it('liefert nichts, solange nur Perioden vor dem Stichtag beendet sind', () => {
    // Woche 30.11.–06.12. ist beendet, endet aber vor dem 07.12. und zählt nicht
    expect(overdueItems(scheduleAt('2026-12-07T00:30:00Z'), seedTasks(), NONE, new Date('2026-12-07T00:30:00Z'))).toEqual([]);
    const items = overdueItems(scheduleAt('2026-12-08T12:00:00Z'), seedTasks(), NONE, new Date('2026-12-08T12:00:00Z'));
    expect(items.some((i) => i.period.key === '2026-W49' || i.period.key === '2026-11')).toBe(false);
  });

  it('liefert beendete, nicht erledigte, zugeteilte Aufgaben', () => {
    const now = new Date('2026-12-15T12:00:00Z');
    const items = overdueItems(scheduleAt(now.toISOString()), seedTasks(), NONE, now);
    const w50 = items.filter((i) => i.period.key === '2026-W50');
    expect(w50.map((i) => i.task.id).sort()).toEqual(['kueche', 'muell', 'saugen']);
    for (const i of w50) {
      expect(i.memberId).not.toBeNull();
      expect(i.memberId).toBe(i.assignment.memberId);
    }
    const saugen = w50.find((i) => i.task.id === 'saugen')!;
    expect(saugen.windowEnd.toISOString()).toBe('2026-12-14T00:00:00.000Z');
    expect(saugen.period.startDay).toBe('2026-12-07');
  });

  it('schließt erledigte Aufgaben aus', () => {
    const now = new Date('2026-12-15T12:00:00Z');
    const items = overdueItems(scheduleAt(now.toISOString()), seedTasks(), new Set(['2026-W50_saugen']), now);
    const w50 = items.filter((i) => i.period.key === '2026-W50').map((i) => i.task.id);
    expect(w50.sort()).toEqual(['kueche', 'muell']);
  });

  it('schließt laufende Fenster aus', () => {
    // Samstag 12.12.: Wochenende und ganze Woche laufen noch
    const now = new Date('2026-12-12T12:00:00Z');
    expect(overdueItems(scheduleAt(now.toISOString()), seedTasks(), NONE, now)).toEqual([]);
  });

  it('sortiert nach Fensterende, dann Name', () => {
    const now = new Date('2027-01-02T12:00:00Z');
    const items = overdueItems(scheduleAt(now.toISOString()), seedTasks(), NONE, now);
    expect(items.length).toBeGreaterThan(0);
    for (let i = 1; i < items.length; i++) {
      expect(items[i].windowEnd.getTime()).toBeGreaterThanOrEqual(items[i - 1].windowEnd.getTime());
    }
    const monthly = items.filter((i) => i.period.cadence === 'monthly');
    expect(monthly.map((i) => i.task.name)).toEqual(['Kühlschrank putzen', 'Pappe/Glas wegbringen', 'Wohnung wischen']);
  });

  it('akzeptiert auch eine Map der Aufgaben', () => {
    const now = new Date('2026-12-15T12:00:00Z');
    const s = scheduleAt(now.toISOString());
    const byId = new Map(seedTasks().map((t) => [t.id, t]));
    expect(overdueItems(s, byId, NONE, now)).toEqual(overdueItems(s, seedTasks(), NONE, now));
  });
});
