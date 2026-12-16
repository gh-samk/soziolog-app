/**
 * DTOs der Organisationsdaten in der Verwaltung (Instanz-Vertrag 2 mit SaaS-Instant).
 * Die Feldnamen sind die Pfade des Vertragsschemas `organisation.v1.json` (z. B. `contact.email`);
 * leer ist `null`.
 */

/** Was die Einstellungen zeigen. Nie die IBAN (nur die Maske), nie die Herkunfts-IP des Mandats. */
export interface OrganisationAnsichtDTO {
  felder: Record<string, string | null>;
  /** `••••1234` oder null. */
  ibanMaske: string | null;
  /** Die Instanz hängt an SaaS-Instant (Rechte folgen dem Vertrag, Änderungen werden gemeldet). */
  verbunden: boolean;
  /** Die angemeldete Person darf ändern: ohne SaaS-Instant jede Admin-Person, sonst nur die verknüpfte. */
  darfAendern: boolean;
  /** Der Betreiber, bei dem die Organisation Kundin ist. Ohne ihn gibt es keinen Zahlungsbereich. */
  betreiber: { name: string | null; mandateText: string | null } | null;
  /** Der Betreiber hat Gläubiger-ID und Mandatswortlaut: Lastschrift ist möglich. */
  lastschrift: boolean;
  /** Weitere Apps der Organisation bei SaaS-Instant (Slugs); leer = keine. */
  weitereApps: string[];
  /** Stand des Datensatzes (steigt bei jedem Schreiben); das Formular schickt ihn als Basis mit. */
  revision: number;
  /** Mit SaaS-Instant, aber keine Person verknüpft: niemand kann in der App ändern (Reparatur über die Verwaltung). */
  verknuepfungFehlt: boolean;
}

export interface OrganisationSpeichernDTO {
  felder: Record<string, string | null>;
  /** Nur eine NEUE IBAN. */
  iban?: string;
  /** Der Wortlaut des SEPA-Mandats wurde gelesen und bestätigt. */
  einwilligung?: boolean;
  /** Für eine neue Kontaktadresse und ein neues Mandat. */
  passwort?: string;
  /** Die Revision, auf der das Formular beruht; weicht der Stand ab, antwortet der Server mit 409. */
  revision: number;
}

/**
 * Setzt die Platzhalter des Mandatswortlauts in EINEM Durchlauf ein (Funktionsform: `$&` im Kontoinhaber bleibt Text, und ein
 * eingesetzter Wert wird nicht noch einmal ersetzt). Fehlt `{mandateReference}`, wird die Referenz angehängt.
 */
export function mandatWortlaut(
  vorlage: string,
  werte: { referenz: string; kontoinhaber: string; organisation: string },
): string {
  const text = vorlage.includes('{mandateReference}') ? vorlage : `${vorlage} (Mandatsreferenz: {mandateReference})`;
  const karte: Record<string, string> = {
    mandateReference: werte.referenz,
    accountHolder: werte.kontoinhaber,
    organisation: werte.organisation,
  };
  return text.replace(/\{(mandateReference|accountHolder|organisation)\}/g, (_, k: string) => karte[k]);
}
