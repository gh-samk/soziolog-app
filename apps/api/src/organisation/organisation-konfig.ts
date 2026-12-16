import type { ConfigService } from '@nestjs/config';

/** Token und Schlüssel gelten erst ab 32 Zeichen (wie `METRICS_TOKEN`), sonst gibt es den Vertrag nicht. */
const MINDESTLAENGE = 32;

export interface OrganisationAnbindung {
  token: string;
  signierSchluessel: string;
  meldeUrl: string;
  /** Die Verwaltung darf lesen und schreiben (`GET`/`PUT`). */
  tokenGesetzt: boolean;
  /** Alle drei Variablen sind da: Rechte und Zahlungsbereich folgen dem Vertrag, Änderungen werden gemeldet. */
  verbunden: boolean;
}

/** Liest `ORGANISATION_*` aus der Umgebung. Ohne alle drei läuft die Instanz eigenständig. */
export function organisationAnbindung(config: ConfigService): OrganisationAnbindung {
  const lies = (name: string) => config.get<string>(name)?.trim() ?? '';
  const token = lies('ORGANISATION_TOKEN');
  const signierSchluessel = lies('ORGANISATION_SIGNING_KEY');
  const meldeUrl = lies('ORGANISATION_NOTIFY_URL');
  const urlGueltig = (() => {
    try {
      return ['http:', 'https:'].includes(new URL(meldeUrl).protocol);
    } catch {
      return false;
    }
  })();
  const tokenGesetzt = token.length >= MINDESTLAENGE;
  return {
    token,
    signierSchluessel,
    meldeUrl,
    tokenGesetzt,
    verbunden: tokenGesetzt && signierSchluessel.length >= MINDESTLAENGE && urlGueltig,
  };
}
