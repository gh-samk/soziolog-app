import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { KonfigService } from '../konfig/konfig.service';
import { organisationAnbindung } from './organisation-konfig';
import { SIGNATUR_KOPF, signaturKopf, wartezeitMs } from './organisation-vertrag';

/** Schlüssel der Vormerkung in der Systemkonfiguration. */
export const MELDUNG_SCHLUESSEL = 'organisation_meldung';

interface Vormerkung {
  versuche: number;
  naechsterVersuch: string;
}

/**
 * Meldet SaaS-Instant „meine Organisationsdaten haben sich geändert": ein signierter `POST`
 * ohne Daten. Die Verwaltung holt den Stand danach selbst per `GET`.
 *
 * Scheitert die Zustellung, wird sie in der Systemkonfiguration vorgemerkt und nach 1 Minute,
 * 10 Minuten, 1 Stunde und danach stündlich wiederholt, auch nach einem Neustart
 * (`onModuleInit`). Bei Erfolg verschwindet die Vormerkung. Der nächtliche Abgleich der
 * Verwaltung fängt zusätzlich eine Meldung auf, die nie vorgemerkt werden konnte.
 */
@Injectable()
export class OrganisationMeldungService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OrganisationMeldungService.name);
  private zeitgeber: NodeJS.Timeout | undefined;

  constructor(
    private readonly konfig: KonfigService,
    private readonly config: ConfigService,
  ) {}

  verbunden(): boolean {
    return organisationAnbindung(this.config).verbunden;
  }

  async onModuleInit(): Promise<void> {
    const a = organisationAnbindung(this.config);
    if (!a.verbunden) {
      if (a.token || a.signierSchluessel || a.meldeUrl) {
        this.logger.warn(
          'ORGANISATION_TOKEN, ORGANISATION_SIGNING_KEY (je mindestens 32 Zeichen) und ORGANISATION_NOTIFY_URL (gültige http(s)-Adresse) gehören zusammen: Die Variablen sind unvollständig oder ungültig, der Abgleich mit SaaS-Instant ist aus.',
        );
      }
      return;
    }
    const offen = await this.vormerkung();
    if (offen.naechsterVersuch !== '') this.plane(offen.naechsterVersuch);
  }

  onModuleDestroy(): void {
    clearTimeout(this.zeitgeber);
  }

  private async vormerkung(): Promise<Vormerkung> {
    try {
      const roh = await this.konfig.hole(MELDUNG_SCHLUESSEL);
      const v = roh ? (JSON.parse(roh) as Partial<Vormerkung>) : {};
      return { versuche: Number(v.versuche) || 0, naechsterVersuch: v.naechsterVersuch ?? '' };
    } catch {
      return { versuche: 0, naechsterVersuch: '' };
    }
  }

  private plane(naechsterVersuch: string): void {
    clearTimeout(this.zeitgeber);
    const warten = Math.max(0, Date.parse(naechsterVersuch) - Date.now());
    this.zeitgeber = setTimeout(() => void this.melden(true), Number.isNaN(warten) ? 0 : warten);
    this.zeitgeber.unref();
  }

  private async sende(): Promise<boolean> {
    const { meldeUrl, signierSchluessel } = organisationAnbindung(this.config);
    let kennung: string;
    try {
      const u = new URL(meldeUrl);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Protokoll');
      kennung = u.pathname.split('/').filter(Boolean).pop() ?? '';
    } catch {
      this.logger.warn('ORGANISATION_NOTIFY_URL ist ungültig, die Verwaltung wird nicht benachrichtigt.');
      return false;
    }
    try {
      // Frische Nonce je Versuch; keine Weiterleitung (die Signatur gilt nur dieser Adresse).
      const antwort = await fetch(meldeUrl, {
        method: 'POST',
        headers: { [SIGNATUR_KOPF]: signaturKopf(signierSchluessel, kennung) },
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      });
      if (antwort.ok) return true;
      this.logger.warn(`Änderungsmeldung an die Verwaltung: Status ${antwort.status}`);
    } catch (e) {
      this.logger.warn(`Änderungsmeldung an die Verwaltung gescheitert: ${(e as Error).message}`);
    }
    return false;
  }

  /**
   * Aufrufer lassen die Zusage los (`void`): ein Fehler darf das Speichern nie behindern.
   * Ohne Anbindung passiert nichts.
   */
  async melden(vomZeitgeber = false): Promise<void> {
    if (!this.verbunden()) return;
    try {
      const offen = await this.vormerkung();
      if (await this.sende()) {
        clearTimeout(this.zeitgeber);
        if (offen.naechsterVersuch !== '') await this.konfig.setze(MELDUNG_SCHLUESSEL, JSON.stringify({ versuche: 0, naechsterVersuch: '' }));
        return;
      }
      // `versuche` zählt nur die Versuche des Zeitgebers; der direkte Versuch beim Speichern ist der nullte (Wartezeit 1 Minute).
      const versuche = vomZeitgeber ? offen.versuche + 1 : offen.versuche;
      const naechsterVersuch = new Date(Date.now() + wartezeitMs(versuche + 1)).toISOString();
      await this.konfig.setze(MELDUNG_SCHLUESSEL, JSON.stringify({ versuche, naechsterVersuch }));
      this.plane(naechsterVersuch);
    } catch (e) {
      this.logger.warn(`Änderungsmeldung konnte nicht vorgemerkt werden: ${(e as Error).message}`);
    }
  }
}
