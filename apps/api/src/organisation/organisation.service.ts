import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  PreconditionFailedException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import { randomBytes } from 'crypto';
import { mandatWortlaut, type OrganisationAnsichtDTO } from '@soziolog/shared';
import { AuthService } from '../auth/auth.service';
import type { SitzungsPerson } from '../common/guards/sitzung.guard';
import { KonfigService } from '../konfig/konfig.service';
import { PrismaService } from '../prisma/prisma.service';
import { organisationAnbindung } from './organisation-konfig';
import { OrganisationMeldungService } from './organisation-meldung.service';
import {
  FELDER,
  type Felder,
  holePfad,
  ibanGueltig,
  istEmail,
  maskiereIban,
  normalisiere,
  normalisiereIban,
  pruefeDokument,
  SCHEMA_VERSION,
  setzePfad,
  signaturKopf,
  SIGNATUR_KOPF,
  VERTRAGSPRUEFUNG,
} from './organisation-vertrag';

/** Schlüssel in der Systemkonfiguration (verschlüsselt, auch die volle IBAN). */
export const DATEN_SCHLUESSEL = 'organisation_daten';

type Db = PrismaService | Prisma.TransactionClient;

export interface Glaeubiger {
  name: string | null;
  id: string | null;
  mandateText: string | null;
}

/**
 * Der Datensatz der Instanz. Er liegt VOR der Einrichtung schon da (SaaS-Instant schreibt ihn,
 * bevor die Einrichtungsmail hinausgeht), die Zeile `Organisation` gibt es aber erst nach ihr;
 * darum in der verschlüsselten Systemkonfiguration statt in eigenen Spalten.
 */
export interface Gespeichert {
  felder: Felder;
  /** Die volle IBAN. Verlässt den Server nur im `GET` für die Verwaltung (Bearer `ORGANISATION_TOKEN`). */
  iban: string | null;
  ibanMaske: string | null;
  glaeubiger: Glaeubiger | null;
  weitereApps: string[];
  geaendertAm: string | null;
  geaendertVon: { name: string | null; role: string | null } | null;
  /** Die mit SaaS-Instant verknüpfte Person: nur sie darf ändern. */
  personId: string | null;
  /** Steigt bei jedem Schreiben (auch beim `PUT` der Verwaltung): erkennt eine inzwischen geänderte Basis. */
  revision: number;
}

const leer = (): Gespeichert => ({
  felder: Object.fromEntries(FELDER.map((f) => [f.pfad, null])),
  iban: null,
  ibanMaske: null,
  glaeubiger: null,
  weitereApps: [],
  geaendertAm: null,
  geaendertVon: null,
  personId: null,
  revision: 0,
});

const MANDAT = FELDER.filter((f) => f.mandat).map((f) => f.pfad);
/** Was die Oberfläche setzen darf: alles außer dem Nachweis, den allein der Server schreibt. */
const EINGABE = FELDER.filter((f) => !f.pfad.startsWith('payment.mandate.')).map((f) => f.pfad);
/** Pflicht in der Oberfläche (der Vertrag selbst verlangt nur die Kontaktadresse). */
const PFLICHT: Record<string, string> = {
  'organisation.name': 'den Namen der Organisation',
  'address.street': 'die Straße',
  'address.postalCode': 'die Postleitzahl',
  'address.city': 'den Ort',
  'address.country': 'das Land',
  'billing.email': 'die Rechnungs-E-Mail-Adresse',
  'contact.email': 'die Kontakt-E-Mail-Adresse',
};
const GRENZE: Record<string, number> = { 'organisation.name': 120, 'payment.accountHolder': 120, 'payment.bic': 11 };

export interface OrganisationSpeichern {
  felder: Record<string, unknown>;
  /** Nur eine NEUE IBAN; leer = unverändert. */
  iban?: string;
  /** Die Revision, auf der das Formular beruht. */
  revision?: number;
  einwilligung?: boolean;
  passwort?: string;
}

@Injectable()
export class OrganisationService {
  private readonly logger = new Logger(OrganisationService.name);

  constructor(
    private readonly konfig: KonfigService,
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly auth: AuthService,
    private readonly meldung: OrganisationMeldungService,
  ) {}

