import { BadRequestException, ConflictException, ForbiddenException, Logger, NotFoundException, PreconditionFailedException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { pruefeDokument } from './organisation-vertrag';
import {
  BETREIBER,
  IBAN,
  VERBUNDEN,
  baueOrganisation,
  dokument,
  eingabe,
  sitzung,
} from '../test-support/organisation-doppel';

beforeAll(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});

const anna = sitzung({ id: 'anna' });
const ben = sitzung({ id: 'ben', name: 'Ben' });
const personen = [
  { id: 'anna', loginEmail: 'kontakt@example.de', istAdmin: true, aktiv: true, name: 'Anna' },
  { id: 'ben', loginEmail: 'ben@example.de', istAdmin: true, aktiv: true, name: 'Ben' },
];

/** Legt den Stand der Verwaltung ab, mit Betreiber (Zahlungsbereich) auf Wunsch. */
async function mitStand(env: Record<string, string> = VERBUNDEN, ueber: Record<string, unknown> = {}) {
  const t = baueOrganisation(env, personen);
  await t.service.ersetzen(dokument({ creditor: BETREIBER, address: { street: 'Hauptstr.', postalCode: '10115', city: 'Berlin', country: 'Deutschland' }, billing: { email: 'r@example.de' }, ...ueber }));
  return t;
}

describe('GET: dokument()', () => {
  it('404, solange es keinen Datensatz oder keine Kontaktadresse gibt', async () => {
    const { service } = baueOrganisation(VERBUNDEN);
    await expect(service.dokument()).rejects.toBeInstanceOf(NotFoundException);
  });

  it('Schema v1: leer ist null, nie "", Pflicht ist contact.email, kein creditor in dieser Richtung', async () => {
    const { service } = await mitStand();
    const doc = await service.dokument();
    expect(pruefeDokument(doc, 'vonApp')).toEqual([]);
    expect(doc).toMatchObject({
      schemaVersion: 1,
      organisation: { name: 'Praxis Müller', legalForm: null },
      address: { street: 'Hauptstr.', houseNumber: null },
      contact: { email: 'kontakt@example.de', phone: null },
      payment: { method: null, iban: null, ibanMasked: null, mandate: { reference: null, text: null, grantedAt: null, ip: null } },
    });
    expect(JSON.stringify(doc)).not.toContain('""');
    expect(doc).not.toHaveProperty('creditor');
  });

  it('die volle IBAN steht nur hier, daneben die Maske', async () => {
    const t = await mitStand();
    await t.service.aendern(anna, { ...eingabe({ 'payment.method': 'direct_debit', 'payment.accountHolder': 'Praxis' }), iban: IBAN, einwilligung: true, passwort: 'x' }, '203.0.113.7');
    expect((await t.service.dokument()).payment).toMatchObject({ iban: IBAN, ibanMasked: '••••3000' });
  });
});

