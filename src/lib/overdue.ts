import { rangeEnd, windowFor, type Period } from './periods';
import type { Schedule, TaskAssignment } from './schedule';
import type { Task } from './types';

/**
 * Überfällige Aufgaben: Fenster ist vorbei, Aufgabe ist weder erledigt noch ohne Person.
 * Reine Funktionen, ohne React. Verändert den Plan nicht (Rotation, Übernahmen und spätere
 * Perioden bleiben unberührt). Nur Perioden ab OVERDUE_FROM zählen; ältere Testwochen werden ignoriert.
 */

/** Erst ab diesem Tag (letzter Tag der Periode) können Aufgaben überfällig werden. */
export const OVERDUE_FROM = '2026-12-07';

export interface OverdueItem {
  period: Period;
  task: Task;
  assignment: TaskAssignment;
  memberId: string;
  /** Exklusives Ende des Aufgabenfensters (Beginn des Folgetags, 00:00 irischer Zeit) */
  windowEnd: Date;
}

export function overdueItems(
  schedule: Schedule,
  tasks: Task[] | Map<string, Task>,
  completionIds: Set<string>,
  now: Date,
): OverdueItem[] {
  const taskById = tasks instanceof Map ? tasks : new Map(tasks.map((t) => [t.id, t]));
  const out: OverdueItem[] = [];
  for (const ps of [...schedule.weekly, ...schedule.monthly]) {
    if (ps.period.endDay < OVERDUE_FROM) continue;
    for (const assignment of ps.assignments) {
      const task = taskById.get(assignment.taskId);
      if (!task || assignment.memberId === null) continue;
      if (completionIds.has(`${ps.period.key}_${task.id}`)) continue;
      const windowEnd = rangeEnd(windowFor(ps.period, task.window));
      if (windowEnd.getTime() >= now.getTime()) continue;
      out.push({ period: ps.period, task, assignment, memberId: assignment.memberId, windowEnd });
    }
  }
  return out.sort((a, b) => {
    const byEnd = a.windowEnd.getTime() - b.windowEnd.getTime();
    if (byEnd !== 0) return byEnd;
    return a.task.name.localeCompare(b.task.name, 'de');
  });
}