  /**
   * `null` nur, wenn es den Datensatz nicht gibt. Ist er da, aber nicht lesbar (falscher `CONFIG_KEY`, kaputtes JSON), gibt es
   * 503 und nie einen leeren Datensatz: ein Schreiben würde sonst den vorhandenen überschreiben. Ohne Klartext in der Meldung.
   */
  private async laden(db: Db = this.prisma): Promise<Gespeichert | null> {
    const roh = await this.konfig.hole(DATEN_SCHLUESSEL, db);
    if (roh === null) {
      if (await this.konfig.vorhanden(DATEN_SCHLUESSEL, db)) this.nichtLesbar();
      return null;
    }
    try {
      return { ...leer(), ...(JSON.parse(roh) as Gespeichert) };
    } catch {
      return this.nichtLesbar();
    }
  }

  private nichtLesbar(): never {
    this.logger.error('Der Organisationsdatensatz ist nicht lesbar (CONFIG_KEY geändert oder Eintrag beschädigt).');
    throw new ServiceUnavailableException('Die Organisationsdaten sind vorübergehend nicht lesbar.');
  }

  private async speichern(g: Gespeichert, db: Db): Promise<void> {
    await this.konfig.setze(DATEN_SCHLUESSEL, JSON.stringify({ ...g, revision: g.revision + 1 }), db);
  }