describe('PUT: ersetzen()', () => {
  it('übernimmt Stand, Betreiber, weitere Apps und Meta; löst keine Änderungsmeldung aus', async () => {
    const t = baueOrganisation(VERBUNDEN, personen);
    await t.service.ersetzen(
      dokument({
        address: { street: 'Hauptstr.', city: 'Berlin' },
        billing: { email: 'rechnung@example.de' },
        payment: { method: 'direct_debit' },
        creditor: BETREIBER,
        meta: { changedAt: '2026-12-10T08:00:00Z', changedBy: { name: 'Admin', role: 'Betreiber' }, otherApps: ['hysocial'] },
      }),
    );
    expect(t.meldung.melden).not.toHaveBeenCalled();
    const doc = await t.service.dokument();
    expect(doc).toMatchObject({
      address: { street: 'Hauptstr.', city: 'Berlin' },
      billing: { email: 'rechnung@example.de' },
      payment: { method: 'direct_debit' },
      meta: { changedAt: '2026-12-10T08:00:00Z', changedBy: { name: 'Admin', role: 'Betreiber' } },
    });
    const ansicht = await t.service.ansicht(anna);
    expect(ansicht.betreiber?.name).toBe('Grüne Horizonte');
    expect(ansicht.weitereApps).toEqual(['hysocial']);
  });

  it('der Name der Organisation folgt dem Datensatz', async () => {
    const t = await mitStand();
    expect(t.organisationen.name).toBe('Praxis Müller');
  });

  it('Schema-Ablehnung: 400, der bisherige Stand bleibt unberührt', async () => {
    const t = await mitStand();
    for (const schlecht of [
      { ...dokument(), extra: 1 },
      dokument({ contact: { email: 'keine-mail' } }),
      dokument({ payment: { iban: IBAN } }),
      'text',
    ]) {
      await expect(t.service.ersetzen(schlecht)).rejects.toBeInstanceOf(BadRequestException);
    }
    expect((await t.service.dokument()).organisation).toMatchObject({ name: 'Praxis Müller' });
  });

  describe('Mandat', () => {
    const mandat = {
      method: 'direct_debit',
      accountHolder: 'Praxis',
      bic: 'COBADEFF',
      ibanMasked: '••••3000',
      mandate: { reference: 'SL-AAAAAAAAAA', text: 'Wortlaut', grantedAt: '2026-12-01T10:00:00.000Z', ip: '192.0.2.1', signedOn: '2026-12-01' },
    };

    async function mitMandat() {
      const t = await mitStand();
      await t.service.ersetzen(dokument({ creditor: BETREIBER, payment: mandat }));
      return t;
    }

    it('ohne neue Maske bleibt das Mandat samt voller IBAN; dieselbe Maske und leere Nachweisfelder ändern nichts', async () => {
      const t = await mitMandat();
      // Die volle IBAN der Instanz (lokal erfasst) bleibt bei einem PUT ohne neue Maske
      const gespeichert = JSON.parse(t.konfig.speicher.get('organisation_daten')!);
      t.konfig.speicher.set('organisation_daten', JSON.stringify({ ...gespeichert, iban: IBAN }));
      await t.service.ersetzen(dokument({ payment: { method: 'direct_debit', ibanMasked: null, accountHolder: 'Praxis', bic: 'COBADEFF' } }));
      await t.service.ersetzen(dokument({ payment: { method: 'direct_debit', ibanMasked: '••••3000', accountHolder: 'Praxis', bic: 'COBADEFF', mandate: {} } }));
      expect((await t.service.dokument()).payment).toMatchObject({
        iban: IBAN,
        accountHolder: 'Praxis',
        mandate: { reference: 'SL-AAAAAAAAAA', text: 'Wortlaut', ip: '192.0.2.1' },
      });
    });

    it('Kontoinhaber:in und BIC korrigiert die Verwaltung auch ohne neue Maske; IBAN und Nachweis bleiben, BIC-Schreibweise ist keine Änderung', async () => {
      const t = await mitMandat();
      const gespeichert = JSON.parse(t.konfig.speicher.get('organisation_daten')!);
      t.konfig.speicher.set('organisation_daten', JSON.stringify({ ...gespeichert, iban: IBAN }));
      const rev = (await t.service.lesen()).revision;
      await t.service.ersetzen(dokument({ payment: { ...mandat, accountHolder: 'Praxis Korrigiert', bic: 'cobadeff', mandate: {} } }));
      expect((await t.service.dokument()).payment).toMatchObject({
        iban: IBAN,
        accountHolder: 'Praxis Korrigiert',
        bic: 'COBADEFF',
        mandate: { reference: 'SL-AAAAAAAAAA', text: 'Wortlaut', ip: '192.0.2.1' },
      });
      expect((await t.service.lesen()).revision).toBe(rev + 1);
      // nur andere BIC-Schreibweise und gleicher Halter: nichts zu schreiben
      await t.service.ersetzen(dokument({ payment: { ...mandat, accountHolder: 'Praxis Korrigiert', bic: 'CobaDeFF', mandate: {} } }));
      expect((await t.service.lesen()).revision).toBe(rev + 1);
    });

    it('andere Maske: Maske und Nachweis der anderen App werden übernommen, die volle IBAN dieser Instanz entfällt', async () => {
      const t = await mitMandat();
      await t.service.ersetzen(
        dokument({ payment: { method: 'direct_debit', ibanMasked: '••••9999', accountHolder: 'Andere', mandate: { reference: 'TM-BBBBBBBBBB', text: 'Anderer Wortlaut', ip: '2001:db8::7' } } }),
      );
      expect((await t.service.dokument()).payment).toMatchObject({
        iban: null,
        ibanMasked: '••••9999',
        accountHolder: 'Andere',
        mandate: { reference: 'TM-BBBBBBBBBB', text: 'Anderer Wortlaut', ip: '2001:db8::7' },
      });
    });

    it('gleiche letzte vier Ziffern, aber neue Referenz: das neue Mandat gilt (die Referenz entscheidet, nicht nur die Maske)', async () => {
      const t = await mitMandat();
      await t.service.ersetzen(dokument({ payment: { ...mandat, mandate: { reference: 'TM-NEU0000002', text: 'Neu' } } }));
      expect((await t.service.dokument()).payment).toMatchObject({ iban: null, ibanMasked: '••••3000', mandate: { reference: 'TM-NEU0000002', text: 'Neu' } });
    });
  });
});

