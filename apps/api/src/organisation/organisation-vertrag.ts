import { createHmac, randomUUID } from 'crypto';

/**
 * DER GEMEINSAME DATENSATZ EINER ORGANISATION (Instanz-Vertrag 2 mit SaaS-Instant).
 *
 * Eine Kopie des Feldvertrags aus saas-instant (`docs/contract/organisation.v1.json`,
 * `packages/shared/src/organisation.ts`); ohne den Abgleich, den macht allein die
 * Verwaltung. Feldnamen sind englisch und fest. Leer ist `null`, nie `''`.
 */

export const SCHEMA_VERSION = 1;

/** Kopfzeile der Änderungsmeldung und der signierten Antwort bei „Vertrag prüfen". */
export const SIGNATUR_KOPF = 'X-Organisation-Signature';
/** Tritt bei „Vertrag prüfen" an die Stelle der Instanz-Kennung. */
export const VERTRAGSPRUEFUNG = 'contract-check';

export type FeldArt = 'text' | 'email' | 'iban' | 'method' | 'datetime' | 'day';

export interface Feld {
  /** Pfad im Dokument. */
  pfad: string;
  art: FeldArt;
  /**
   * Felder der Einheit „mandate" wechseln nur gemeinsam: Eine neue IBAN heißt ein neues
   * Mandat, ein halb übernommenes (IBAN der einen, Wortlaut der anderen Seite) wäre ein
   * falscher Nachweis.
   */
  mandat?: true;
}

const f = (pfad: string, art: FeldArt = 'text', mandat?: true): Feld =>
  mandat ? { pfad, art, mandat } : { pfad, art };

export const FELDER: readonly Feld[] = [
  f('organisation.name'),
  f('organisation.legalForm'),
  f('organisation.website'),
  f('organisation.vatId'),
  f('address.street'),
  f('address.houseNumber'),
  f('address.postalCode'),
  f('address.city'),
  f('address.country'),
  f('billing.name'),
  f('billing.street'),
  f('billing.houseNumber'),
  f('billing.postalCode'),
  f('billing.city'),
  f('billing.country'),
  f('billing.email', 'email'),
  f('contact.name'),
  f('contact.email', 'email'),
  f('contact.phone'),
  f('contact.role'),
  f('deputy.name'),
  f('deputy.email', 'email'),
  f('deputy.phone'),
  f('deputy.role'),
  f('payment.method', 'method'),
  f('payment.accountHolder', 'text', true),
  f('payment.bic', 'text', true),
  f('payment.mandate.reference', 'text', true),
  f('payment.mandate.text', 'text', true),
  f('payment.mandate.grantedAt', 'datetime', true),
  f('payment.mandate.ip', 'text', true),
  f('payment.mandate.signedOn', 'day', true),
];

/** Die Felder ohne die IBAN: sie hat eine eigene Behandlung (verschlüsselt, nie im PUT). */
export type Felder = Record<string, string | null>;

const MAX_TEXT = 500;
const MAX_LANG = 4000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const IBAN_FORM = /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/;
const ISO_ZEIT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const TAG = /^\d{4}-\d{2}-\d{2}$/;

export const istEmail = (s: string): boolean => EMAIL.test(s) && s.length <= 254;

/** Zeichenkette ohne Leerraum an den Rändern, leer = `null`. */
export function normalisiere(wert: unknown): string | null {
  if (wert === null || wert === undefined) return null;
  const s = String(wert).trim();
  return s === '' ? null : s;
}

export const normalisiereIban = (iban: string): string => iban.replace(/\s+/g, '').toUpperCase();

/** `••••1234` — die einzige Form, in der eine IBAN je an einen Bildschirm geht. */
export function maskiereIban(iban: string | null | undefined): string | null {
  const sauber = normalisiereIban(iban ?? '');
  return sauber.length < 8 ? null : `••••${sauber.slice(-4)}`;
}

