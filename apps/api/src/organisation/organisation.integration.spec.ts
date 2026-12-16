import { Logger, PreconditionFailedException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { KonfigService } from '../konfig/konfig.service';
import type { PrismaService } from '../prisma/prisma.service';
import { OrganisationService, DATEN_SCHLUESSEL } from './organisation.service';
import { VERBUNDEN, dokument } from '../test-support/organisation-doppel';

/**
 * Gegen eine echte Datenbank: Die Advisory-Sperre wirkt über Dienste hinweg, die nichts voneinander wissen (zwei Instanzen mit
 * je eigenem Prozess-Mutex, wie zwei Prozesse). Die Attrappen-Tests können das nicht zeigen.
 */
describe('OrganisationService (echte Datenbank, Advisory-Sperre)', () => {
  const prisma = new PrismaClient();
  const bau = (key = 'integrationstest-schluessel-mindestens-32-zeichen') => {
    const konfig = new KonfigService(prisma as unknown as PrismaService, new ConfigService({ CONFIG_KEY: key }));
    const meldung = { melden: async () => undefined };
    const auth = { bestaetigePasswort: async () => undefined };
    return new OrganisationService(konfig, prisma as unknown as PrismaService, new ConfigService(VERBUNDEN), auth as never, meldung as never);
  };

  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  beforeEach(async () => {
    await prisma.systemkonfiguration.deleteMany({ where: { schluessel: DATEN_SCHLUESSEL } });
  });
  afterAll(async () => {
    await prisma.systemkonfiguration.deleteMany({ where: { schluessel: DATEN_SCHLUESSEL } });
    await prisma.$disconnect();
  });

  it('zwei gleichzeitige PUTs mit demselben If-Match: genau einer gelingt, der andere bekommt 412', async () => {
    const a = bau();
    const b = bau();
    await a.ersetzen(dokument(), '*');
    const { revision } = await a.lesen();
    const ergebnisse = await Promise.allSettled(
      Array.from({ length: 6 }, (_, i) => (i % 2 ? a : b).ersetzen(dokument({ organisation: { name: `N${i}` } }), `"r${revision}"`)),
    );
    expect(ergebnisse.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of ergebnisse.filter((r) => r.status === 'rejected')) {
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(PreconditionFailedException);
    }
    expect((await a.lesen()).revision).toBe(revision + 1);
  });

  it('der Datensatz überlebt das Speichern verschlüsselt; mit anderem CONFIG_KEY gibt es 503 und nichts wird überschrieben', async () => {
    const a = bau();
    await a.ersetzen(dokument(), '*');
    const roh = (await prisma.systemkonfiguration.findUnique({ where: { schluessel: DATEN_SCHLUESSEL } }))!.wertVerschluesselt;
    expect(roh).not.toContain('kontakt@example.de');
    const falsch = bau('ein-ganz-anderer-schluessel-mit-32-zeichen');
    await expect(falsch.lesen()).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(falsch.ersetzen(dokument({ organisation: { name: 'Neu' } }))).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect((await prisma.systemkonfiguration.findUnique({ where: { schluessel: DATEN_SCHLUESSEL } }))!.wertVerschluesselt).toBe(roh);
    expect((await a.lesen()).dokument).toMatchObject({ organisation: { name: 'Praxis Müller' } });
  });
});
