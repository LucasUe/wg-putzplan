import { describe, expect, it } from 'vitest';
import { planReminders, type ReminderInput } from '../scripts/reminder-logic';
import { seedHousehold, seedTasks } from '../src/lib/seed';
import { defaultReminders } from '../src/lib/reminders';
import type { TaskReminders } from '../src/lib/types';

const hh = seedHousehold('x');
const base = (now: string, overrides: Partial<ReminderInput> = {}): ReminderInput => ({
  now: new Date(now),
  members: hh.members,
  tasks: seedTasks(),
  absences: [],
  startDate: hh.startDate,
  snapshots: [],
  completions: [],
  sentKeys: new Set(),
  lastAssignments: {},
  ...overrides,
});

// Seit 25.10.2026 gilt in Irland Winterzeit GMT (UTC+0): 17:00 (irische Zeit) = 17:00 UTC. Woche KW45 = Mo 02.11. – So 08.11.
const rule = (r: ReturnType<typeof planReminders>, prefix: string) => r.messages.filter((m) => m.key.startsWith(prefix));

describe('Erinnerungen (Europe/Dublin, irische Zeit)', () => {
  it('Wochenend-Aufgaben offen: Fr/Sa/So 17:00 und So 20:00, abhakbar', () => {
    for (const at of ['2026-11-06T17:00:00Z', '2026-11-07T17:00:00Z', '2026-11-08T17:00:00Z', '2026-11-08T20:00:00Z']) {
      const we = rule(planReminders(base(at)), 'we-2026-W45-');
      expect(we, at).toHaveLength(2);
      expect(we.every((m) => m.canComplete), at).toBe(true);
      expect(new Set(we.map((m) => m.taskId))).toEqual(new Set(['saugen', 'kueche']));
    }
    const fri = rule(planReminders(base('2026-11-06T17:00:00Z')), 'we-2026-W45-saugen-')[0];
    expect(fri.body).toBe('🧹 Saugen ist noch offen – bis So 08.11. 23:59');
    expect(fri.key).toBe(`we-2026-W45-saugen-${fri.memberId}-2026-11-06T17`);
    expect(fri.periodKey).toBe('2026-W45');
  });

  it('Wochenend-Aufgaben: an anderen Tagen und Zeiten nichts', () => {
    for (const at of ['2026-11-05T17:00:00Z', '2026-11-06T10:00:00Z', '2026-11-06T16:30:00Z', '2026-11-02T17:00:00Z', '2026-11-07T23:00:00Z', '2026-11-07T08:30:00Z']) {
      expect(rule(planReminders(base(at)), 'we-'), at).toHaveLength(0);
    }
  });

  it('abgehakte Wochenend-Aufgabe: keine weiteren Nachrichten', () => {
    const done = [{ id: '2026-W45_saugen', periodKey: '2026-W45', taskId: 'saugen', doneBy: 'paul', doneAt: '2026-11-06T12:00:00Z' }];
    for (const at of ['2026-11-06T17:00:00Z', '2026-11-07T17:00:00Z', '2026-11-08T20:00:00Z']) {
      const we = rule(planReminders(base(at, { completions: done })), 'we-');
      expect(we.map((m) => m.taskId), at).toEqual(['kueche']);
    }
  });

  it('Müll: Mo/Mi/Fr/So 17:00 ohne Abhak-Funktion, Di/Do/Sa nichts', () => {
    for (const at of ['2026-11-02T17:00:00Z', '2026-11-04T17:00:00Z', '2026-11-06T17:00:00Z', '2026-11-08T17:00:00Z']) {
      const wk = rule(planReminders(base(at)), 'wk-2026-W45-muell-');
      expect(wk, at).toHaveLength(1);
      expect(wk[0].canComplete).toBe(false);
    }
    const mon = rule(planReminders(base('2026-11-02T17:00:00Z')), 'wk-')[0];
    expect(mon.body).toBe('🗑️ Müll runterbringen: Diese Woche bist du dran (Mo 02.11. – So 08.11. 23:59)');
    for (const at of ['2026-11-03T17:00:00Z', '2026-11-05T17:00:00Z', '2026-11-07T17:00:00Z']) {
      expect(rule(planReminders(base(at)), 'wk-'), at).toHaveLength(0);
    }
    const done = [{ id: '2026-W45_muell', periodKey: '2026-W45', taskId: 'muell', doneBy: 'lucas', doneAt: '2026-11-03T12:00:00Z' }];
    expect(rule(planReminders(base('2026-11-04T17:00:00Z', { completions: done })), 'wk-')).toHaveLength(0);
  });

  it('verspäteter Lauf: holt bis 8 h nach, Dedup verhindert Doppelte, Nachtruhe 22–8 Uhr', () => {
    const late = planReminders(base('2026-11-06T21:40:00Z')); // Fr 21:40 (irische Zeit), 4,7 h nach 17:00
    expect(rule(late, 'we-2026-W45-')).toHaveLength(2);
    expect(rule(late, 'wk-2026-W45-')).toHaveLength(1);
    const again = planReminders(base('2026-11-06T21:55:00Z', { sentKeys: new Set(late.messages.map((m) => m.key)) }));
    expect(again.messages).toHaveLength(0);
    const night = planReminders(base('2026-11-06T22:30:00Z')); // Fr 22:30: Nachtruhe
    expect(rule(night, 'we-')).toHaveLength(0);
    expect(rule(night, 'wk-')).toHaveLength(0);
    const nextMorning = planReminders(base('2026-11-07T09:00:00Z')); // Sa 09:00: Fr 17:00 ist > 8 h her
    expect(rule(nextMorning, 'we-')).toHaveLength(0);
  });

  it('mehrere verpasste Termine: pro Aufgabe nur der jüngste', () => {
    const r = planReminders(base('2026-11-08T21:30:00Z')); // So 21:30: 17:00 und 20:00 sind beide fällig
    const we = rule(r, 'we-');
    expect(we).toHaveLength(2);
    expect(we.every((m) => m.key.endsWith('2026-11-08T20'))).toBe(true);
  });

  it('Sonntag 20:30: nur der 20:00-Termin, nicht nochmal 17:00', () => {
    const r = planReminders(base('2026-11-08T20:30:00Z'));
    const we = rule(r, 'we-');
    expect(we).toHaveLength(2);
    expect(we.every((m) => m.key.endsWith('2026-11-08T20'))).toBe(true);
  });

  it('1. des Monats 10:00: Monatsaufgaben, abhakbar', () => {
    const r = planReminders(base('2026-11-01T10:00:00Z'));
    const mo = rule(r, 'mo-start-2026-11-');
    expect(mo).toHaveLength(3);
    expect(mo.every((m) => m.canComplete)).toBe(true);
  });

  it('3 Tage vor Monatsende (28.11. 10:00): nur offene Monatsaufgaben', () => {
    expect(rule(planReminders(base('2026-11-28T10:00:00Z')), 'mo-end-')).toHaveLength(3);
    expect(rule(planReminders(base('2026-11-27T10:00:00Z')), 'mo-end-')).toHaveLength(0);
    const done = [{ id: '2026-11_wischen', periodKey: '2026-11', taskId: 'wischen', doneBy: 'paul', doneAt: '2026-11-10T12:00:00Z' }];
    expect(rule(planReminders(base('2026-11-28T10:00:00Z', { completions: done })), 'mo-end-')).toHaveLength(2);
  });

  it('Umverteilung: "Neu zugeteilt" an die neue Person, wenn sich die Zuteilung gegenüber dem Stand ändert', () => {
    // Stand zuerst ermitteln, dann einen Eintrag absichtlich anders melden
    const first = planReminders(base('2026-11-03T12:00:00Z'));
    const w45 = first.schedule.weekly.find((p) => p.period.key === '2026-W45')!;
    const saugen = w45.assignments.find((a) => a.taskId === 'saugen')!;
    const other = hh.members.find((m) => m.id !== saugen.memberId)!.id;
    const prev: Record<string, Record<string, string | null>> = {
      '2026-W45': Object.fromEntries(w45.assignments.map((a) => [a.taskId, a.taskId === 'saugen' ? other : a.memberId])),
    };
    const r = planReminders(base('2026-11-03T12:00:00Z', { lastAssignments: prev }));
    const neu = r.messages.filter((m) => m.title === 'Neu zugeteilt');
    expect(neu).toHaveLength(1);
    expect(neu[0].memberId).toBe(saugen.memberId);
    expect(neu[0].body).toContain('Saugen');
  });

  it('Zeitumstellung: Sonntag 25.10. 17:00 (irische Zeit, GMT = 17:00 UTC) wird korrekt erkannt', () => {
    const r = planReminders(base('2026-10-25T17:00:00Z', { startDate: '2026-10-19' }));
    const keys = r.messages.map((m) => m.key);
    expect(keys.filter((k) => k.startsWith('we-2026-W43-') && k.endsWith('2026-10-25T17'))).toHaveLength(2);
    expect(keys.filter((k) => k.startsWith('wk-2026-W43-muell-') && k.endsWith('2026-10-25T17'))).toHaveLength(1);
  });

  it('Snapshots nur für beendete Perioden (laufende Periode bleibt live)', () => {
    const r = planReminders(base('2026-11-03T12:00:00Z'));
    const keys = r.newSnapshots.map((s) => `${s.cadence}:${s.periodKey}`);
    expect(keys).toContain('weekly:2026-W44');
    expect(keys).not.toContain('weekly:2026-W45');
    expect(keys).toContain('monthly:2026-10');
    expect(keys).not.toContain('monthly:2026-11');
  });
});

