# WG-Putzplan – Umsetzungsplan

Web-App (PWA) für Lucas, Marlen und Paul zum Verteilen und Abhaken von wöchentlichen und monatlichen WG-Aufgaben, mit fairer automatischer Umverteilung bei Abwesenheit und Push-Erinnerungen. Komplett kostenlos: Hosting über GitHub Pages.

---

## 1. Architektur (alles kostenlos)

| Baustein | Lösung | Warum |
|---|---|---|
| Frontend | Vite + React + TypeScript + Tailwind CSS, als PWA | Schnell, mobilfähig, auf dem Homescreen installierbar |
| Hosting | **GitHub Pages**, Deploy per GitHub Action bei jedem Push auf `main` | Kostenlos, kein Server |
| Daten (geteilt für alle 3) | **Firebase Firestore** (kostenloser Spark-Plan) | GitHub Pages ist nur statisch – die drei brauchen einen gemeinsamen Datenstand mit Live-Sync. Firestore läuft direkt aus dem Browser, das Gratis-Kontingent reicht um Größenordnungen |
| Erinnerungen | **GitHub Actions Cron** (kostenlos) startet ein Node-Skript, das Push-Nachrichten verschickt (Web Push mit VAPID-Keys) | Kein bezahlter Server oder Cloud Functions nötig |
| Login | Name auswählen (Lucas / Marlen / Paul) + gemeinsamer WG-PIN, im Browser gemerkt | Einfach, reicht aus, weil keine sensiblen Daten gespeichert werden |

**Zugang für Mitbewohner:** Link zur Seite (`https://<user>.github.io/<repo>/`) und den WG-PIN in den Gruppenchat schicken → Namen auswählen → „Zum Home-Bildschirm“ → Benachrichtigungen erlauben.

> Hinweis iPhone: Web-Push funktioniert ab iOS 16.4 nur, wenn die App über „Zum Home-Bildschirm“ installiert wurde. Android/Desktop: direkt im Browser.

---

## 2. Datenmodell (Firestore)

```
household/main
  members: [{id:"lucas", name:"Lucas", color:"#3B82F6"}, {id:"marleen",…}, {id:"paul",…}]
  pinHash: string                     // SHA-256 des WG-PINs
  startDate: "2026-11-02"             // Beginn der Rotation (ein Montag)
  weekStart: { weekday: 1, hour: 0 }  // Wochenbeginn für "ganze Woche"-Aufgaben (konfigurierbar)

tasks/{taskId}
  name, icon (Emoji), cadence: "weekly" | "monthly"
  window: "weekend" | "fullWeek" | "fullMonth"   // Zeitraum, in dem die Aufgabe erledigt werden muss
  weight: number (Standard 1)                    // Aufwand, für die Fairness
  active: boolean, createdAt                     // Löschen = active:false, damit die Historie stimmt

absences/{id}
  memberId, from (Datum), to (Datum), note?

completions/{periodKey_taskId}
  doneBy, doneAt                      // abgehakt

snapshots/{periodKey}
  assignments: {taskId: memberId}     // eingefrorene Zuteilung, sobald eine Periode begonnen hat

pushSubscriptions/{memberId_deviceHash}
  memberId, subscription (Web-Push-JSON)
```

**Start-Aufgaben:**
- Wöchentlich: Saugen (Wochenende Fr–So), Küche putzen (Wochenende Fr–So), Müll runterbringen (ganze Woche)
- Monatlich: Wohnung wischen, Kühlschrank putzen, Pappe/Glas wegbringen (jeweils ganzer Monat)

---

## 3. Zeiträume (klar sichtbar mit Datum & Uhrzeit, alle Zeiten in irischer Zeit, Europe/Dublin)

- **Wochenend-Aufgaben:** Freitag 00:00 – Sonntag 23:59 (irische Zeit) der jeweiligen Woche.
- **Müll (ganze Woche):** z. B. Montag 00:00 – Sonntag 23:59 (irische Zeit; Beginn konfigurierbar, siehe offene Fragen). Auf jeder Karte steht der konkrete Zeitraum, z. B. **„Mo 02.11. 00:00 – So 08.11. 23:59“**, dazu ein Countdown („noch 3 Tage 4 Std“).
- **Monatlich:** 1. des Monats 00:00 – letzter Tag 23:59 (irische Zeit).

---

## 4. Fairer Verteilungs-Algorithmus (Kernstück)

Prinzip **„Rotation + Übernahmen“**, getrennt für wöchentliche und monatliche Aufgaben:

