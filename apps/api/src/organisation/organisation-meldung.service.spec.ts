import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MELDUNG_SCHLUESSEL, OrganisationMeldungService } from './organisation-meldung.service';
import { signaturKopf } from './organisation-vertrag';
import { MELDE_URL, SCHLUESSEL, VERBUNDEN, konfigDoppel } from '../test-support/organisation-doppel';

const JETZT = Date.UTC(2026, 11, 15, 10, 0, 0);
const KEINE = { versuche: 0, naechsterVersuch: '' };

function baue(env: Record<string, string> = VERBUNDEN) {
  const konfig = konfigDoppel();
  const service = new OrganisationMeldungService(konfig as never, new ConfigService(env));
  const offen = async () => {
    const roh = konfig.speicher.get(MELDUNG_SCHLUESSEL);
    const v = roh ? JSON.parse(roh) : KEINE;
    return v.naechsterVersuch !== '' ? v : null;
  };
  return { service, konfig, offen };
}

let fetchSpy: jest.SpyInstance;
beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  fetchSpy = jest.spyOn(globalThis, 'fetch');
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('OrganisationMeldungService', () => {
  it('signierter POST ohne Körper an ORGANISATION_NOTIFY_URL, Kennung = letzter Pfadteil; Erfolg: nichts vorgemerkt', async () => {
    const { service, offen } = baue();
    fetchSpy.mockResolvedValue(new Response(null, { status: 202 }));
    await service.melden();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe(MELDE_URL);
    expect(init.method).toBe('POST');
    expect(init.body).toBeUndefined();
    expect(init.redirect).toBe('manual');
    const kopf = init.headers['X-Organisation-Signature'] as string;
    const m = /^t=(\d+),n=([A-Za-z0-9_-]{8,64}),v1=([0-9a-f]{64})$/.exec(kopf)!;
    expect(m).not.toBeNull();
    expect(signaturKopf(SCHLUESSEL, 'instanz-1', m[2], Number(m[1]) * 1000)).toBe(kopf);
    expect(await offen()).toBeNull();
  });

  it('ein Fehlschlag wird vorgemerkt, der Versuch kommt nach der Wartezeit wieder (auch nach Neustart) und löscht die Vormerkung', async () => {
    const { service, konfig, offen } = baue();
    jest.useFakeTimers({ now: JETZT, doNotFake: ['nextTick', 'setImmediate'] });
    fetchSpy.mockRejectedValue(new Error('offline'));
    await service.melden();
    // der direkte Versuch beim Speichern zählt nicht: versuche = 0, Wartezeit 1 Minute
    expect(await offen()).toEqual({ versuche: 0, naechsterVersuch: new Date(JETZT + 60_000).toISOString() });

    await jest.advanceTimersByTimeAsync(60_000); // zweiter Versuch scheitert, jetzt 10 Minuten
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(await offen()).toEqual({ versuche: 1, naechsterVersuch: new Date(JETZT + 60_000 + 600_000).toISOString() });

    // Neustart: der Zeitgeber ist weg, die Vormerkung steht noch
    service.onModuleDestroy();
    fetchSpy.mockResolvedValue(new Response(null, { status: 202 }));
    const neu = new OrganisationMeldungService(konfig as never, new ConfigService(VERBUNDEN));
    await neu.onModuleInit();
    await jest.advanceTimersByTimeAsync(600_000);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(await offen()).toBeNull();
    neu.onModuleDestroy();
  });

  it('nach der dritten Wiederholung stündlich', async () => {
    const { service, offen } = baue();
    jest.useFakeTimers({ now: JETZT, doNotFake: ['nextTick', 'setImmediate'] });
    fetchSpy.mockResolvedValue(new Response(null, { status: 500 }));
    await service.melden();
    await jest.advanceTimersByTimeAsync(60_000);
    await jest.advanceTimersByTimeAsync(600_000);
    await jest.advanceTimersByTimeAsync(3_600_000);
    const v = await offen();
    expect(v.versuche).toBe(3); // nur Versuche des Zeitgebers
    expect(Date.parse(v.naechsterVersuch) - Date.now()).toBe(3_600_000);
    service.onModuleDestroy();
  });

  it('ein ungültiger Status (401) zählt als Fehlschlag', async () => {
    const { service, offen } = baue();
    jest.useFakeTimers({ now: JETZT, doNotFake: ['nextTick', 'setImmediate'] });
    fetchSpy.mockResolvedValue(new Response(null, { status: 401 }));
    await service.melden();
    expect(await offen()).toMatchObject({ versuche: 0 });
    service.onModuleDestroy();
  });

  it('ohne Token, Schlüssel oder Adresse (oder zu kurz) passiert nichts, auch beim Start', async () => {
    for (const aus of [
      { ORGANISATION_NOTIFY_URL: '' },
      { ORGANISATION_SIGNING_KEY: '' },
      { ORGANISATION_TOKEN: 'kurz' },
      { ORGANISATION_SIGNING_KEY: 'kurz' },
    ]) {
      const { service, konfig } = baue({ ...VERBUNDEN, ...aus });
      konfig.speicher.set(MELDUNG_SCHLUESSEL, JSON.stringify({ versuche: 3, naechsterVersuch: new Date().toISOString() }));
      await service.onModuleInit();
      await service.melden();
      expect(service.verbunden()).toBe(false);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('unvollständige Variablen: Start ohne Fehler, Warnung ohne Werte, kein Abgleich', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service } = baue({ ORGANISATION_TOKEN: VERBUNDEN.ORGANISATION_TOKEN });
    await expect(service.onModuleInit()).resolves.toBeUndefined();
    await service.melden();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('unvollständig');
    expect(String(warn.mock.calls[0][0])).not.toContain(VERBUNDEN.ORGANISATION_TOKEN);
    expect(fetchSpy).not.toHaveBeenCalled();
    // jede unvollständige Mischung: Start ohne Fehler, Warnung, kein Abgleich
    for (const teil of <Record<string, string>[]>[
      { ORGANISATION_SIGNING_KEY: VERBUNDEN.ORGANISATION_SIGNING_KEY },
      { ORGANISATION_NOTIFY_URL: VERBUNDEN.ORGANISATION_NOTIFY_URL },
      { ORGANISATION_TOKEN: VERBUNDEN.ORGANISATION_TOKEN, ORGANISATION_NOTIFY_URL: VERBUNDEN.ORGANISATION_NOTIFY_URL },
    ]) {
      warn.mockClear();
      const b = baue(teil);
      await expect(b.service.onModuleInit()).resolves.toBeUndefined();
      await b.service.melden();
      expect(b.service.verbunden()).toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    // ganz ohne Variablen: keine Warnung
    warn.mockClear();
    await baue({}).service.onModuleInit();
    expect(warn).not.toHaveBeenCalled();
  });

  it('eine ungültige Adresse (kein http/https) schaltet den Abgleich aus: Warnung beim Start, kein Aufruf, keine Vormerkung', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    for (const url of ['ftp://hub/x', 'keine url', 'javascript:alert(1)']) {
      const { service, offen } = baue({ ...VERBUNDEN, ORGANISATION_NOTIFY_URL: url });
      warn.mockClear();
      await service.onModuleInit();
      await service.melden();
      expect(service.verbunden()).toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(await offen()).toBeNull();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('ein Fehler beim Vormerken wirft nie nach außen (Speichern darf nicht scheitern)', async () => {
    const { service, konfig } = baue();
    fetchSpy.mockRejectedValue(new Error('offline'));
    konfig.setze.mockRejectedValue(new Error('db weg'));
    await expect(service.melden()).resolves.toBeUndefined();
  });
});