describe('Erinnerungen pro Aufgabe einstellbar', () => {
  const withReminders = (taskId: string, reminders: TaskReminders) =>
    seedTasks().map((t) => (t.id === taskId ? { ...t, reminders } : t));
  const forTask = (r: ReturnType<typeof planReminders>, taskId: string) => r.messages.filter((m) => m.taskId === taskId);

  it('Standard entspricht dem bisherigen Verhalten', () => {
    const tasks = seedTasks();
    expect(defaultReminders(tasks.find((t) => t.id === 'saugen')!).slots).toEqual([
      { day: 5, time: '17:00' }, { day: 6, time: '17:00' }, { day: 7, time: '17:00' }, { day: 7, time: '20:00' },
    ]);
    expect(defaultReminders(tasks.find((t) => t.id === 'wischen')!).slots).toEqual([{ day: 1, time: '10:00' }, { day: -2, time: '10:00' }]);
    // Ausdrücklich gesetzter Standard erzeugt dieselben Schlüssel wie kein Eintrag
    const explicit = withReminders('saugen', defaultReminders({ window: 'weekend' }));
    const a = forTask(planReminders(base('2026-11-06T17:00:00Z')), 'saugen').map((m) => m.key);
    const b = forTask(planReminders(base('2026-11-06T17:00:00Z', { tasks: explicit })), 'saugen').map((m) => m.key);
    expect(b).toEqual(a);
  });

  it('eigener Termin: Saugen nur Sa 10:30 -> Key endet auf T1030, nur zu diesem Termin', () => {
    const tasks = withReminders('saugen', { enabled: true, withButtons: true, slots: [{ day: 6, time: '10:30' }] });
    const sat = forTask(planReminders(base('2026-11-07T10:30:00Z', { tasks })), 'saugen');
    expect(sat).toHaveLength(1);
    expect(sat[0].key).toMatch(/^r-2026-W45-saugen-.*-2026-11-07T1030$/);
    expect(sat[0].canComplete).toBe(true);
    for (const at of ['2026-11-06T17:00:00Z', '2026-11-07T10:00:00Z', '2026-11-08T17:00:00Z', '2026-11-08T20:00:00Z']) {
      expect(forTask(planReminders(base(at, { tasks })), 'saugen'), at).toHaveLength(0);
    }
  });

  it('enabled=false -> keine Termine', () => {
    const tasks = withReminders('saugen', { ...defaultReminders({ window: 'weekend' }), enabled: false });
    for (const at of ['2026-11-06T17:00:00Z', '2026-11-08T20:00:00Z']) {
      expect(forTask(planReminders(base(at, { tasks })), 'saugen'), at).toHaveLength(0);
      expect(forTask(planReminders(base(at, { tasks })), 'kueche'), at).toHaveLength(1);
    }
  });

  it('withButtons=false -> canComplete false', () => {
    const tasks = withReminders('saugen', { ...defaultReminders({ window: 'weekend' }), withButtons: false });
    const m = forTask(planReminders(base('2026-11-06T17:00:00Z', { tasks })), 'saugen');
    expect(m).toHaveLength(1);
    expect(m[0].canComplete).toBe(false);
  });

  it('monatlich: day=0 -> letzter Tag, day=15 -> 15.', () => {
    const tasks = withReminders('wischen', { enabled: true, withButtons: true, slots: [{ day: 0, time: '10:00' }, { day: 15, time: '10:00' }] });
    const last = forTask(planReminders(base('2026-11-30T10:00:00Z', { tasks })), 'wischen');
    expect(last).toHaveLength(1);
    expect(last[0].key).toMatch(/-2026-11-30T10$/);
    const mid = forTask(planReminders(base('2026-11-15T10:00:00Z', { tasks })), 'wischen');
    expect(mid).toHaveLength(1);
    expect(mid[0].key).toMatch(/-2026-11-15T10$/);
    expect(forTask(planReminders(base('2026-11-01T10:00:00Z', { tasks })), 'wischen')).toHaveLength(0);
  });

  it('wöchentlicher Termin außerhalb des Fensters (Wochenende mit Di) wird ignoriert', () => {
    const tasks = withReminders('saugen', { enabled: true, withButtons: true, slots: [{ day: 2, time: '17:00' }] });
    expect(forTask(planReminders(base('2026-11-03T17:00:00Z', { tasks })), 'saugen')).toHaveLength(0);
  });
});