describe('Rechte', () => {
  it('mit SaaS-Instant ändert nur die verknüpfte Person (Anmeldeadresse = Kontaktadresse); die andere Admin-Person liest nur', async () => {
    const t = await mitStand();
    expect((await t.service.ansicht(anna)).darfAendern).toBe(true);
    expect((await t.service.ansicht(ben)).darfAendern).toBe(false);
    await expect(t.service.aendern(ben, eingabe({ 'organisation.name': 'Anders' }), '203.0.113.7')).rejects.toBeInstanceOf(ForbiddenException);
    expect((await t.service.dokument()).organisation).toMatchObject({ name: 'Praxis Müller' });
    await expect(t.service.aendern(anna, eingabe({ 'organisation.name': 'Neu' }), '203.0.113.7')).resolves.toBeDefined();
  });

  it('die bei der Einrichtung verknüpfte Person gilt, auch wenn ihre Adresse nicht die Kontaktadresse ist', async () => {
    const t = await mitStand(VERBUNDEN, { contact: { email: 'andere-adresse@example.de' } });
    // Keine verknüpfte Person und keine Admin-Person mit der Kontaktadresse: niemand ändert, der Hinweis sagt es
    const a = await t.service.ansicht(anna);
    expect([a.darfAendern, a.verknuepfungFehlt]).toEqual([false, true]);
    await t.service.verknuepfe('ben');
    expect((await t.service.ansicht(anna)).darfAendern).toBe(false);
    expect((await t.service.ansicht(ben)).darfAendern).toBe(true);
  });

  it('gibt es keine verknüpfte Person, ändert niemand (403); nach einer Adressänderung der Verwaltung greift die Kontaktadresse', async () => {
    const t = await mitStand(VERBUNDEN, { contact: { email: 'unbekannt@example.de' } });
    for (const p of [anna, ben]) {
      expect((await t.service.ansicht(p)).darfAendern).toBe(false);
      await expect(t.service.aendern(p, eingabe({ 'organisation.name': 'Von mir' }), 'ip')).rejects.toThrow('verknüpfte Person');
    }
    await t.service.ersetzen(dokument({ contact: { email: 'kontakt@example.de' } }));
    expect((await t.service.ansicht(anna)).darfAendern).toBe(true);
  });

  it('ist die verknüpfte Person deaktiviert, entfällt die Verknüpfung: niemand ändert', async () => {
    const t = baueOrganisation(VERBUNDEN, [{ ...personen[0], aktiv: false }, personen[1]]);
    await t.service.ersetzen(dokument());
    await t.service.verknuepfe('anna');
    expect((await t.service.ansicht(ben)).darfAendern).toBe(false);
  });

  it('ohne SaaS-Instant gilt die übliche Admin-Rolle (jede Admin-Person ändert)', async () => {
    const t = await mitStand({});
    expect((await t.service.ansicht(ben)).darfAendern).toBe(true);
    expect((await t.service.ansicht(ben)).verbunden).toBe(false);
    await expect(t.service.aendern(ben, eingabe({ 'organisation.name': 'Von Ben' }), '203.0.113.7')).resolves.toBeDefined();
  });

  it('verknüpfe() setzt nur beim ersten Mal und ohne Datensatz gar nichts', async () => {
    const leer = baueOrganisation(VERBUNDEN, personen);
    await leer.service.verknuepfe('anna');
    expect(leer.konfig.speicher.size).toBe(0);
    const t = await mitStand();
    await t.service.verknuepfe('ben');
    await t.service.verknuepfe('anna');
    expect(JSON.parse(t.konfig.speicher.get('organisation_daten')!).personId).toBe('ben');
  });
});

