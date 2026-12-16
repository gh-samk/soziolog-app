import {
  FELDER,
  ibanGueltig,
  maskiereIban,
  pruefeDokument,
  signaturKopf,
  VERTRAGSPRUEFUNG,
  wartezeitMs,
} from './organisation-vertrag';
import { IBAN, SCHLUESSEL, dokument } from '../test-support/organisation-doppel';

const JETZT = Date.UTC(2026, 11, 15, 10, 0, 0);

describe('Signatur (Testvektor von saas-instant)', () => {
  it('Format t=…,n=…,v1=… exakt wie die Verwaltung prüft', () => {
    expect(signaturKopf(SCHLUESSEL, 'instanz-1', 'nonce-12345678', JETZT)).toBe(
      't=1797328800,n=nonce-12345678,v1=67b5bb5c5a30a0b4a1d03f59583b0767b3ef7e92aa1f0bf1b37ed2bfd0c3435b',
    );
    expect(signaturKopf(SCHLUESSEL, VERTRAGSPRUEFUNG, 'nonce-12345678', JETZT)).toMatch(
      /v1=36949a33c5153172a8ff46698e2f2369029e18079c012509932aad0f30a9241c$/,
    );
  });

  it('ohne Nonce entsteht eine frische je Aufruf', () => {
    const nonce = (k: string) => /n=([A-Za-z0-9_-]{8,64}),/.exec(k)![1];
    expect(nonce(signaturKopf(SCHLUESSEL, 'a'))).not.toBe(nonce(signaturKopf(SCHLUESSEL, 'a')));
  });
});

describe('Wartezeiten', () => {
  it('1 Minute, 10 Minuten, 1 Stunde, danach stündlich', () => {
    expect([1, 2, 3, 4, 9].map(wartezeitMs)).toEqual([60_000, 600_000, 3_600_000, 3_600_000, 3_600_000]);
  });
});

describe('IBAN', () => {
  it('Maske zeigt nur die letzten vier Stellen; zu kurz = keine', () => {
    expect(maskiereIban(IBAN)).toBe('••••3000');
    expect(maskiereIban('de89 3704 0044 0532 0130 00')).toBe('••••3000');
    expect(maskiereIban('DE12')).toBeNull();
    expect(maskiereIban(null)).toBeNull();
  });

  it('Prüfsumme: gültige Nummer ja, vertippte nein', () => {
    expect(ibanGueltig(IBAN)).toBe(true);
    expect(ibanGueltig('DE89370400440532013001')).toBe(false);
    expect(ibanGueltig('keine iban')).toBe(false);
  });
});

describe('pruefeDokument (Schema v1)', () => {
  it('ein Mindestdokument ist in Ordnung, in beiden Richtungen', () => {
    expect(pruefeDokument(dokument(), 'anApp')).toEqual([]);
    expect(pruefeDokument(dokument(), 'vonApp')).toEqual([]);
  });

  it('die volle IBAN darf nur in der Antwort der App stehen, nie in einem PUT', () => {
    const mitIban = dokument({ payment: { iban: IBAN } });
    expect(pruefeDokument(mitIban, 'vonApp')).toEqual([]);
    expect(pruefeDokument(mitIban, 'anApp')).toEqual(['payment.iban: darf in einer Anfrage an eine Instanz nie stehen.']);
    expect(pruefeDokument(dokument({ payment: { iban: 'keine' } }), 'vonApp')).toEqual(['payment.iban: keine gültige IBAN.']);
  });

  it.each([
    ['unbekannte Eigenschaft oben', { ...dokument(), extra: 1 }],
    ['falsche Version', { ...dokument(), schemaVersion: 2 }],
    ['ohne Kontakt', { schemaVersion: 1 }],
    ['Kontakt ohne E-Mail', dokument({ contact: { name: 'Ohne Mail' } })],
    ['ungültige Kontakt-E-Mail', dokument({ contact: { email: 'keine-mail' } })],
    ['Zahl statt Text', dokument({ organisation: { name: 42 } })],
    ['unbekannte Eigenschaft in der Gruppe', dokument({ organisation: { unbekannt: 'x' } })],
    ['unbekannte Zahlungsart', dokument({ payment: { method: 'bitcoin' } })],
    ['Zeitpunkt kein ISO', dokument({ payment: { mandate: { grantedAt: 'gestern' } } })],
    ['Tag kein Datum', dokument({ payment: { mandate: { signedOn: '15.12.2026' } } })],
    ['otherApps ist Text', dokument({ meta: { otherApps: 'hysocial' } })],
    ['Wortlaut zu lang', dokument({ payment: { mandate: { text: 'x'.repeat(4001) } } })],
    ['kein Objekt', 'text'],
  ])('lehnt ab: %s', (_name, doc) => {
    expect(pruefeDokument(doc, 'anApp').length).toBeGreaterThan(0);
  });

  it('jedes Feld der Liste hat einen Pfad aus zwei oder drei Teilen', () => {
    for (const f of FELDER) expect(f.pfad.split('.').length).toBeGreaterThanOrEqual(2);
  });
});
