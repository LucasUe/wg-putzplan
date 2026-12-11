import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';
import {
  addDays,
  berlinDay,
  formatDayRangeShort,
  formatDayTime,
  periodAt,
  periodTitle,
  rangeEnd,
  TZ,
  weekdayIndex,
  windowFor,
  type Cadence,
  type Period,
} from '../src/lib/periods';
import { buildSnapshot, computeSchedule, type PeriodSchedule, type Schedule } from '../src/lib/schedule';
import { defaultRemindersFor, isValidTime, remindersOf, slotDay } from '../src/lib/reminders';
import { overdueItems } from '../src/lib/overdue';
import type { Absence, Completion, Member, Override, ReminderSlot, Snapshot, Task } from '../src/lib/types';

/**
 * Reine Erinnerungslogik (PLAN.md Abschnitt 6), ohne Firebase und ohne Netzwerk.
 * Zeitzone Europe/Dublin (Irland). Ein Termin ist fällig, wenn er in (now − 8 h, now] liegt und
 * sein Dedup-Schlüssel noch nicht versendet wurde. So schaden verspätete GitHub-Crons nicht.
 */

export interface ReminderMessage {
  /** Dedup-Schlüssel, ohne "/" (Firestore-Dokument-ID) */
  key: string;
  memberId: string;
  title: string;
  body: string;
  tag: string;
  url: string;
  periodKey: string | null;
  taskId: string | null;
  taskName: string | null;
  /** Darf direkt aus der Benachrichtigung abgehakt werden? */
  canComplete: boolean;
}

export interface ReminderInput {
  now: Date;
  members: Member[];
  tasks: Task[];
  absences: Absence[];
  startDate: string;
  snapshots: Snapshot[];
  completions: Completion[];
  /** Manuelle Abgaben/Tausche */
  overrides?: Override[];
  /** Bereits versendete Dedup-Schlüssel */
  sentKeys: Set<string>;
  /** Zuletzt gemeldete Zuteilung je Periode: periodKey -> taskId -> memberId */
  lastAssignments: Record<string, Record<string, string | null>>;
}

export interface ReminderResult {
  messages: ReminderMessage[];
  /** Neue Snapshots für beendete Perioden ohne Snapshot */
  newSnapshots: Snapshot[];
  /** Aktualisierte Zuteilungs-Stände (für "Neu zugeteilt") */
  assignmentUpdates: Record<string, Record<string, string | null>>;
  schedule: Schedule;
}

const HORIZON_DAYS = 40;
const DAY_MS = 86_400_000;
/** Wie lange ein verpasster Termin noch nachgeholt wird */
/** GitHub startet geplante Läufe teils nur alle 4–7 Stunden, daher großzügig nachholen. */
export const CATCH_UP_MS = 8 * 3_600_000;
/** Nachtruhe (irische Zeit): Verspätet nachgeholte Erinnerungen kommen nicht zwischen 22 und 8 Uhr. */
export const QUIET_FROM_HOUR = 22;
export const QUIET_UNTIL_HOUR = 8;


interface Slot {
  rule: string;
  at: Date;
  /** Fällt der Termin auf den ersten Tag der Periode? (für den Monatsanfangs-Text) */
  isStart: boolean;
}

/** Überfällige Aufgaben: Wochen-Aufgaben täglich 18:00, Monats-Aufgaben Sa + So 11:00 (irische Zeit). */
const OVERDUE_WEEKLY_TIME = '18:00';
const OVERDUE_MONTHLY_TIME = '11:00';

/** Zeitpunkt "Tag HH:MM" in irischer Zeit. */
function atLocal(day: string, time: string): Date {
  return fromZonedTime(`${day}T${time}:00`, TZ);
}

/**
 * Regelname für den Dedup-Schlüssel. Standard-Termine behalten die bisherigen Namen
 * (we/wk/mo-start/mo-end), damit schon gesendete Erinnerungen nicht erneut kommen.
 */
function ruleName(window: Task['window'], slot: ReminderSlot): string {
  const isDefault = defaultRemindersFor(window).slots.some((d) => d.day === slot.day && d.time === slot.time);
  if (!isDefault) return 'r';
  if (window === 'weekend') return 'we';
  if (window === 'fullWeek') return 'wk';
  return slot.day === 1 ? 'mo-start' : 'mo-end';
}