describe('Erinnerungen für Aufgaben alle 2 Wochen', () => {
  it('14-tägige Wochenend-Aufgabe: Termine nur in aktiven Wochen', () => {
    const fenster = { ...seedTasks()[0], id: 'fenster', name: 'Fenster', icon: '🪟', window: 'weekend' as const, everyWeeks: 2 as const, anchorWeek: '2026-11-09' };
    const tasks = [...seedTasks(), fenster];
    const at = (iso: string) => planReminders(base(iso, { tasks })).messages.filter((m) => m.taskId === 'fenster');
    expect(at('2026-11-06T17:00:00Z')).toHaveLength(0); // vor anchor
    expect(at('2026-11-13T17:00:00Z')).toHaveLength(1); // KW46 aktiv
    expect(at('2026-11-20T17:00:00Z')).toHaveLength(0); // KW47 nicht aktiv
    expect(at('2026-11-27T17:00:00Z')).toHaveLength(1); // KW48 aktiv
  });
});


describe('Überfällige Aufgaben (Erinnerungen)', () => {
  // KW50: Mo 07.12. – So 13.12.; Fenster der Wochen-Aufgaben endet Mo 14.12. 00:00 (Winterzeit = UTC)
  const od = (r: ReturnType<typeof planReminders>, taskId?: string) =>
    r.messages.filter((m) => m.key.startsWith('od-') && (taskId === undefined || m.taskId === taskId));
  const holder = (r: ReturnType<typeof planReminders>, periodKey: string, taskId: string) => {
    const ps = [...r.schedule.weekly, ...r.schedule.monthly].find((p) => p.period.key === periodKey)!;
    return ps.assignments.find((a) => a.taskId === taskId)!.memberId!;
  };

  it('Wochen-Aufgabe: am Tag danach ab 18:00 mit od-Schlüssel, nicht davor', () => {
    expect(od(planReminders(base('2026-12-14T17:00:00Z')), 'muell')).toHaveLength(0);
    const r = planReminders(base('2026-12-14T18:05:00Z'));
    const m = od(r, 'muell');
    expect(m).toHaveLength(1);
    expect(m[0].key).toBe(`od-2026-W50-muell-${holder(r, '2026-W50', 'muell')}-2026-12-14`);
    expect(m[0].body).toBe('⚠️ Überfällig: 🗑️ Müll runterbringen (KW 50 · Mo 07.12. – So 13.12.) ist noch nicht erledigt');
    expect(m[0].title).toBe('WG-Putzplan');
    expect(m[0].tag).toBe('od-2026-W50-muell');
    expect(m[0].url).toBe('./#/overview');
    expect(m[0].periodKey).toBe('2026-W50');
    expect(m[0].taskId).toBe('muell');
    expect(m[0].taskName).toBe('Müll runterbringen');
    expect(m[0].canComplete).toBe(true);
  });

  it('bereits gesendeter od-Schlüssel wird nicht erneut gesendet', () => {
    const first = planReminders(base('2026-12-14T18:05:00Z'));
    const keys = new Set(od(first).map((m) => m.key));
    expect(od(first).length).toBeGreaterThan(0);
    const again = planReminders(base('2026-12-14T18:35:00Z', { sentKeys: keys }));
    expect(od(again)).toHaveLength(0);
  });

  it('Nachtruhe: um 23:00 keine überfälligen Erinnerungen', () => {
    expect(od(planReminders(base('2026-12-14T23:00:00Z')))).toHaveLength(0);
  });

  it('Monats-Aufgabe: Samstag 11:05 ja, Dienstag 11:05 nein', () => {
    // Dezember endet am 31.12.; Fenster endet 01.01. 00:00
    const sat = od(planReminders(base('2027-01-02T11:05:00Z')));
    const monthly = sat.filter((m) => m.periodKey === '2026-12');
    expect(monthly).toHaveLength(3);
    expect(monthly.every((m) => m.key.endsWith('-2027-01-02'))).toBe(true);
    expect(monthly.find((m) => m.taskId === 'wischen')!.body).toBe(
      '⚠️ Überfällig: 🧽 Wohnung wischen (Dezember 2026) ist noch nicht erledigt',
    );
    const tue = od(planReminders(base('2027-01-05T11:05:00Z')));
    expect(tue.filter((m) => m.periodKey === '2026-12')).toHaveLength(0);
  });

  it('erledigt: keine Erinnerung mehr', () => {
    const done = [{ id: '2026-W50_muell', periodKey: '2026-W50', taskId: 'muell', doneBy: 'paul', doneAt: '2026-12-14T12:00:00Z' }];
    expect(od(planReminders(base('2026-12-14T18:05:00Z', { completions: done })), 'muell')).toHaveLength(0);
    expect(od(planReminders(base('2026-12-14T18:05:00Z', { completions: done })), 'saugen')).toHaveLength(1);
  });

  it('Erinnerungen deaktiviert: keine überfälligen Erinnerungen für die Aufgabe', () => {
    const tasks = seedTasks().map((t) => (t.id === 'muell' ? { ...t, reminders: { ...defaultReminders(t), enabled: false } } : t));
    const r = planReminders(base('2026-12-14T18:05:00Z', { tasks }));
    expect(od(r, 'muell')).toHaveLength(0);
    expect(od(r, 'saugen')).toHaveLength(1);
  });
});