/** IBAN-Prüfsumme (ISO 7064, Modulo 97). */
export function ibanGueltig(iban: string): boolean {
  if (!IBAN_FORM.test(iban)) return false;
  const ziffern = (iban.slice(4) + iban.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let rest = 0;
  for (const z of ziffern) rest = (rest * 10 + Number(z)) % 97;
  return rest === 1;
}

const istObjekt = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const holePfad = (wurzel: unknown, pfad: string[]): unknown =>
  pfad.reduce<unknown>((n, k) => (istObjekt(n) ? n[k] : undefined), wurzel);

export function setzePfad(wurzel: Record<string, unknown>, pfad: string[], wert: unknown): void {
  let n = wurzel;
  for (const k of pfad.slice(0, -1)) n = (n[k] ??= {}) as Record<string, unknown>;
  n[pfad[pfad.length - 1]] = wert;
}

const GRUPPEN = ['organisation', 'address', 'billing', 'contact', 'deputy'] as const;

/** Erlaubte Eigenschaften je Gruppe (das Schema hat überall `additionalProperties: false`). */
function erlaubt(): Map<string, Set<string>> {
  const m = new Map<string, Set<string>>();
  for (const feld of FELDER) {
    const teile = feld.pfad.split('.');
    const gruppe = teile.slice(0, -1).join('.');
    m.set(gruppe, (m.get(gruppe) ?? new Set()).add(teile[teile.length - 1]));
  }
  m.get('payment')!.add('iban').add('ibanMasked').add('mandate');
  m.set('creditor', new Set(['name', 'id', 'mandateText']));
  m.set('meta', new Set(['changedBy', 'changedAt', 'otherApps']));
  m.set('meta.changedBy', new Set(['name', 'role']));
  return m;
}
const ERLAUBT = erlaubt();

/**
 * Prüft ein Dokument gegen das Schema. `vonApp`: Antwort dieser Instanz (`GET`, darf die volle
 * IBAN tragen); `anApp`: Anfrage der Verwaltung (`PUT`, die volle IBAN ist verboten). Ergebnis:
 * Liste der Befunde, leer = in Ordnung.
 */
export function pruefeDokument(doc: unknown, richtung: 'vonApp' | 'anApp'): string[] {
  const probleme: string[] = [];
  if (!istObjekt(doc)) return ['Das Dokument ist kein Objekt.'];
  if (doc['schemaVersion'] !== SCHEMA_VERSION) probleme.push('schemaVersion: muss 1 sein.');
  for (const k of Object.keys(doc)) {
    if (k !== 'schemaVersion' && !GRUPPEN.includes(k as never) && !['payment', 'creditor', 'meta'].includes(k)) {
      probleme.push(`${k}: unbekannte Eigenschaft.`);
    }
  }
  for (const [gruppe, namen] of ERLAUBT) {
    const knoten = holePfad(doc, gruppe.split('.'));
    if (knoten === undefined || knoten === null) continue;
    if (!istObjekt(knoten)) {
      probleme.push(`${gruppe}: muss ein Objekt sein.`);
      continue;
    }
    for (const k of Object.keys(knoten)) if (!namen.has(k)) probleme.push(`${gruppe}.${k}: unbekannte Eigenschaft.`);
  }

  for (const feld of FELDER) {
    const wert = holePfad(doc, feld.pfad.split('.'));
    if (wert === undefined || wert === null) continue;
    if (typeof wert !== 'string') {
      probleme.push(`${feld.pfad}: muss Text oder null sein.`);
      continue;
    }
    const grenze = feld.pfad === 'payment.mandate.text' ? MAX_LANG : MAX_TEXT;
    if (wert.length > grenze) probleme.push(`${feld.pfad}: zu lang (höchstens ${grenze} Zeichen).`);
    if (feld.art === 'email' && wert.trim() !== '' && !istEmail(wert.trim())) {
      probleme.push(`${feld.pfad}: keine gültige E-Mail-Adresse.`);
    }
    if (feld.art === 'method' && wert !== 'direct_debit' && wert !== 'bank_transfer') {
      probleme.push(`${feld.pfad}: muss direct_debit oder bank_transfer sein.`);
    }
    if (feld.art === 'datetime' && !ISO_ZEIT.test(wert)) probleme.push(`${feld.pfad}: muss ein ISO-8601-Zeitpunkt sein.`);
    if (feld.art === 'day' && !TAG.test(wert)) probleme.push(`${feld.pfad}: muss ein Tag (JJJJ-MM-TT) sein.`);
  }

  const zahlung = doc['payment'];
  if (istObjekt(zahlung)) {
    const iban = zahlung['iban'];
    if (richtung === 'anApp' && iban !== undefined) probleme.push('payment.iban: darf in einer Anfrage an eine Instanz nie stehen.');
    if (richtung === 'vonApp' && iban !== undefined && iban !== null) {
      if (typeof iban !== 'string' || !IBAN_FORM.test(normalisiereIban(iban))) probleme.push('payment.iban: keine gültige IBAN.');
    }
    const maske = zahlung['ibanMasked'];
    if (maske !== undefined && maske !== null && (typeof maske !== 'string' || maske.length > 40)) {
      probleme.push('payment.ibanMasked: muss Text oder null sein.');
    }
  }

  if (normalisiere(holePfad(doc, ['contact', 'email'])) === null) probleme.push('contact.email: ist Pflicht.');

  const meta = doc['meta'];
  if (istObjekt(meta)) {
    const am = meta['changedAt'];
    if (am !== undefined && am !== null && (typeof am !== 'string' || !ISO_ZEIT.test(am))) {
      probleme.push('meta.changedAt: muss ein ISO-8601-Zeitpunkt sein.');
    }
    const von = meta['changedBy'];
    if (von !== undefined && von !== null && !istObjekt(von)) probleme.push('meta.changedBy: muss ein Objekt sein.');
    const apps = meta['otherApps'];
    if (apps !== undefined && (!Array.isArray(apps) || apps.length > 50 || apps.some((s) => typeof s !== 'string' || s.length > 100))) {
      probleme.push('meta.otherApps: muss eine Liste von Texten sein.');
    }
  }
  const glaeubiger = doc['creditor'];
  if (istObjekt(glaeubiger)) {
    for (const k of ['name', 'id', 'mandateText']) {
      const w = glaeubiger[k];
      if (w !== undefined && w !== null && (typeof w !== 'string' || w.length > (k === 'mandateText' ? MAX_LANG : MAX_TEXT))) {
        probleme.push(`creditor.${k}: muss Text (höchstens ${k === 'mandateText' ? MAX_LANG : MAX_TEXT} Zeichen) oder null sein.`);
      }
    }
  }
  return probleme;
}

/** `t=<Unix-Sekunden>,n=<Nonce>,v1=<HMAC-SHA256 hex>` über `<t>.<n>.<Kennung>` (Abschnitt 4 der Anleitung). */
export function signaturKopf(
  schluessel: string,
  kennung: string,
  nonce: string = randomUUID(),
  jetzt: number = Date.now(),
): string {
  const t = Math.floor(jetzt / 1000);
  const v1 = createHmac('sha256', schluessel).update(`${t}.${nonce}.${kennung}`, 'utf8').digest('hex');
  return `t=${t},n=${nonce},v1=${v1}`;
}

/** Wartezeit bis zum nächsten Versuch nach dem n-ten Fehlschlag: 1 Minute, 10 Minuten, 1 Stunde, danach stündlich. */
export const wartezeitMs = (versuche: number): number => [60_000, 600_000, 3_600_000][versuche - 1] ?? 3_600_000;