/** Gibt es an diesem Kalendertag einen Termin für überfällige Aufgaben dieser Kadenz? */
function overdueSlotOn(cadence: Cadence, day: string): boolean {
  if (cadence === 'weekly') return true;
  const wd = weekdayIndex(day); // 5 = Sa, 6 = So
  return wd === 5 || wd === 6;
}

/** Erinnerungstermine einer Aufgabe in ihrer Periode, zeitlich sortiert. */
function slotsFor(task: Task, period: Period): Slot[] {
  const cfg = remindersOf(task);
  if (!cfg.enabled) return [];
  const out: Slot[] = [];
  for (const slot of cfg.slots) {
    if (!isValidTime(slot.time)) continue;
    const day = slotDay(task.window, period, slot);
    if (day === null) continue; // außerhalb des Aufgabenfensters
    out.push({ rule: ruleName(task.window, slot), at: atLocal(day, slot.time), isStart: day === period.startDay });
  }
  return out.sort((x, y) => x.at.getTime() - y.at.getTime());
}

export function planReminders(input: ReminderInput): ReminderResult {
  const { now, members, tasks } = input;
  const today = berlinDay(now);
  const hour = Number(formatInTimeZone(now, TZ, 'H'));
  const quietHours = hour >= QUIET_FROM_HOUR || hour < QUIET_UNTIL_HOUR;

  // Erledigte Aufgaben: ID-Menge für "offen" und Pins (bleiben bei der abhakenden Person).
  const completionIds = new Set(input.completions.map((c) => c.id));
  const pins: Record<string, Record<string, string>> = {};
  for (const c of input.completions) (pins[c.periodKey] ??= {})[c.taskId] = c.doneBy;

  const schedule = computeSchedule({
    members,
    tasks,
    absences: input.absences,
    startDate: input.startDate,
    snapshots: input.snapshots,
    until: new Date(now.getTime() + HORIZON_DAYS * DAY_MS),
    now,
    pins,
    overrides: input.overrides ?? [],
  });

  const taskById = new Map(tasks.map((t) => [t.id, t]));
  const memberName = new Map(members.map((m) => [m.id, m.name]));
  const curWeek = periodAt('weekly', now);
  const curMonth = periodAt('monthly', now);
  const wk = schedule.weekly.find((p) => p.period.key === curWeek.key);
  const mo = schedule.monthly.find((p) => p.period.key === curMonth.key);

  const messages: ReminderMessage[] = [];
  const seen = new Set<string>();
  const push = (m: ReminderMessage) => {
    if (input.sentKeys.has(m.key) || seen.has(m.key)) return;
    seen.add(m.key);
    messages.push(m);
  };

  // Termin-Erinnerungen für die laufenden Perioden
  for (const ps of [wk, mo]) {
    if (!ps) continue;
    for (const a of ps.assignments) {
      const t = taskById.get(a.taskId);
      if (!t || !a.memberId) continue;
      if (completionIds.has(`${ps.period.key}_${t.id}`)) continue; // schon abgehakt
      const range = windowFor(ps.period, t.window);
      const end = rangeEnd(range);
      const endText = formatDayTime(new Date(end.getTime() - 60_000));
      // Nur den jüngsten fälligen Termin senden: Holt ein verspäteter Lauf mehrere Termine nach,
      // kommt pro Aufgabe nur eine Nachricht. Ältere Termine werden danach nie mehr gewählt.
      if (quietHours) continue;
      const due = slotsFor(t, ps.period).filter((slot) => {
        const at = slot.at.getTime();
        return at <= now.getTime() && at > now.getTime() - CATCH_UP_MS && at < end.getTime();
      });
      for (const slot of due.slice(-1)) {
        let body: string;
        if (t.window === 'fullWeek') {
          body = `${t.icon} ${t.name}: Diese Woche bist du dran (${formatDayRangeShort(range)} 23:59)`;
        } else if (t.window === 'fullMonth' && slot.isStart) {
          body = `${t.icon} Diesen Monat bist du mit ${t.name} dran – bis ${endText}`;
        } else {
          body = `${t.icon} ${t.name} ist noch offen – bis ${endText}`;
        }
        push({
          // Bei vollen Stunden exakt wie bisher (…THH), sonst mit Minuten (…THHmm)
          key: `${slot.rule}-${ps.period.key}-${t.id}-${a.memberId}-${formatInTimeZone(slot.at, TZ, "yyyy-MM-dd'T'HH")}${
            formatInTimeZone(slot.at, TZ, 'mm') === '00' ? '' : formatInTimeZone(slot.at, TZ, 'mm')
          }`,
          memberId: a.memberId,
          title: 'WG-Putzplan',
          body,
          tag: `${ps.period.key}-${t.id}`,
          url: './#/overview',
          periodKey: ps.period.key,
          taskId: t.id,
          taskName: t.name,
          canComplete: remindersOf(t).withButtons,
        });
      }
    }
  }

  // Überfällige Aufgaben: erinnern, bis sie abgehakt sind. Nur außerhalb der Nachtruhe.
  if (!quietHours) {
    const todayDay = berlinDay(now);
    const candidateDays = [addDays(todayDay, -1), todayDay]; // aufsteigend: der jüngste Termin ist der letzte
    for (const item of overdueItems(schedule, taskById, completionIds, now)) {
      const t = item.task;
      if (!remindersOf(t).enabled) continue;
      const due: { day: string; at: Date }[] = [];
      for (const day of candidateDays) {
        if (!overdueSlotOn(item.period.cadence, day)) continue;
        const at = atLocal(day, item.period.cadence === 'weekly' ? OVERDUE_WEEKLY_TIME : OVERDUE_MONTHLY_TIME);
        const ms = at.getTime();
        if (ms > item.windowEnd.getTime() && ms <= now.getTime() && ms > now.getTime() - CATCH_UP_MS) due.push({ day, at });
      }
      const latest = due[due.length - 1];
      if (!latest) continue;
      push({
        key: `od-${item.period.key}-${t.id}-${item.memberId}-${latest.day}`,
        memberId: item.memberId,
        title: 'WG-Putzplan',
        body: `⚠️ Überfällig: ${t.icon} ${t.name} (${periodTitle(item.period)}) ist noch nicht erledigt`,
        tag: `od-${item.period.key}-${t.id}`,
        url: './#/overview',
        periodKey: item.period.key,
        taskId: t.id,
        taskName: t.name,
        canComplete: true,
      });
    }
  }

  // Umverteilungen: Zuteilung gegen den zuletzt gemeldeten Stand prüfen (nur tagsüber).
  const assignmentUpdates: Record<string, Record<string, string | null>> = {};
  const watched: { ps: PeriodSchedule | undefined }[] = [
    { ps: wk },
    { ps: schedule.weekly.find((p) => p.period.startDay === addDays(curWeek.startDay, 7)) },
    { ps: mo },
  ];
  for (const { ps } of watched) {
    if (!ps) continue;
    const current: Record<string, string | null> = {};
    for (const a of ps.assignments) current[a.taskId] = a.memberId;
    const prev = input.lastAssignments[ps.period.key];
    if (prev && hour >= 8 && hour <= 22) {
      for (const a of ps.assignments) {
        if (!a.memberId || prev[a.taskId] === a.memberId || prev[a.taskId] === undefined) continue;
        const t = taskById.get(a.taskId);
        if (!t) continue;
        const range = formatDayRangeShort(windowFor(ps.period, t.window));
        push({
          key: `reassign-${ps.period.key}-${a.taskId}-${a.memberId}`,
          memberId: a.memberId,
          title: 'Neu zugeteilt',
          body: `Neu zugeteilt: ${t.name} (${range}), vorher ${memberName.get(prev[a.taskId] ?? '') ?? 'niemand'}`,
          tag: `neu-${ps.period.key}`,
          url: './#/overview',
          periodKey: ps.period.key,
          taskId: t.id,
          taskName: t.name,
          canComplete: false,
        });
      }
    }
    assignmentUpdates[ps.period.key] = current;
  }

  // Beendete Perioden ohne Snapshot einfrieren (wie im Client). Laufende Perioden bleiben live.
  const newSnapshots: Snapshot[] = [];
  const savedAt = now.toISOString();
  const haveSnap = new Set(input.snapshots.map((s) => `${s.cadence}:${s.periodKey}`));
  for (const ps of [...schedule.weekly, ...schedule.monthly]) {
    if (ps.frozen || ps.period.endDay >= today) continue;
    if (haveSnap.has(`${ps.period.cadence}:${ps.period.key}`)) continue;
    newSnapshots.push(buildSnapshot(ps, savedAt));
  }

  return { messages, newSnapshots, assignmentUpdates, schedule };
}
