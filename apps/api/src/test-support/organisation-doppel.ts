import { ConfigService } from '@nestjs/config';
import { OrganisationService } from '../organisation/organisation.service';

/** Gemeinsame Attrappen der Organisation-Tests: Speicher im Arbeitsspeicher statt Datenbank. */

export const TOKEN = 'o'.repeat(32);
/** Dieselben Werte wie der Testvektor in saas-instant (organisation-signature.spec.ts). */
export const SCHLUESSEL = 'ein-geheimer-schluessel-mit-genug-laenge';
export const MELDE_URL = 'https://hub.example.com/api/organisation/notice/instanz-1';
export const IBAN = 'DE89370400440532013000';

export const VERBUNDEN = {
  ORGANISATION_TOKEN: TOKEN,
  ORGANISATION_SIGNING_KEY: SCHLUESSEL,
  ORGANISATION_NOTIFY_URL: MELDE_URL,
};

export interface TestPerson {
  id: string;
  loginEmail: string;
  istAdmin: boolean;
  aktiv: boolean;
  name: string;
}

export const sitzung = (p: Partial<TestPerson> & { id: string }) => ({
  organisationId: 'org1',
  name: 'Anna Admin',
  nutzername: p.id,
  loginEmail: `${p.id}@example.de`,
  istAdmin: true,
  benachrichtigungenAktiv: true,
  ...p,
});

/** Speicher mit der Schnittstelle von `KonfigService` (hole/setze). */
export function konfigDoppel() {
  const speicher = new Map<string, string>();
  return {
    speicher,
    hole: jest.fn(async (k: string) => speicher.get(k) ?? null),
    setze: jest.fn(async (k: string, v: string) => void speicher.set(k, v)),
    vorhanden: jest.fn(async (k: string) => speicher.has(k)),
  };
}

export function baueOrganisation(env: Record<string, string> = {}, personen: TestPerson[] = []) {
  const konfig = konfigDoppel();
  const organisationen = { name: 'Alt e. V.' };
  const basis = {
    organisation: {
      findFirst: jest.fn(async () => organisationen),
      updateMany: jest.fn(async ({ data }: { data: { name: string } }) => void (organisationen.name = data.name)),
    },
    person: {
      findFirst: jest.fn(async ({ where }: { where: { id?: string; loginEmail?: { equals: string }; aktiv?: boolean; istAdmin?: boolean } }) => {
        const treffer = personen.find(
          (p) =>
            (where.id === undefined || p.id === where.id) &&
            (where.loginEmail === undefined || p.loginEmail.toLowerCase() === where.loginEmail.equals.toLowerCase()) &&
            (where.aktiv === undefined || p.aktiv === where.aktiv) &&
            (where.istAdmin === undefined || p.istAdmin === where.istAdmin),
        );
        return treffer ? { id: treffer.id } : null;
      }),
    },
  };
  // Die Transaktion mit Advisory-Sperre: hier nur durchreichen (die echte Sperre prüft der Integrationstest)
  const prisma = Object.assign(basis, {
    $transaction: jest.fn(async (arbeit: (tx: unknown) => unknown) => arbeit(basis)),
    $executeRaw: jest.fn(async () => 0),
  });
  const auth = { bestaetigePasswort: jest.fn().mockResolvedValue(undefined) };
  const meldung = { melden: jest.fn().mockResolvedValue(undefined) };
  const config = new ConfigService(env);
  const service = new OrganisationService(konfig as never, prisma as never, config, auth as never, meldung as never);
  return { service, konfig, prisma, auth, meldung, organisationen };
}

/** Ein vollständiger, gültiger Stand für `OrganisationService.aendern`. */
export const eingabe = (felder: Record<string, unknown> = {}) => ({
  felder: {
    'organisation.name': 'Verein Ostend e. V.',
    'address.street': 'Hauptstr.',
    'address.postalCode': '10115',
    'address.city': 'Berlin',
    'address.country': 'Deutschland',
    'billing.email': 'Rechnung@Example.de',
    'contact.email': 'kontakt@example.de',
    ...felder,
  },
});

/** Ein Dokument, wie die Verwaltung es per `PUT` schickt. */
export const dokument = (ueber: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  organisation: { name: 'Praxis Müller' },
  contact: { email: 'kontakt@example.de' },
  ...ueber,
});

export const BETREIBER = {
  name: 'Grüne Horizonte',
  id: 'DE98ZZZ09999999999',
  mandateText: 'Ich ermächtige {organisation}, per Lastschrift ({accountHolder}, Referenz {mandateReference}).',
};