describe('aendern(): Eingabe und Meldung', () => {
  it('Pflichtfelder und Formate: Name, Anschrift, Rechnungs- und Kontakt-E-Mail; Telefon und Stellvertretung bleiben optional', async () => {
    const t = baueOrganisation({});
    await expect(t.service.aendern(anna, eingabe({ 'organisation.name': '  ' }), 'ip')).rejects.toThrow('den Namen der Organisation');
    await expect(t.service.aendern(anna, eingabe({ 'contact.email': 'keine' }), 'ip')).rejects.toThrow('gültige E-Mail');
    await expect(t.service.aendern(anna, eingabe({ 'organisation.website': 'ftp://x' }), 'ip')).rejects.toThrow('http');
    await expect(t.service.aendern(anna, eingabe({ 'unbekannt.feld': 'x' }), 'ip')).rejects.toThrow('unbekanntes Feld');
    await expect(t.service.aendern(anna, eingabe({ 'contact.phone': 5 }), 'ip')).rejects.toThrow('muss Text sein');
    await expect(t.service.aendern(anna, eingabe({ 'payment.mandate.ip': 'gefälscht' }), 'ip')).rejects.toThrow('unbekanntes Feld');
    const ok = await t.service.aendern(anna, eingabe(), 'ip');
    expect(ok.felder['contact.phone']).toBeNull();
    expect(ok.felder['deputy.name']).toBeNull();
    // E-Mail-Adressen werden kleingeschrieben
    expect(ok.felder['billing.email']).toBe('rechnung@example.de');
  });

  it('meldet jede Änderung an SaaS-Instant, unveränderte Angaben nicht; Name der Zeile Organisation folgt', async () => {
    const t = await mitStand();
    await t.service.aendern(anna, eingabe(), 'ip');
    expect(t.meldung.melden).toHaveBeenCalledTimes(1);
    expect(t.organisationen.name).toBe('Verein Ostend e. V.');
    await t.service.aendern(anna, eingabe(), 'ip');
    expect(t.meldung.melden).toHaveBeenCalledTimes(1);
  });

  it('der Datensatz trägt, wer wann geändert hat', async () => {
    const t = baueOrganisation({});
    await t.service.aendern(anna, eingabe(), 'ip');
    const doc = (await t.service.dokument()) as { meta: { changedBy: unknown; changedAt: string } };
    expect(doc.meta.changedBy).toEqual({ name: 'Anna Admin', role: 'Admin' });
    expect(doc.meta.changedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('ohne Datensatz zeigt die Ansicht den Namen der Organisation aus der Einrichtung', async () => {
    const t = baueOrganisation({});
    expect((await t.service.ansicht(anna)).felder['organisation.name']).toBe('Alt e. V.');
  });
});

describe('Passwort', () => {
  it('die erste Kontaktadresse braucht kein Passwort, eine neue schon (fehlt: 401, falsch: Fehler des Prüfers, richtig: gespeichert)', async () => {
    const t = baueOrganisation({}, personen);
    await t.service.aendern(anna, eingabe(), 'ip');
    expect(t.auth.bestaetigePasswort).not.toHaveBeenCalled();

    const neu = eingabe({ 'contact.email': 'neu@example.de' });
    await expect(t.service.aendern(anna, neu, 'ip')).rejects.toBeInstanceOf(UnauthorizedException);
    t.auth.bestaetigePasswort.mockRejectedValueOnce(new UnauthorizedException('Das Passwort stimmt nicht.'));
    await expect(t.service.aendern(anna, { ...neu, passwort: 'falsch' }, 'ip')).rejects.toThrow('Das Passwort stimmt nicht.');
    expect((await t.service.dokument()).contact).toMatchObject({ email: 'kontakt@example.de' });

    await t.service.aendern(anna, { ...neu, passwort: 'richtig' }, 'ip');
    expect(t.auth.bestaetigePasswort).toHaveBeenLastCalledWith('anna', 'richtig');
    expect((await t.service.dokument()).contact).toMatchObject({ email: 'neu@example.de' });
  });

  it('dieselbe Adresse in anderer Schreibweise und andere Felder brauchen kein Passwort', async () => {
    const t = baueOrganisation({});
    await t.service.aendern(anna, eingabe(), 'ip');
    await t.service.aendern(anna, eingabe({ 'contact.email': 'KONTAKT@example.de', 'contact.phone': '030 123' }), 'ip');
    expect(t.auth.bestaetigePasswort).not.toHaveBeenCalled();
  });
});

describe('Zahlungsbereich', () => {
  const lastschrift = (extra: Record<string, unknown> = {}) => ({
    ...eingabe({ 'payment.method': 'direct_debit', 'payment.accountHolder': 'Praxis Müller', 'payment.bic': 'COBADEFF' }),
    iban: 'DE89 3704 0044 0532 0130 00',
    einwilligung: true,
    passwort: 'richtig',
    ...extra,
  });

  it('ohne Betreiber: Ansicht ohne Zahlungsbereich, Zahlungsangaben und IBAN werden nicht gespeichert', async () => {
    const t = baueOrganisation({}, personen);
    const a = await t.service.aendern(anna, lastschrift(), 'ip');
    expect(a.betreiber).toBeNull();
    expect(a.lastschrift).toBe(false);
    expect(a.ibanMaske).toBeNull();
    expect(a.felder['payment.method']).toBeNull();
    expect(JSON.parse(t.konfig.speicher.get('organisation_daten')!).iban).toBeNull();
  });

  it('neue IBAN = neues Mandat: Referenz vom Server, Wortlaut ohne Platzhalter, Zeitpunkt, vollständige IP; Passwort nötig', async () => {
    const t = await mitStand();
    const ipv6 = '2001:0db8:85a3:0000:0000:8a2e:0370:7334';
    const a = await t.service.aendern(anna, lastschrift({ felder: { ...eingabe().felder, 'payment.method': 'direct_debit', 'payment.accountHolder': 'Praxis Müller', 'payment.mandate.reference': 'SELBST-GEWAEHLT' } }), ipv6).catch((e) => e);
    // Die Referenz ist nicht von außen setzbar
    expect(a).toBeInstanceOf(BadRequestException);

    const ok = await t.service.aendern(anna, lastschrift(), ipv6);
    expect(t.auth.bestaetigePasswort).toHaveBeenCalledWith('anna', 'richtig');
    expect(ok.ibanMaske).toBe('••••3000');
    const f = ok.felder;
    expect(f['payment.mandate.reference']).toMatch(/^SL-[0-9A-F]{10}$/);
    expect(f['payment.mandate.text']).toBe(`Ich ermächtige Verein Ostend e. V., per Lastschrift (Praxis Müller, Referenz ${f['payment.mandate.reference']}).`);
    expect(f['payment.mandate.text']).not.toMatch(/[{}]/);
    expect(f['payment.mandate.grantedAt']).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    expect(f['payment.mandate.signedOn']).toBe(String(f['payment.mandate.grantedAt']).slice(0, 10));
    // IP nicht in der Ansicht, aber vollständig im Dokument für die Verwaltung
    expect(f).not.toHaveProperty('payment.mandate.ip');
    expect((await t.service.dokument()).payment).toMatchObject({ iban: 'DE89370400440532013000', mandate: { ip: ipv6 } });
    // Die Ansicht trägt die IBAN nirgends
    expect(JSON.stringify(ok)).not.toContain('DE89');
    expect(JSON.stringify(ok)).not.toContain('370400440532');
  });

  it('IBAN-Fehler: ohne Lastschrift, ungültige Prüfsumme, ohne Zustimmung, ohne Passwort (nichts wird gespeichert)', async () => {
    const t = await mitStand();
    await expect(t.service.aendern(anna, lastschrift({ felder: { ...eingabe().felder, 'payment.method': 'bank_transfer' } }), 'ip')).rejects.toThrow('gehört zur Lastschrift');
    await expect(t.service.aendern(anna, lastschrift({ iban: 'DE89370400440532013001' }), 'ip')).rejects.toThrow('nicht gültig');
    await expect(t.service.aendern(anna, lastschrift({ einwilligung: false }), 'ip')).rejects.toThrow('Wortlaut');
    await expect(t.service.aendern(anna, lastschrift({ passwort: undefined }), 'ip')).rejects.toBeInstanceOf(UnauthorizedException);
    expect((await t.service.ansicht(anna)).ibanMaske).toBeNull();
  });

  it('Lastschrift nur, wenn der Betreiber Gläubiger-ID und Wortlaut hat', async () => {
    const t = baueOrganisation({}, personen);
    await t.service.ersetzen(dokument({ creditor: { name: 'Grüne Horizonte' } }));
    const a = await t.service.ansicht(anna);
    expect(a.betreiber?.name).toBe('Grüne Horizonte');
    expect(a.lastschrift).toBe(false);
    await expect(t.service.aendern(anna, lastschrift(), 'ip')).rejects.toThrow('nicht möglich');
    // Überweisung bleibt möglich
    const ok = await t.service.aendern(anna, { ...eingabe({ 'payment.method': 'bank_transfer' }) }, 'ip');
    expect(ok.felder['payment.method']).toBe('bank_transfer');
  });

  it('Konto, BIC und Nachweis ändern sich nur mit einer neuen IBAN', async () => {
    const t = await mitStand();
    await t.service.aendern(anna, lastschrift(), 'ip');
    const vorher = (await t.service.ansicht(anna)).felder;
    const nachher = (await t.service.aendern(anna, eingabe({ 'organisation.name': 'Anders', 'payment.method': 'direct_debit', 'payment.accountHolder': vorher['payment.accountHolder'], 'payment.bic': 'COBADEFF' }), 'ip')).felder;
    expect(nachher['payment.accountHolder']).toBe(vorher['payment.accountHolder']);
    expect(nachher['payment.bic']).toBe('COBADEFF');
    expect(nachher['payment.mandate.reference']).toBe(vorher['payment.mandate.reference']);
  });

  it('Lastschrift ohne vorhandene und ohne neue IBAN wird abgelehnt', async () => {
    const t = await mitStand();
    await expect(t.service.aendern(anna, eingabe({ 'payment.method': 'direct_debit' }), 'ip')).rejects.toThrow('brauchen wir die IBAN');
  });
});

describe('Mandatswortlaut', () => {
  const mit = (holder: string, extra: Record<string, unknown> = {}) => ({
    ...eingabe({ 'payment.method': 'direct_debit', 'payment.accountHolder': holder }),
    iban: IBAN,
    einwilligung: true,
    passwort: 'x',
    ...extra,
  });

  it('ein Kontoinhaber mit $& oder {organisation} bleibt Text: Platzhalter werden in einem Durchlauf ersetzt', async () => {
    const t = await mitStand();
    const a = await t.service.aendern(anna, mit('Meier $& {organisation}'), 'ip');
    expect(a.felder['payment.mandate.text']).toBe(
      `Ich ermächtige Verein Ostend e. V., per Lastschrift (Meier $& {organisation}, Referenz ${a.felder['payment.mandate.reference']}).`,
    );
  });

  it('fehlt {mandateReference} im Wortlaut, wird die Referenz angehängt', async () => {
    const t = baueOrganisation(VERBUNDEN, personen);
    await t.service.ersetzen(dokument({ creditor: { ...BETREIBER, mandateText: 'Ich ermächtige {organisation}.' } }));
    const a = await t.service.aendern(anna, mit('Praxis'), 'ip');
    expect(a.felder['payment.mandate.text']).toBe(`Ich ermächtige Verein Ostend e. V.. (Mandatsreferenz: ${a.felder['payment.mandate.reference']})`);
    expect(a.felder['payment.mandate.text']).toContain(String(a.felder['payment.mandate.reference']));
  });

  it('zu langer Wortlaut wird abgelehnt, nie abgeschnitten', async () => {
    const t = baueOrganisation(VERBUNDEN, personen);
    await t.service.ersetzen(dokument({ creditor: { ...BETREIBER, mandateText: `{mandateReference}${'{organisation}'.repeat(250)}` } }));
    await expect(t.service.aendern(anna, mit('Praxis'), 'ip')).rejects.toThrow('zu lang');
    expect((await t.service.ansicht(anna)).ibanMaske).toBeNull();
  });
});

describe('Kontoinhaber und BIC', () => {
  it('eine Änderung ohne neue IBAN wird mit 400 abgelehnt, nicht still verworfen; unverändert ist in Ordnung', async () => {
    const t = await mitStand();
    await t.service.aendern(anna, { ...eingabe({ 'payment.method': 'direct_debit', 'payment.accountHolder': 'Praxis', 'payment.bic': 'COBADEFF' }), iban: IBAN, einwilligung: true, passwort: 'x' }, 'ip');
    const basis = { 'payment.method': 'direct_debit', 'payment.accountHolder': 'Praxis', 'payment.bic': 'COBADEFF' };
    await expect(t.service.aendern(anna, eingabe({ ...basis, 'payment.bic': 'XXXXXXXX' }), 'ip')).rejects.toThrow('nur zusammen mit einer neuen IBAN');
    await expect(t.service.aendern(anna, eingabe({ ...basis, 'payment.accountHolder': 'Fremd' }), 'ip')).rejects.toBeInstanceOf(BadRequestException);
    await expect(t.service.aendern(anna, eingabe({ ...basis, 'organisation.name': 'Neu' }), 'ip')).resolves.toBeDefined();
    // normalisiert verglichen: Leerraum und Schreibweise der BIC zählen nicht als Änderung
    await expect(t.service.aendern(anna, eingabe({ ...basis, 'payment.accountHolder': '  Praxis ', 'payment.bic': ' cobadeff ' }), 'ip')).resolves.toBeDefined();
    expect((await t.service.ansicht(anna)).felder['payment.bic']).toBe('COBADEFF');
  });
});

describe('Revision und gleichzeitige Änderung', () => {
  it('die Revision steigt bei jedem Schreiben, auch beim PUT der Verwaltung', async () => {
    const t = await mitStand();
    const r1 = (await t.service.ansicht(anna)).revision;
    await t.service.ersetzen(dokument({ organisation: { name: 'Zwei' } }));
    const r2 = (await t.service.ansicht(anna)).revision;
    await t.service.aendern(anna, eingabe({ 'organisation.name': 'Drei' }), 'ip');
    expect([r2 > r1, (await t.service.ansicht(anna)).revision > r2]).toEqual([true, true]);
  });

  it('veralteter Formularstand: 409, nichts wird geschrieben', async () => {
    const t = await mitStand();
    const alt = (await t.service.ansicht(anna)).revision;
    await t.service.ersetzen(dokument({ organisation: { name: 'Von der Verwaltung' } }));
    await expect(t.service.aendern(anna, { ...eingabe(), revision: alt }, 'ip')).rejects.toBeInstanceOf(ConflictException);
    expect((await t.service.dokument()).organisation).toMatchObject({ name: 'Von der Verwaltung' });
    const neu = (await t.service.ansicht(anna)).revision;
    await expect(t.service.aendern(anna, { ...eingabe(), revision: neu }, 'ip')).resolves.toBeDefined();
  });

  it('ein PUT der Verwaltung während der Passwortprüfung ergibt 409 und geht nicht verloren', async () => {
    const t = await mitStand();
    t.auth.bestaetigePasswort.mockImplementationOnce(async () => {
      await t.service.ersetzen(dokument({ organisation: { name: 'Zwischendurch' } }));
    });
    await expect(t.service.aendern(anna, { ...eingabe({ 'contact.email': 'neu@example.de' }), passwort: 'x' }, 'ip')).rejects.toBeInstanceOf(ConflictException);
    expect((await t.service.dokument()).organisation).toMatchObject({ name: 'Zwischendurch' });
    expect((await t.service.dokument()).contact).toMatchObject({ email: 'kontakt@example.de' });
  });

  it('gleichzeitige PUTs gehen nacheinander durch (keiner überschreibt den Stand eines halben Schreibens)', async () => {
    const t = await mitStand();
    const vorher = (await t.service.ansicht(anna)).revision;
    await Promise.all([1, 2, 3].map((i) => t.service.ersetzen(dokument({ organisation: { name: `N${i}` } }))));
    expect((await t.service.ansicht(anna)).revision).toBe(vorher + 3);
  });
});

describe('Verknüpfung', () => {
  it('verknuepfe erhöht die Revision nur, wenn sich die Verknüpfung ändert', async () => {
    const t = await mitStand();
    const r0 = (await t.service.lesen()).revision;
    await t.service.verknuepfe('anna');
    const r1 = (await t.service.lesen()).revision;
    await t.service.verknuepfe('anna');
    await t.service.verknuepfe('ben'); // schon verknüpft: keine Änderung
    expect([r1, (await t.service.lesen()).revision]).toEqual([r0 + 1, r0 + 1]);
  });

  it('wer nur über die Kontaktadresse galt, wird beim ersten Speichern fest eingetragen: das Recht überlebt eine neue Kontaktadresse', async () => {
    const t = await mitStand();
    expect(JSON.parse(t.konfig.speicher.get('organisation_daten')!).personId).toBeNull();
    await t.service.aendern(anna, eingabe({ 'organisation.name': 'Erstes Speichern' }), 'ip');
    expect(JSON.parse(t.konfig.speicher.get('organisation_daten')!).personId).toBe('anna');
    // die Verwaltung setzt eine ganz andere Kontaktadresse: Anna darf weiter, Ben nicht
    await t.service.ersetzen(dokument({ contact: { email: 'ganz-neu@example.de' } }));
    expect((await t.service.ansicht(anna)).darfAendern).toBe(true);
    expect((await t.service.ansicht(ben)).darfAendern).toBe(false);
  });
});

describe('PUT ohne einzelne Schlüssel (S5, S11)', () => {
  it('ein PUT ohne Kontoinhaber:in und BIC löscht sie nicht (ein ausdrückliches null auch nicht)', async () => {
    const t = await mitStand();
    await t.service.ersetzen(dokument({ creditor: BETREIBER, payment: { method: 'direct_debit', accountHolder: 'Praxis', bic: 'COBADEFF', ibanMasked: '••••3000', mandate: { reference: 'SL-AAAAAAAAAA', text: 'W' } } }));
    await t.service.ersetzen(dokument({ payment: { method: 'direct_debit', ibanMasked: '••••3000' } }));
    await t.service.ersetzen(dokument({ payment: { method: 'direct_debit', ibanMasked: '••••3000', accountHolder: null, bic: null } }));
    expect((await t.service.dokument()).payment).toMatchObject({ accountHolder: 'Praxis', bic: 'COBADEFF', mandate: { reference: 'SL-AAAAAAAAAA' } });
  });

  it('fehlen creditor oder meta.otherApps als Schlüssel, bleibt der gespeicherte Wert; nur ein ausdrückliches null löscht den Betreiber', async () => {
    const t = await mitStand(VERBUNDEN, { meta: { otherApps: ['termind'] } });
    await t.service.ersetzen(dokument({ organisation: { name: 'Ohne Schlüssel' } }));
    let a = await t.service.ansicht(anna);
    expect([a.betreiber?.name, a.weitereApps]).toEqual(['Grüne Horizonte', ['termind']]);
    await t.service.ersetzen(dokument({ organisation: { name: 'Mit null' }, creditor: null, meta: { otherApps: [] } }));
    a = await t.service.ansicht(anna);
    expect([a.betreiber, a.weitereApps]).toEqual([null, []]);
  });
});

describe('Revision ist Pflicht (S6)', () => {
  it('ohne revision lehnt die Eingabeprüfung ab (400), mit ganzer Zahl nicht', async () => {
    const { validate } = await import('class-validator');
    const { plainToInstance } = await import('class-transformer');
    const { OrganisationSpeichernDto } = await import('./dto/organisation-speichern.dto');
    const fehler = await validate(plainToInstance(OrganisationSpeichernDto, { felder: {} }));
    expect(fehler.map((f) => f.property)).toEqual(['revision']);
    expect(await validate(plainToInstance(OrganisationSpeichernDto, { felder: {}, revision: 3 }))).toEqual([]);
    expect((await validate(plainToInstance(OrganisationSpeichernDto, { felder: {}, revision: '3' }))).length).toBe(1);
  });
});

describe('If-Match im Service', () => {
  it('"*" nur ohne Datensatz, "r<Revision>" nur beim aktuellen Stand (412, nichts geschrieben)', async () => {
    const t = baueOrganisation(VERBUNDEN, personen);
    await t.service.ersetzen(dokument(), '*');
    await expect(t.service.ersetzen(dokument({ organisation: { name: 'B' } }), '*')).rejects.toBeInstanceOf(PreconditionFailedException);
    const { revision } = await t.service.lesen();
    await expect(t.service.ersetzen(dokument({ organisation: { name: 'B' } }), `"r${revision + 1}"`)).rejects.toBeInstanceOf(PreconditionFailedException);
    expect((await t.service.dokument()).organisation).toMatchObject({ name: 'Praxis Müller' });
    await t.service.ersetzen(dokument({ organisation: { name: 'B' } }), `"r${revision}"`);
    expect((await t.service.dokument()).organisation).toMatchObject({ name: 'B' });
  });

  it('ein PUT ohne tatsächliche Änderung schreibt nicht und erhöht die Revision nicht', async () => {
    const t = await mitStand();
    const vorher = (await t.service.lesen()).revision;
    const schreibt = t.konfig.setze.mock.calls.length;
    const doc = await t.service.dokument();
    await t.service.ersetzen({ ...doc, payment: { ...(doc.payment as object), iban: undefined }, creditor: BETREIBER, meta: { ...(doc.meta as object), otherApps: [] } });
    expect([(await t.service.lesen()).revision, t.konfig.setze.mock.calls.length]).toEqual([vorher, schreibt]);
  });
});

describe('Folgefehler nach dem Speichern', () => {
  it('scheitert das Nachziehen des Namens, bleiben Änderung und Meldung erhalten', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const t = await mitStand();
    t.prisma.organisation.updateMany.mockRejectedValue(new Error('db weg'));
    await expect(t.service.aendern(anna, eingabe({ 'organisation.name': 'Trotzdem' }), 'ip')).resolves.toBeDefined();
    expect((await t.service.dokument()).organisation).toMatchObject({ name: 'Trotzdem' });
    expect(t.meldung.melden).toHaveBeenCalled();
    await expect(t.service.ersetzen(dokument({ organisation: { name: 'Auch so' } }))).resolves.toBeUndefined();
  });

  it('scheitert das Protokoll, bleibt die Änderung samt Meldung bestehen', async () => {
    const t = await mitStand();
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {
      throw new Error('Protokoll weg');
    });
    await expect(t.service.aendern(anna, eingabe({ 'organisation.name': 'Trotzdem' }), 'ip')).resolves.toBeDefined();
    expect(t.meldung.melden).toHaveBeenCalled();
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
});

describe('Nicht lesbarer Datensatz', () => {
  it('Parse- und Entschlüsselungsfehler: 503 auf allen Pfaden, nichts wird überschrieben, keine Inhalte in der Meldung', async () => {
    const t = await mitStand();
    const echt = t.konfig.speicher.get('organisation_daten')!;
    const alle = async () => {
      const r = [
        t.service.dokument(),
        t.service.ersetzen(dokument()),
        t.service.aendern(anna, eingabe(), 'ip'),
        t.service.ansicht(anna),
      ];
      for (const p of r) await expect(p).rejects.toBeInstanceOf(ServiceUnavailableException);
      for (const p of r) await p.catch((e) => expect(String(e.message)).not.toMatch(/Praxis|kontakt@|\{/));
    };
    // kaputtes JSON
    t.konfig.speicher.set('organisation_daten', '{kaputt');
    await alle();
    expect(t.konfig.speicher.get('organisation_daten')).toBe('{kaputt');
    // nicht entschlüsselbar: hole() liefert null, der Eintrag ist aber da
    t.konfig.speicher.set('organisation_daten', echt);
    t.konfig.hole.mockResolvedValue(null);
    await alle();
    expect(t.konfig.speicher.get('organisation_daten')).toBe(echt);
  });
});

describe('Einrichtung', () => {
  it('vorabName liefert den Namen des Datensatzes, ohne Datensatz oder ohne Namen null', async () => {
    const t = baueOrganisation(VERBUNDEN, personen);
    expect(await t.service.vorabName()).toBeNull();
    await t.service.ersetzen({ schemaVersion: 1, contact: { email: 'k@example.de' } });
    expect(await t.service.vorabName()).toBeNull();
    await t.service.ersetzen(dokument());
    expect(await t.service.vorabName()).toBe('Praxis Müller');
  });
});