  /**
   * Lesen, Prüfen und Schreiben des Eintrags laufen in EINER Datenbanktransaktion unter einer Advisory-Sperre
   * (`pg_advisory_xact_lock`): Das wirkt auch über mehrere Prozesse. Zusätzlich gehen sie im Prozess nacheinander, damit
   * nicht mehrere Transaktionen auf die Sperre warten und Verbindungen belegen. Folgearbeiten (Namensabgleich) gehören
   * NICHT hinein: ein Fehler dort würde die Transaktion abbrechen.
   */
  private kette: Promise<unknown> = Promise.resolve();
  private sperre<T>(arbeit: (db: Db) => Promise<T>): Promise<T> {
    const lauf = () =>
      this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('soziolog:organisation_daten'))`;
        return arbeit(tx);
      });
    const ergebnis = this.kette.then(lauf, lauf);
    this.kette = ergebnis.catch(() => undefined);
    return ergebnis;
  }

  /** Der Name der Zeile `Organisation` folgt dem Datensatz (die Kennzahl `nameAbdruck` liest sie). */
  private async nameAbgleichen(name: string | null): Promise<void> {
    try {
      if (name) await this.prisma.organisation.updateMany({ where: { NOT: { name } }, data: { name } });
    } catch (e) {
      // Nach dem Speichern darf kein Folgefehler die Änderung oder die Meldung an SaaS-Instant blockieren.
      this.logger.warn(`Name der Organisation konnte nicht nachgezogen werden: ${(e as Error).message}`);
    }
  }

  /** Protokoll (nur Feldnamen); ein Fehler hier blockiert nie die schon gespeicherte Änderung. */
  private protokolliere(text: string): void {
    try {
      this.logger.log(text);
    } catch {
      // bewusst still: das Protokoll ist kein Grund, eine gespeicherte Änderung scheitern zu lassen
    }
  }

  /* ---------------- Verwaltung (Bearer ORGANISATION_TOKEN) ---------------- */

  /**
   * Der Datensatz für `GET /api/organisation`. NUR hier verlässt die volle IBAN den Server, und nur
   * zur Verwaltung. Ohne Kontaktadresse gilt nichts als gespeichert (404).
   */
  async dokument(): Promise<Record<string, unknown>> {
    return (await this.lesen()).dokument;
  }

  /** Das Dokument samt Revision (für den `ETag`, Stand und Dokument stammen aus demselben Lesen). */
  async lesen(): Promise<{ dokument: Record<string, unknown>; revision: number }> {
    const g = await this.laden();
    if (!g || !g.felder['contact.email']) throw new NotFoundException('Noch keine Organisation.');
    const doc: Record<string, unknown> = { schemaVersion: SCHEMA_VERSION };
    for (const f of FELDER) setzePfad(doc, f.pfad.split('.'), g.felder[f.pfad] ?? null);
    setzePfad(doc, ['payment', 'iban'], g.iban);
    setzePfad(doc, ['payment', 'ibanMasked'], g.ibanMaske);
    doc['meta'] = { changedBy: g.geaendertVon, changedAt: g.geaendertAm };
    return { dokument: doc, revision: g.revision };
  }

  /** Antwort auf ein `PUT` bei „Vertrag prüfen": die Nonce der Anfrage, signiert mit der Kennung `contract-check`. */
  pruefsignatur(nonce: string): { kopf: string; wert: string } | null {
    const { signierSchluessel } = organisationAnbindung(this.config);
    return signierSchluessel.length >= 32 ? { kopf: SIGNATUR_KOPF, wert: signaturKopf(signierSchluessel, VERTRAGSPRUEFUNG, nonce) } : null;
  }

  /**
   * `PUT /api/organisation`: ersetzt den Stand mit dem zusammengeführten Datensatz der Verwaltung. Löst KEINE
   * Änderungsmeldung aus (sonst eine Schleife). Das Mandat bleibt unverändert, solange das Dokument keine andere
   * maskierte IBAN oder Mandatsreferenz trägt: eine volle IBAN kommt nie, die Instanz übernimmt dann Maske und
   * Nachweis der anderen App (erteilt wurde das Mandat dort, ohne erneute Zustimmung hier).
   */
  async ersetzen(body: unknown, ifMatch?: string): Promise<void> {
    const probleme = pruefeDokument(body, 'anApp');
    if (probleme.length > 0) throw new BadRequestException(probleme.join(' '));
    const stand = await this.sperre((db) => this.ersetzenOhneSperre(body, ifMatch, db));
    // Außerhalb der Transaktion: ein Fehler beim Nachziehen des Namens darf das Speichern nicht abbrechen
    if (stand !== null) {
      await this.nameAbgleichen(stand.name);
      this.protokolliere(stand.protokoll);
    }
  }

  /**
   * `If-Match` wird unter derselben Sperre geprüft wie geschrieben: `"r<Revision>"` muss dem aktuellen Stand entsprechen,
   * `*` gilt nur, solange es noch keinen Datensatz gibt. Sonst 412 und nichts wird geschrieben. `undefined` = ungeprüft
   * (die Pflicht des Kopfes setzt der Controller durch).
   */
  private async ersetzenOhneSperre(
    body: unknown,
    ifMatch: string | undefined,
    db: Db,
  ): Promise<{ name: string | null; protokoll: string } | null> {
    const bestand = await this.laden(db);
    const vorher = bestand ?? leer();
    if (ifMatch !== undefined) {
      const ok = ifMatch.trim() === '*' ? bestand === null : ifMatch.trim().replace(/^W\//, '') === `"r${vorher.revision}"`;
      if (!ok) throw new PreconditionFailedException('Der Datensatz hat sich inzwischen geändert; bitte neu abrufen.');
    }
    const maske = normalisiere(holePfad(body, ['payment', 'ibanMasked']));
    const referenz = normalisiere(holePfad(body, ['payment', 'mandate', 'reference']));
    // Gleiche letzte vier Ziffern mit neuer Referenz sind eine neue IBAN: die alte lokale muss weg.
    const mandatUebernehmen =
      maske !== null && (maske !== vorher.ibanMaske || (referenz !== null && referenz !== vorher.felder['payment.mandate.reference']));

    const felder: Felder = {};
    for (const f of FELDER) {
      const wert = normalisiere(holePfad(body, f.pfad.split('.')));
      // Kontoinhaber:in und BIC darf die Verwaltung auch ohne neues Mandat korrigieren (gilt als bestätigt); Nachweis und IBAN bleiben.
      const korrigierbar = f.pfad === 'payment.accountHolder' || f.pfad === 'payment.bic';
      const alt = vorher.felder[f.pfad] ?? null;
      // Normalisiert verglichen: eine BIC in anderer Schreibweise ist keine Änderung (kein Schreiben, keine neue Revision)
      const gleichBic = f.pfad === 'payment.bic' && (wert ?? '').toLowerCase() === (alt ?? '').toLowerCase();
      // S5: Ein PUT ohne Kontoinhaber:in oder BIC (null) löscht sie nicht.
      felder[f.pfad] = f.mandat && !mandatUebernehmen && (!korrigierbar || wert === null) ? alt : gleichBic ? alt : wert;
    }
    const naechster: Gespeichert = { ...vorher, felder };
    if (mandatUebernehmen) Object.assign(naechster, { iban: null, ibanMaske: maske });
    // Fehlt der Schlüssel, bleibt der gespeicherte Wert; nur ein ausdrückliches null löscht ihn.
    if (holePfad(body, ['creditor']) !== undefined) {
      const g = holePfad(body, ['creditor']) as Glaeubiger | null;
      naechster.glaeubiger = g ? { name: normalisiere(g.name), id: normalisiere(g.id), mandateText: normalisiere(g.mandateText) } : null;
    }
    const apps = holePfad(body, ['meta', 'otherApps']) as string[] | undefined;
    if (apps !== undefined) naechster.weitereApps = apps;
    const am = normalisiere(holePfad(body, ['meta', 'changedAt']));
    if (am) {
      const von = holePfad(body, ['meta', 'changedBy']) as { name?: string; role?: string } | null | undefined;
      Object.assign(naechster, { geaendertAm: am, geaendertVon: von ? { name: normalisiere(von.name), role: normalisiere(von.role) } : null });
    }
    // Ändert sich nichts, wird weder geschrieben noch die Revision erhöht (sonst scheiterte jede Folgeanfrage mit 412).
    const gleich = (a: Gespeichert, b: Gespeichert) => JSON.stringify({ ...a, revision: 0 }) === JSON.stringify({ ...b, revision: 0 });
    if (bestand !== null && gleich(naechster, vorher)) return null;
    await this.speichern(naechster, db);
    const geaendert = FELDER.map((f) => f.pfad).filter((p) => felder[p] !== vorher.felder[p]);
    // Nur Feldnamen im Protokoll, nie Werte (IBAN, Telefon …)
    return {
      name: felder['organisation.name'],
      protokoll: `Organisationsdaten von SaaS-Instant übernommen: ${geaendert.join(', ') || 'keine Änderung'}`,
    };
  }

  /* ---------------- Einrichtung ---------------- */

  /** Der Name aus dem schon vorliegenden Datensatz; dann fragt die Einrichtung ihn nicht noch einmal. */
  async vorabName(): Promise<string | null> {
    return (await this.laden())?.felder['organisation.name'] ?? null;
  }

  /** Die Person, die bei der Einrichtung angelegt wurde, ist die mit SaaS-Instant verknüpfte. Ohne Datensatz nichts zu tun. */
  verknuepfe(personId: string): Promise<void> {
    return this.sperre(async (db) => {
      const g = await this.laden(db);
      if (g && !g.personId) await this.speichern({ ...g, personId }, db);
    });
  }

  /* ---------------- Oberfläche (Sitzung, Admin) ---------------- */

  /**
   * Die verknüpfte Person: die gespeicherte (falls es sie noch gibt und sie aktiv ist), sonst die Admin-Person, deren
   * Anmeldeadresse die Kontaktadresse ist. Gibt es keine, kann in der App niemand ändern; repariert wird über eine
   * Adressänderung in SaaS-Instant, danach greift die zweite Regel.
   */
  private async verknuepftePerson(g: Gespeichert): Promise<string | null> {
    if (g.personId) {
      const p = await this.prisma.person.findFirst({ where: { id: g.personId, aktiv: true }, select: { id: true } });
      if (p) return p.id;
    }
    const mail = g.felder['contact.email'];
    if (!mail) return null;
    const p = await this.prisma.person.findFirst({
      where: { loginEmail: { equals: mail, mode: 'insensitive' }, istAdmin: true, aktiv: true },
      select: { id: true },
    });
    return p?.id ?? null;
  }

  private async darfAendern(person: SitzungsPerson, g: Gespeichert): Promise<boolean> {
    if (!organisationAnbindung(this.config).verbunden) return true;
    return (await this.verknuepftePerson(g)) === person.id;
  }

  /** Was die Einstellungen zeigen: nie die IBAN, nie die Herkunfts-IP des Mandats. */
  async ansicht(person: SitzungsPerson): Promise<OrganisationAnsichtDTO> {
    let g = await this.laden();
    if (!g) {
      g = leer();
      g.felder['organisation.name'] = (await this.prisma.organisation.findFirst({ select: { name: true } }))?.name ?? null;
    }
    const { 'payment.mandate.ip': _ip, ...felder } = g.felder;
    const betreiber = !!g.glaeubiger?.name;
    return {
      felder,
      ibanMaske: g.ibanMaske,
      verbunden: organisationAnbindung(this.config).verbunden,
      darfAendern: await this.darfAendern(person, g),
      revision: g.revision,
      verknuepfungFehlt: organisationAnbindung(this.config).verbunden && (await this.verknuepftePerson(g)) === null,
      /** Ohne Betreiber gibt es keinen Zahlungsbereich. */
      betreiber: betreiber ? { name: g.glaeubiger!.name, mandateText: g.glaeubiger!.mandateText } : null,
      lastschrift: betreiber && !!g.glaeubiger!.id && !!g.glaeubiger!.mandateText,
      weitereApps: g.weitereApps,
    };
  }

  async aendern(person: SitzungsPerson, eingabe: OrganisationSpeichern, ip: string): Promise<OrganisationAnsichtDTO> {
    const vorher = (await this.laden()) ?? leer();
    this.pruefeBasis(eingabe.revision, vorher.revision);
    if (!(await this.darfAendern(person, vorher))) {
      throw new ForbiddenException(
        organisationAnbindung(this.config).verbunden
          ? 'Ändern kann nur die mit der Verwaltung verknüpfte Person. Wende dich an deinen Anbieter.'
          : 'Keine Berechtigung.',
      );
    }
    const glaeubiger = vorher.glaeubiger;
    const betreiber = !!glaeubiger?.name;
    const lastschrift = betreiber && !!glaeubiger!.id && !!glaeubiger!.mandateText;

    const felder: Felder = { ...vorher.felder };
    const neu: Felder = {};
    for (const [pfad, roh] of Object.entries(eingabe.felder)) {
      if (!EINGABE.includes(pfad)) throw new BadRequestException(`${pfad}: unbekanntes Feld.`);
      if (pfad.startsWith('payment.') && !betreiber) continue; // ohne Betreiber kein Zahlungsbereich
      if (roh !== null && typeof roh !== 'string') throw new BadRequestException(`${pfad}: muss Text sein.`);
      const wert = normalisiere(roh);
      const art = FELDER.find((f) => f.pfad === pfad)!.art;
      if (wert !== null && wert.length > (GRENZE[pfad] ?? 500)) throw new BadRequestException(`${pfad}: ist zu lang.`);
      if (wert !== null && art === 'email' && !istEmail(wert)) throw new BadRequestException(`${pfad}: Bitte gib eine gültige E-Mail-Adresse an.`);
      if (wert !== null && art === 'method' && wert !== 'direct_debit' && wert !== 'bank_transfer') {
        throw new BadRequestException('Die Zahlungsart muss Lastschrift oder Überweisung sein.');
      }
      if (wert !== null && pfad === 'organisation.website' && !/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(wert)) {
        throw new BadRequestException('Die Webseite muss mit http:// oder https:// beginnen.');
      }
      neu[pfad] = pfad === 'contact.email' || pfad === 'billing.email' || pfad === 'deputy.email' ? wert?.toLowerCase() ?? null : wert;
    }
    Object.assign(felder, neu);
    for (const [pfad, wort] of Object.entries(PFLICHT)) {
      if (!felder[pfad]) throw new BadRequestException(`Bitte gib ${wort} an.`);
    }

    // Zahlung: Das Mandat wechselt nur mit einer neuen IBAN, dann Konto, BIC und Nachweis gemeinsam.
    const neueIban = normalisiereIban(eingabe.iban ?? '');
    const ibanNeu = betreiber && neueIban !== '' && neueIban !== vorher.iban;
    for (const pfad of MANDAT) {
      const gleichWert = (a: string | null | undefined, b: string | null | undefined) =>
        pfad === 'payment.bic' ? (a ?? '').toLowerCase() === (b ?? '').toLowerCase() : (a ?? '') === (b ?? '');
      if (!ibanNeu && pfad in neu && !gleichWert(neu[pfad], vorher.felder[pfad])) {
        throw new BadRequestException('Kontoinhaber:in und BIC lassen sich nur zusammen mit einer neuen IBAN ändern.');
      }
      if (!ibanNeu || !(pfad in neu)) felder[pfad] = vorher.felder[pfad] ?? null;
    }
    const methode = felder['payment.method'];
    if (methode === 'direct_debit' && !lastschrift && vorher.felder['payment.method'] !== 'direct_debit') {
      throw new BadRequestException('Lastschrift ist bei diesem Anbieter nicht möglich.');
    }
    if (betreiber && methode === 'direct_debit' && !ibanNeu && !vorher.ibanMaske) {
      throw new BadRequestException('Für die Lastschrift brauchen wir die IBAN.');
    }
    const naechster: Gespeichert = { ...vorher, felder };
    if (ibanNeu) {
      if (methode !== 'direct_debit') throw new BadRequestException('Eine IBAN gehört zur Lastschrift. Wähle die Zahlungsart Lastschrift.');
      if (!lastschrift) throw new BadRequestException('Lastschrift ist bei diesem Anbieter nicht möglich.');
      if (!ibanGueltig(neueIban)) throw new BadRequestException('Die IBAN sieht nicht gültig aus. Bitte prüfe sie.');
      if (!eingabe.einwilligung) throw new BadRequestException('Bitte bestätige den Wortlaut des SEPA-Lastschriftmandats.');
      // Die Referenz vergibt nur der Server; der gespeicherte Wortlaut trägt genau sie. Zu langer Wortlaut: ablehnen, nie abschneiden.
      const referenz = `SL-${randomBytes(5).toString('hex').toUpperCase()}`;
      const wortlaut = mandatWortlaut(glaeubiger!.mandateText!, {
        referenz,
        kontoinhaber: felder['payment.accountHolder'] ?? felder['organisation.name'] ?? '',
        organisation: felder['organisation.name'] ?? '',
      });
      if (wortlaut.length > 4000) throw new BadRequestException('Der Mandatswortlaut ist mit diesen Angaben zu lang (höchstens 4000 Zeichen).');
      const jetzt = new Date().toISOString();
      Object.assign(felder, {
        'payment.mandate.reference': referenz,
        'payment.mandate.text': wortlaut,
        'payment.mandate.grantedAt': jetzt,
        'payment.mandate.ip': ip,
        'payment.mandate.signedOn': jetzt.slice(0, 10),
      });
      Object.assign(naechster, { iban: neueIban, ibanMaske: maskiereIban(neueIban) });
    }

    const geaendert = [
      ...FELDER.map((f) => f.pfad).filter((p) => felder[p] !== vorher.felder[p]),
      ...(ibanNeu ? ['payment.iban'] : []),
    ];
    if (geaendert.length === 0) return this.ansicht(person);

    // Eine neue Kontaktadresse (die erste Eingabe zählt nicht) und ein neues Mandat: erst nach frischer Anmeldung.
    const neueAdresse = vorher.felder['contact.email'] !== null && felder['contact.email']!.toLowerCase() !== vorher.felder['contact.email']!.toLowerCase();
    if (neueAdresse || ibanNeu) {
      if (!eingabe.passwort) throw new UnauthorizedException('Bitte bestätige die Änderung mit deinem Passwort.');
      await this.auth.bestaetigePasswort(person.id, eingabe.passwort);
    }

    Object.assign(naechster, { geaendertAm: new Date().toISOString(), geaendertVon: { name: person.name, role: 'Admin' } });
    // Zwischen Lesen und Schreiben kein await auf Fremdes: Der Stand wird unter der Sperre neu gelesen. Hat sich der Datensatz
    // während der Passwortprüfung geändert (PUT der Verwaltung), gilt die Berechnung nicht mehr: 409.
    // Wer nur über die Kontaktadresse als verknüpft galt, wird jetzt fest eingetragen: das Recht überlebt eine neue Kontaktadresse.
    if (organisationAnbindung(this.config).verbunden) naechster.personId = person.id;
    await this.sperre(async (db) => {
      this.pruefeBasis(vorher.revision, (await this.laden(db))?.revision ?? 0);
      await this.speichern(naechster, db);
    });
    await this.nameAbgleichen(felder['organisation.name']);
    this.protokolliere(`Organisationsdaten geändert: ${geaendert.join(', ')}`);
    void this.meldung.melden();
    return this.ansicht(person);
  }

  private pruefeBasis(erwartet: number | undefined, aktuell: number): void {
    if (erwartet !== undefined && erwartet !== aktuell) {
      throw new ConflictException('Die Angaben wurden inzwischen geändert, bitte prüfen und erneut speichern.');
    }
  }
}
