import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { CSRF_AUSNAHME } from '../common/guards/csrf-ausnahme';
import { CsrfGuard } from '../common/guards/csrf.guard';
import { SitzungGuard } from '../common/guards/sitzung.guard';
import { AlleExceptionsFilter } from '../common/filters/alle-exceptions.filter';
import { OrganisationHubController } from './organisation-hub.controller';
import { OrganisationTokenGuard } from './organisation-token.guard';
import { OrganisationVerwaltungController } from './organisation-verwaltung.controller';
import { OrganisationService } from './organisation.service';
import { IBAN, SCHLUESSEL, TOKEN, VERBUNDEN, baueOrganisation, dokument, eingabe, sitzung } from '../test-support/organisation-doppel';
import { AdminGuard } from '../common/guards/admin.guard';

/**
 * Der echte HTTP-Weg: globale Wächter (Rate-Limit, CSRF), Token-Wächter, Eingabeprüfung und Fehlerformat wie in
 * `main.ts`, mit dem echten `OrganisationService` auf Attrappen für Speicher und Datenbank.
 */
async function starte(env: Record<string, string>) {
  const t = baueOrganisation(env, [{ id: 'anna', loginEmail: 'kontakt@example.de', istAdmin: true, aktiv: true, name: 'Anna' }]);
  const modul = await Test.createTestingModule({
    imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => env] }), ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }])],
    controllers: [OrganisationHubController, OrganisationVerwaltungController],
    providers: [
      OrganisationTokenGuard,
      { provide: OrganisationService, useValue: t.service },
      { provide: APP_GUARD, useClass: ThrottlerGuard },
      { provide: APP_GUARD, useClass: CsrfGuard },
    ],
  })
    // Die Sitzung gibt es hier nicht: der Test zeigt, dass sie das Token nie ersetzt.
    .overrideGuard(SitzungGuard).useValue({ canActivate: () => false })
    .overrideGuard(AdminGuard).useValue({ canActivate: () => true })
    .compile();
  const app: INestApplication = modul.createNestApplication();
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new AlleExceptionsFilter());
  await app.listen(0);
  const basis = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}/api/organisation`;
  const aufruf = (pfad: string, methode: string, kopf: Record<string, string> = {}, body?: unknown) =>
    fetch(`${basis}${pfad}`, { method: methode, headers: { 'content-type': 'application/json', ...kopf }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { app, t, aufruf };
}

const bearer = { authorization: `Bearer ${TOKEN}` };
const etagVon = async (aufruf: Awaited<ReturnType<typeof starte>>['aufruf']) => (await aufruf('', 'GET', bearer)).headers.get('etag')!;

describe('GET/PUT /api/organisation über HTTP', () => {
  let app: INestApplication;
  let t: ReturnType<typeof baueOrganisation>;
  let aufruf: Awaited<ReturnType<typeof starte>>['aufruf'];

  beforeAll(async () => {
    ({ app, t, aufruf } = await starte(VERBUNDEN));
  });
  afterAll(() => app.close());

  it('ohne oder mit falschem Token 401 bei GET und PUT, nichts wird geschrieben', async () => {
    await t.service.ersetzen(dokument({ organisation: { name: 'Alt' } }));
    for (const kopf of [{} as Record<string, string>, { authorization: `Bearer ${'x'.repeat(32)}` }, { authorization: TOKEN }, { authorization: `Bearer ${TOKEN}x` }]) {
      expect((await aufruf('', 'GET', kopf)).status).toBe(401);
      expect((await aufruf('', 'PUT', kopf, dokument())).status).toBe(401);
    }
    expect((await t.service.dokument()).organisation).toMatchObject({ name: 'Alt' });
  });

  it('richtiges Token: GET 200 ohne Zwischenspeicher, PUT 204 ohne CSRF-Token und ohne Sitzung', async () => {
    const get = await aufruf('', 'GET', bearer);
    expect(get.status).toBe(200);
    expect(get.headers.get('cache-control')).toBe('no-store');
    const put = await aufruf('', 'PUT', { ...bearer, 'if-match': await etagVon(aufruf) }, dokument({ organisation: { name: 'Neu' } }));
    expect(put.status).toBe(204);
    expect((await t.service.dokument()).organisation).toMatchObject({ name: 'Neu' });
  });

  it('PUT mit voller IBAN oder unbekannter Eigenschaft: 400 im Fehlerformat', async () => {
    const r = await aufruf('', 'PUT', { ...bearer, 'if-match': await etagVon(aufruf) }, dokument({ payment: { iban: IBAN } }));
    expect(r.status).toBe(400);
    expect(((await r.json()) as { fehler: { nachricht: string } }).fehler.nachricht).toContain('payment.iban');
    expect((await aufruf('', 'PUT', { ...bearer, 'if-match': await etagVon(aufruf) }, { ...dokument(), extra: 1 })).status).toBe(400);
  });

  it('Vertragsprüfung: die Antwort trägt die Signatur über die Nonce aus X-Contract-Check', async () => {
    const mit = async (extra: Record<string, string> = {}) => ({ ...bearer, 'if-match': await etagVon(aufruf), ...extra });
    const r = await aufruf('', 'PUT', await mit({ 'x-contract-check': 'nonce-12345678' }), dokument({ organisation: { name: 'Pruefung' } }));
    expect(r.status).toBe(204);
    expect(r.headers.get('x-organisation-signature')).toMatch(/^t=\d+,n=nonce-12345678,v1=[0-9a-f]{64}$/);
    expect((await aufruf('', 'PUT', await mit(), dokument())).headers.get('x-organisation-signature')).toBeNull();
    expect((await aufruf('', 'PUT', await mit({ 'x-contract-check': 'zu kurz!' }), dokument())).status).toBe(400);
  });

  describe('ETag und If-Match', () => {
    it('GET liefert ETag "r<Revision>"; PUT ohne If-Match 428, mit veraltetem 412, mit aktuellem 204', async () => {
      const etag = await etagVon(aufruf);
      expect(etag).toMatch(/^"r\d+"$/);
      expect((await aufruf('', 'PUT', bearer, dokument())).status).toBe(428);
      expect((await aufruf('', 'PUT', { ...bearer, 'if-match': '"r999"' }, dokument({ organisation: { name: 'X' } }))).status).toBe(412);
      expect((await t.service.dokument()).organisation).not.toMatchObject({ name: 'X' });
      expect((await aufruf('', 'PUT', { ...bearer, 'if-match': etag }, dokument({ organisation: { name: 'ETag-Test' } }))).status).toBe(204);
      expect(await etagVon(aufruf)).not.toBe(etag);
    });

    it('If-Match: * gilt nur, solange es keinen Datensatz gibt (hier gibt es einen: 412)', async () => {
      expect((await aufruf('', 'PUT', { ...bearer, 'if-match': '*' }, dokument({ organisation: { name: 'Stern' } }))).status).toBe(412);
    });

    it('eine Änderung in der App zwischen GET und PUT geht nicht verloren (412)', async () => {
      const etag = await etagVon(aufruf);
      await t.service.aendern(sitzung({ id: 'anna' }), { ...eingabe({ 'organisation.name': 'In der App geändert' }) }, 'ip');
      expect((await aufruf('', 'PUT', { ...bearer, 'if-match': etag }, dokument({ organisation: { name: 'Veraltet' } }))).status).toBe(412);
      expect((await t.service.dokument()).organisation).toMatchObject({ name: 'In der App geändert' });
    });

    it('ein PUT ohne Änderung erhöht die Revision nicht', async () => {
      const doc = await (await aufruf('', 'GET', bearer)).json();
      const etag = await etagVon(aufruf);
      const put = { ...doc, payment: { ...doc.payment, iban: undefined }, creditor: null, meta: { ...doc.meta, otherApps: [] } };
      expect((await aufruf('', 'PUT', { ...bearer, 'if-match': etag }, put)).status).toBe(204);
      const nach = await etagVon(aufruf);
      expect((await aufruf('', 'PUT', { ...bearer, 'if-match': nach }, put)).status).toBe(204);
      expect(await etagVon(aufruf)).toBe(nach);
    });
  });

  it('die Ausnahme von der CSRF-Prüfung gilt nur für dieses PUT: die Einstellungen (Sitzung) verlangen das Token', async () => {
    expect((await aufruf('/verwaltung', 'PUT', {}, { felder: {} })).status).toBe(403);
    const hub = Reflect.getMetadata(CSRF_AUSNAHME, OrganisationHubController.prototype.ersetzen);
    const verwaltung = Reflect.getMetadata(CSRF_AUSNAHME, OrganisationVerwaltungController.prototype.aendern);
    expect([hub, verwaltung]).toEqual([true, undefined]);
  });

  it('die Einstellungen sind hinter Sitzung und Admin-Recht, nie hinter dem Token', async () => {
    expect((await aufruf('/verwaltung', 'GET', bearer)).status).toBe(403);
    const guards = (m: object) => Reflect.getMetadata('__guards__', m) ?? [];
    expect(guards(OrganisationVerwaltungController)).toEqual([SitzungGuard, AdminGuard]);
    expect(guards(OrganisationHubController)).toEqual([OrganisationTokenGuard]);
  });
});

describe('ohne ORGANISATION_TOKEN', () => {
  it('gibt es die Endpunkte nicht (404); das lesende METRICS_TOKEN öffnet sie nie', async () => {
    const METRICS = 'm'.repeat(32);
    const { app, aufruf } = await starte({ METRICS_TOKEN: METRICS });
    try {
      const kopf = { authorization: `Bearer ${METRICS}` };
      expect((await aufruf('', 'GET', kopf)).status).toBe(404);
      expect((await aufruf('', 'PUT', kopf, dokument())).status).toBe(404);
    } finally {
      await app.close();
    }
    const mitBeiden = await starte({ ...VERBUNDEN, METRICS_TOKEN: METRICS });
    try {
      expect((await mitBeiden.aufruf('', 'GET', { authorization: `Bearer ${METRICS}` })).status).toBe(401);
    } finally {
      await mitBeiden.app.close();
    }
  });

  it('ein zu kurzes Token zählt als nicht gesetzt', async () => {
    const { app, aufruf } = await starte({ ORGANISATION_TOKEN: 'kurz' });
    try {
      expect((await aufruf('', 'GET', { authorization: 'Bearer kurz' })).status).toBe(404);
    } finally {
      await app.close();
    }
  });
});

describe('unvollständige Variablen', () => {
  it('nur das Token (ohne Schlüssel und Adresse): der Abgleich ist aus, es gibt die Endpunkte nicht', async () => {
    const { app, aufruf } = await starte({ ORGANISATION_TOKEN: TOKEN });
    try {
      expect((await aufruf('', 'GET', bearer)).status).toBe(404);
      expect((await aufruf('', 'PUT', bearer, dokument())).status).toBe(404);
      expect(SCHLUESSEL.length).toBeGreaterThanOrEqual(32);
    } finally {
      await app.close();
    }
  });
});