1. **Ideale Rotation:** Ohne Abwesenheiten rotiert jede Aufgabe reihum (Aufgaben deterministisch sortiert nach `createdAt`, dann `id`).
2. **Verfügbarkeit:** Nicht verfügbar ist, wessen Abwesenheit **mehr als 50 %** des Aufgabenzeitraums abdeckt (z. B. 2 von 3 Wochenendtagen, 4 von 7 Tagen in der Müllwoche).
3. **Tausch:** Ist die ideale Person einer Aufgabe nicht verfügbar, aber für eine andere Aufgabe derselben Periode schon (und hätte sonst nichts), wird getauscht. Ein Tausch zählt nicht als Übernahme.
4. **Übernahme:** Sonst übernimmt die verfügbare Person mit den **wenigsten bisherigen Übernahmen** (Tiebreak: weniger Aufwand in dieser Periode, wer die Aufgabe am längsten nicht hatte, feste Reihenfolge). Ihr Übernahme-Zähler steigt um das Gewicht.
5. **Kein Ausgleich:** Übernahmen werden nicht zurückgezahlt. Sind alle da, gilt exakt die ideale Rotation. Der Zähler entscheidet nur, wer bei der nächsten Abwesenheit zuerst einspringt.
6. **Nur bestimmte Personen:** Eine Aufgabe kann auf eine Teilmenge beschränkt werden (`memberIds`). Jede Personengruppe hat ihre eigene Rotation und ihren eigenen Übernahme-Zähler: Aufgaben für alle ändern sich nicht, wenn eine Gruppen-Aufgabe dazukommt; Aufgaben derselben Gruppe (z. B. Lucas + Paul) werden untereinander gerecht verteilt, Tausch und Übernahme finden nur in der Gruppe statt. Ist keine Person der Gruppe verfügbar, bleibt die Aufgabe unbesetzt.
7. **Alle 2 Wochen:** Wöchentliche Aufgaben können 14-tägig sein (`everyWeeks: 2`, `anchorWeek` = erste Woche). In den Zwischenwochen existiert die Aufgabe nicht.
8. Ist niemand verfügbar, bleibt die Aufgabe unzugeteilt. Abgehakte Aufgaben bleiben bei der Person, die sie abgehakt hat.

**Beispiel:** Lucas ist vom 27.11. bis 08.12. weg. KW48 (nur Wochenende weg): Lucas tauscht und macht den Müll, jede Person hat eine Aufgabe. KW49: Lucas' Aufgabe übernimmt jemand. Ab KW50 gilt wieder der normale Rhythmus.

**Stabilität:** Die Zuteilung wird deterministisch aus Startdatum, Aufgaben und Abwesenheiten berechnet (reine Funktion `computeSchedule`, ausführlich unit-getestet). Sobald eine Periode beendet ist, wird ihre Zuteilung (inkl. Übernahme/Tausch) in `snapshots` eingefroren, damit spätere Änderungen die Vergangenheit nicht verschieben. Zukünftige Wochen werden live neu berechnet, sobald jemand eine Abwesenheit einträgt.

**Optional:** „Tauschen“-Button (zwei Personen tauschen eine Aufgabe in einer Periode).

---

## 5. Ansichten

1. **Login:** Drei große farbige Namens-Buttons + PIN-Feld (nur einmal pro Gerät).
2. **Übersicht (Start):** Aktuelle Woche + aktueller Monat. Pro Aufgabe eine Karte mit Icon, Name, zuständiger Person (Farbpunkt + Name), exaktem Zeitraum, Countdown, Abhaken-Button. Hinweis-Badge bei Umverteilung („wegen Abwesenheit von Lucas“).
3. **Filter „Nur ich“:** Schalter oben, zeigt nur die eigenen Aufgaben (wird gemerkt).
4. **Plan / Vorschau:** Nächste 8 Wochen und 3 Monate als Liste, darin sieht man, wer wann dran ist.
5. **Abwesenheiten:** Zeitraum von–bis eintragen/löschen (für sich selbst, notfalls auch für andere). Zeigt sofort, was sich dadurch ändert.
6. **Aufgaben verwalten:** Hinzufügen, bearbeiten (Name, Icon, wöchentlich/monatlich, Zeitraum, Aufwand), löschen.
7. **Fairness/Statistik:** Saldo pro Person und erledigte Aufgaben der letzten Monate.
8. **Einstellungen:** Benachrichtigungen an/aus, Wochenbeginn, Abmelden.

---

## 6. Benachrichtigungen

Versand durch `.github/workflows/reminders.yml` (Cron, zweimal pro Stunde). Das Skript prüft, welche Nachrichten fällig sind (irische Zeit, Europe/Dublin), und merkt sich Versendetes in Firestore, damit nichts doppelt kommt:

| Wann | Was |
|---|---|
| Wochenend-Aufgaben (Saugen, Küche) | Fr, Sa, So 17:00 und So 20:00 (irische Zeit), solange nicht abgehakt – mit Buttons „✓ Erledigt“ / „Noch nicht“ |
| Ganze-Woche-Aufgaben (Müll) | Mo, Mi, Fr, So 17:00 (irische Zeit), solange nicht abgehakt – ohne Abhak-Button |
| 1. des Monats 10:00 (irische Zeit) | Monatsaufgabe (abhakbar) |
| 3 Tage vor Monatsende 10:00 (irische Zeit) | Erinnerung, falls offen (abhakbar) |
| Bei Umverteilung | „Neu zugeteilt: …“ beim nächsten Cron-Lauf |

