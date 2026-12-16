# Organisationsdaten (Instanz-Vertrag 2 mit SaaS-Instant)

Die Organisationsdaten (Name, Anschrift, Rechnungs-E-Mail, Ansprechperson, Stellvertretung, Zahlungsart, SEPA-Mandat) liegen in
der **App-Instanz**, nicht in einer separaten Verwaltung. SaaS-Instant ist die Drehscheibe: Was in einer App
geändert wird, gilt für alle Apps der Organisation. Der Vertrag steht in saas-instant (`docs/eigene-app-anbinden.md`,
[`docs/contract/organisation.v1.json`](https://github.com/gh-samk/saas-instant/blob/main/docs/contract/organisation.v1.json)); der Code liegt in `apps/api/src/organisation/`.

## Aufbau

- **Manifest:** `contract: 2` und `organisationPath: /api/organisation` in `saas-instant.manifest.yaml`.
- **Umgebung** (`docker-compose.saas-instant.yml`, alle drei oder keine, je mindestens 32 Zeichen bzw. eine Adresse):
  `ORGANISATION_TOKEN`, `ORGANISATION_SIGNING_KEY`, `ORGANISATION_NOTIFY_URL`. Ohne sie läuft die Instanz eigenständig: alles
  bleibt lokal, es gibt keinen Zahlungsbereich, jede Admin-Person darf ändern.
- **Speicher:** ein verschlüsselter JSON-Eintrag in der Systemkonfiguration (`organisation_daten`, AES-256-GCM mit `CONFIG_KEY`,
  samt voller IBAN). Er liegt schon **vor** der Einrichtung vor (SaaS-Instant schreibt ihn, bevor die Einrichtungsmail
  hinausgeht), die Zeile `Organisation` entsteht erst in der Einrichtung. Eine Migration ist deshalb nicht nötig. Der Name der
  Zeile `Organisation` folgt dem Datensatz (Kennzahl `nameAbdruck`).

## Schnittstelle

| Aufruf | Zweck |
|---|---|
| `GET /api/organisation` | Datensatz nach Schema v1 mit `ETag: "r<Revision>"`, nur mit `Authorization: Bearer <ORGANISATION_TOKEN>`. Ohne Kontaktadresse 404. **Nur hier** steht die volle IBAN (`payment.iban`). |
| `PUT /api/organisation` | verlangt `If-Match` (fehlt er: 428; weicht die Revision vom `ETag` des `GET` ab: 412, nichts wird geschrieben; `*` gilt nur, solange es noch keinen Datensatz gibt). Prüfen und Schreiben laufen unter derselben Sperre. Nimmt den zusammengeführten Datensatz an (204). Eine volle IBAN im Körper: 400. Löst **keine** Änderungsmeldung aus. Mit `X-Contract-Check: <Nonce>` („Vertrag prüfen") signiert die Antwort die Nonce in `X-Organisation-Signature`. Von der CSRF-Prüfung ausgenommen (`@CsrfAusnahme()`), ausschließlich dieses `PUT`; eine Sitzung gilt dort nie. |
| `GET`/`PUT /api/organisation/verwaltung` | Einstellungen (Verwaltung → Organisation), Sitzung und Admin-Recht. |

Ohne alle drei Variablen (Token oder Schlüssel unter 32 Zeichen, keine Adresse) gibt es `GET`/`PUT /api/organisation` nicht (404). Das lesende
`METRICS_TOKEN` öffnet sie nie.

**Mandat im `PUT`:** Kontoinhaber:in und BIC übernimmt die App immer (die Verwaltung darf sie korrigieren, das gilt als bestätigt; normalisiert verglichen). Volle IBAN und Mandatsnachweis bleiben unverändert, solange das Dokument keine andere Maske (`ibanMasked`) und keine andere
Mandatsreferenz trägt. Weicht eines davon ab, übernimmt die Instanz Maske und Nachweis der anderen App; die lokale volle IBAN
entfällt (gleiche Endziffern, neue Referenz = neue IBAN). Die Zustimmung wurde in der Quell-App erteilt und nachgewiesen.

## Änderungsmeldung

Nach jeder lokalen Änderung (nicht nach einem `PUT`): signierter `POST` ohne Körper an `ORGANISATION_NOTIFY_URL`,
`X-Organisation-Signature: t=…,n=…,v1=HMAC-SHA256(ORGANISATION_SIGNING_KEY, "t.n.Instanz-Kennung")`. Scheitert die Zustellung,
steht die Vormerkung in der Systemkonfiguration (`organisation_meldung`); Wiederholung nach 1 Minute, 10 Minuten, 1 Stunde,
danach stündlich, auch nach einem Neustart. Der nächtliche Abgleich der Verwaltung ist das zusätzliche Netz.

## Rechte

- Mit SaaS-Instant ändert **nur die eine verknüpfte Person**. Das ist die Admin-Person, die bei der Einrichtung angelegt wurde.
  Fehlt diese Verknüpfung (Instanz vor Vertrag 2 oder Person deaktiviert), gilt die Admin-Person, deren Anmeldeadresse die
  Kontaktadresse ist. Gibt es auch die nicht, kann **niemand** in der App ändern; die Oberfläche sagt „Ändern kann nur die mit
  der Verwaltung verknüpfte Person. Wende dich an deinen Anbieter." Repariert wird über eine Adressänderung in SaaS-Instant,
  danach greift die Kontaktadresse. Wer nur über die Kontaktadresse als verknüpft gilt, wird beim ersten Speichern fest eingetragen (`personId`), das Recht überlebt eine neue Kontaktadresse. Alle anderen Admin-Personen sehen die Daten nur lesend.
- Ohne SaaS-Instant gilt die übliche Admin-Rolle.
- Eine **neue Kontaktadresse** (die erste Eingabe zählt nicht) und ein **neues Mandat** verlangen das Passwort erneut. Falsche
  Passwörter zählen wie bei der Anmeldung (Kontosperre nach 10 Fehlversuchen) und die Route ist auf 10 Aufrufe je Minute
  begrenzt.
- Eine neue Kontaktadresse speichert die App sofort lokal. Die Bestätigungsmail schickt **SaaS-Instant** (nicht die App); dort
  gilt die neue Adresse erst nach dem Klick. Der Hinweis in der Oberfläche erscheint deshalb nur bei verbundener Instanz: „Die neue Adresse ist hier sofort gespeichert. Für Mails und Rechnungen der Verwaltung gilt sie erst, wenn sie über den Link bestätigt ist, den die Verwaltung an die neue Adresse schickt."

## Zahlungsbereich

Nur mit Betreiberdaten (`creditor` im `PUT`). Lastschrift zusätzlich nur mit Gläubiger-ID und Mandatswortlaut. Eine neue IBAN
ist ein neues Mandat: Der Server vergibt die Referenz (`SL-` und zehn Hex-Zeichen), setzt den Wortlaut ein (`{mandateReference}`,
`{accountHolder}`, `{organisation}`), hält Zeitpunkt, Tag und die **vollständige** IP (IPv4 wie IPv6, laut `TRUST_PROXY`) fest und
verschlüsselt die IBAN. Angezeigt wird sie nur als „endet auf 1234".

## Einrichtung

`GET /api/setup/status` meldet `organisationVorhanden` (nur Ja/Nein, der Aufruf ist offen). Liegt der Datensatz mit Namen vor,
entfällt der Schritt „Organisation" im Assistenten, und `POST /api/setup` braucht `organisationName` nicht mehr. Die Admin-Person
der Einrichtung wird die verknüpfte.

## Bekannte Grenzen

- Der Datensatz trägt eine **Revision**, die bei jedem Schreiben steigt (auch beim `PUT`, aber nur wenn sich wirklich etwas ändert). Das Formular schickt sie als Basis mit;
  weicht sie ab, oder ändert sich der Stand während der Passwortprüfung, antwortet der Server mit 409 und die Oberfläche lädt neu.
  `revision` ist im Formular-`PUT` Pflicht (fehlt sie, antwortet die globale `ValidationPipe` mit 400).
  Lesen, Prüfen und Schreiben laufen in einer Datenbanktransaktion unter einer Advisory-Sperre (`pg_advisory_xact_lock`); das gilt auch über mehrere Prozesse.
- Fehlen im Hub-`PUT` einzelne Schlüssel, bleibt der gespeicherte Wert: Kontoinhaber:in und BIC, `creditor` und `meta.otherApps` werden nur durch ausdrückliche Werte (bei `creditor` auch `null`) geändert.
- `ORGANISATION_NOTIFY_URL` muss eine gültige http(s)-Adresse sein, sonst ist der Abgleich aus und beim Start steht eine Warnung im Log.
- Die Wiederholzählung (`versuche`) zählt nur Versuche des Zeitgebers, nicht den direkten Versuch beim Speichern.
- Ist der Eintrag nicht lesbar (geänderter `CONFIG_KEY`, beschädigtes JSON), antworten alle Pfade mit 503 und schreiben nichts;
  der Datensatz gilt nie als leer. Die Meldung enthält keine Inhalte.
- Ein Fehler beim Protokollieren oder Nachziehen des Namens nach dem Speichern blockiert weder die Änderung noch die Meldung.
- Kontoinhaber und BIC gehören zur Mandatseinheit (Abgleich nur gemeinsam); ohne neue IBAN lehnt der Server eine Änderung mit 400 ab.
- Der Mandatswortlaut wird in einem Durchlauf eingesetzt; fehlt `{mandateReference}`, wird die Referenz angehängt. Ein Wortlaut über
  4000 Zeichen wird abgelehnt, nie abgeschnitten.
- Unvollständige `ORGANISATION_*`-Variablen: Die App startet, der Abgleich ist aus (die Endpunkte antworten 404), eine Warnung steht im Log.
- Passkeys kennt SozioLog nicht; die Bestätigung geht immer über das Passwort.