Der Cron läuft zweimal pro Stunde; ein Termin wird bis zu 8 Stunden später nachgeholt, pro Aufgabe nur der jüngste, mit Nachtruhe 22–8 Uhr (Dedup über `sentReminders`). GitHub startet geplante Läufe in der Praxis nur alle 4–7 Stunden. Auf dem iPhone gibt es keine Buttons in der Nachricht: Ein Tipp öffnet die App mit der Rückfrage „Hast du … erledigt?“.

Secret in GitHub: `VAPID_PRIVATE_KEY`. Der öffentliche VAPID-Key liegt im Frontend. (GitHub-Cron kann sich um einige Minuten verzögern, für Erinnerungen ist das egal.)

---

## 7. Design

- Mobile-first, eine Spalte, unten eine Tab-Leiste (Übersicht · Plan · Abwesend · Aufgaben · Mehr).
- Personenfarben: Lucas **Blau** `#3B82F6`, Marlen **Grün** `#10B981`, Paul **Orange** `#F97316`, überall konsistent als Punkt bzw. Kartenrand.
- Karten mit großem Emoji-Icon (🧹 Saugen, 🍳 Küche, 🗑️ Müll, 🧽 Wischen, 🧊 Kühlschrank, 📦 Pappe/Glas).
- Status: offen (neutral), erledigt (abgehakt, gedimmt), überfällig (roter Rand).
- Hell- und Dunkelmodus automatisch, Schrift Inter, abgerundete Ecken, viel Weißraum.
- Sprache: Deutsch, Datumsformat `Fr 06.11. 00:00` (irische Zeit).

---

## 8. Projektstruktur

```
src/
  lib/schedule.ts        // computeSchedule, Verfügbarkeit, Fairness (pure, getestet)
  lib/periods.ts         // Wochen-/Monatsgrenzen, Zeitzone Europe/Dublin (Irland)
  lib/firebase.ts        // Init, Hooks (useTasks, useAbsences, …)
  pages/…                // Login, Overview, Plan, Absences, Tasks, Stats, Settings
  components/…           // TaskCard, MemberBadge, PeriodHeader, TabBar
public/sw.js             // Service Worker (Offline + Push-Empfang)
scripts/send-reminders.ts
.github/workflows/deploy.yml, reminders.yml
tests/schedule.test.ts   // Vitest
SETUP.md                 // Schritt-für-Schritt: Firebase, Secrets, Pages aktivieren
```

---

## 9. Vorgehen & Qualitätssicherung

1. **Umsetzung durch Sub-Agent (Haiku)** in Etappen:
   a) Gerüst + Deploy-Pipeline, b) Algorithmus + Tests, c) UI-Ansichten, d) Firebase-Anbindung, e) Push + Reminder-Workflow, f) SETUP.md.
2. **Review durch Hauptagent (Opus)** nach jeder Etappe: Code lesen, Tests laufen lassen, Fairness-Szenarien prüfen (Abwesenheit 1/2/3 Wochen, zwei gleichzeitig weg, Monatsgrenzen, Zeitumstellung Ende Oktober/März), Screenshots per Playwright auf Handy-Größe. Mängel gehen als konkrete Aufgaben zurück an den Sub-Agent, bis alles passt.
3. **Abnahme:** Live auf GitHub Pages, du testest mit den Mitbewohnern.

## 10. Was du selbst machen musst (ca. 10 Min, Anleitung kommt in SETUP.md)

- Ein GitHub-Repo bereitstellen (oder mir den Namen nennen).
- Kostenloses Firebase-Projekt anlegen (Google-Login nötig, kann ich nicht für dich tun) und mir die Web-Config geben.
- 2 Secrets im Repo eintragen und GitHub Pages aktivieren.

---

## 11. Entscheidungen (von Lucas bestätigt, 27.10.2026)

- Müll-Woche: **Mo 00:00 – So 23:59** (irische Zeit, Europe/Dublin).
- Abwesende holen **nicht** nach – nur Anwesende gleichen untereinander aus (Soll nur bei Verfügbarkeit).
- Erinnerungen: **Web-Push** über die PWA (VAPID, Versand via GitHub Actions Cron).
- Repo: `LucasUe/wg-putzplan` (öffentlich) – muss Lucas selbst anlegen; Code wird lokal in `/home/user/wg-putzplan` gebaut.
- Daten-Layer mit zwei Backends: Firestore (produktiv) und localStorage-Demo-Modus (wenn keine Firebase-Config gesetzt ist), damit die App vorab testbar ist.
- **Überfällige Aufgaben:** Ist das Fenster einer Aufgabe vorbei und sie nicht abgehakt, bleibt sie rot unter „Überfällig“ in der Übersicht, bis sie abgehakt ist. Gezählt wird ab dem 07.12.2026 (ältere Perioden zählen nicht). Überfällige Aufgaben beeinflussen weder Rotation, Übernahmen noch spätere Perioden. Erinnerungen: Wochen-Aufgaben täglich 18:00, Monats-Aufgaben Sa und So 11:00 (irische Zeit), jeweils bis zum Abhaken, mit Nachtruhe 22–8 Uhr.
