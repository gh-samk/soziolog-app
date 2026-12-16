import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { OrganisationAnsichtDTO } from '@soziolog/shared';
import { OrganisationBereich } from './OrganisationBereich';

const apiFetch = vi.fn();
vi.mock('../../lib/api-client', () => ({
  apiFetch: (...a: unknown[]) => apiFetch(...a),
  ApiError: class ApiError extends Error {
    constructor(public fehler: { nachricht: string }) {
      super(fehler.nachricht);
    }
  },
}));
const zeige = vi.fn();
vi.mock('@soziolog/ui', async (originalLaden) => ({
  ...(await originalLaden<typeof import('@soziolog/ui')>()),
  useToast: () => ({ zeige }),
}));

const ansicht = (ueber: Partial<OrganisationAnsichtDTO> = {}): OrganisationAnsichtDTO => ({
  felder: {
    'organisation.name': 'Verein Ostend e. V.',
    'contact.email': 'kontakt@example.de',
    'payment.method': null,
    'payment.mandate.reference': null,
    'payment.mandate.signedOn': null,
  },
  ibanMaske: null,
  verbunden: false,
  darfAendern: true,
  betreiber: null,
  lastschrift: false,
  weitereApps: [],
  revision: 3,
  verknuepfungFehlt: false,
  ...ueber,
});

const BETREIBER = { name: 'Grüne Horizonte', mandateText: 'Ich ermächtige {organisation} (Referenz {mandateReference}).' };

function lade(a: OrganisationAnsichtDTO) {
  apiFetch.mockImplementation(async (_pfad: string, opts?: { method?: string }) => (opts?.method === 'PUT' ? a : a));
}

beforeEach(() => {
  apiFetch.mockReset();
  zeige.mockReset();
});

describe('OrganisationBereich', () => {
  it('ohne SaaS-Instant: Felder bearbeitbar, kein Zahlungsbereich, keine Hinweise', async () => {
    lade(ansicht());
    render(<OrganisationBereich />);
    expect(await screen.findByLabelText('Name der Organisation')).toHaveValue('Verein Ostend e. V.');
    expect(screen.queryByText(/Zahlung an/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Die neue Adresse ist hier sofort gespeichert/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Speichern' })).toBeInTheDocument();
  });

  it('andere Admin-Person bei SaaS-Instant: nur lesend, kein Speichern-Knopf', async () => {
    lade(ansicht({ verbunden: true, darfAendern: false }));
    render(<OrganisationBereich />);
    expect(await screen.findByLabelText('Name der Organisation')).toBeDisabled();
    expect(screen.getByLabelText('Name der Organisation').className).toContain('disabled:bg-flaeche-2');
    expect(screen.getByText(/nur die mit SaaS-Instant verknüpfte Person/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Speichern' })).not.toBeInTheDocument();
  });

  it('Hinweis „gilt für alle Apps" nur bei weiteren Apps; Hinweis zur Bestätigung der Adresse nur bei SaaS-Instant und geänderter Adresse', async () => {
    lade(ansicht({ verbunden: true }));
    const { unmount } = render(<OrganisationBereich />);
    await screen.findByLabelText('Name der Organisation');
    expect(screen.queryByText(/für alle deine Apps/)).not.toBeInTheDocument();
    // erst nach Änderung der Kontaktadresse
    expect(screen.queryByText(/Die neue Adresse ist hier sofort gespeichert/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Kontakt-E-Mail-Adresse'), { target: { value: 'neu@example.de' } });
    expect(screen.getByText(/Die neue Adresse ist hier sofort gespeichert\. Für Mails und Rechnungen der Verwaltung gilt sie erst, wenn sie über den Link bestätigt ist, den die Verwaltung an die neue Adresse schickt\./)).toBeInTheDocument();
    unmount();

    lade(ansicht({ verbunden: true, weitereApps: ['termind'] }));
    render(<OrganisationBereich />);
    expect(await screen.findByText(/für alle deine Apps bei SaaS-Instant \(termind\)/)).toBeInTheDocument();
  });

  it('speichert die Felder ohne Mandatsnachweis und ohne Passwort, wenn die Adresse bleibt', async () => {
    lade(ansicht());
    render(<OrganisationBereich />);
    fireEvent.change(await screen.findByLabelText('Name der Organisation'), { target: { value: 'Neuer Name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(zeige).toHaveBeenCalledWith('Organisationsdaten gespeichert.'));
    const [pfad, opts] = apiFetch.mock.calls.find((c) => c[1]?.method === 'PUT')!;
    expect(pfad).toBe('/api/organisation/verwaltung');
    const body = JSON.parse(opts.body);
    expect(body.felder['organisation.name']).toBe('Neuer Name');
    expect(Object.keys(body.felder).some((k) => k.startsWith('payment.mandate.'))).toBe(false);
    expect(body).not.toHaveProperty('passwort');
    expect(body).not.toHaveProperty('iban');
  });

  it('neue Kontakt-E-Mail-Adresse verlangt das Passwort und schickt es mit', async () => {
    lade(ansicht());
    render(<OrganisationBereich />);
    expect(await screen.findByLabelText('Name der Organisation')).toBeInTheDocument();
    expect(screen.queryByLabelText('Dein Passwort zur Bestätigung')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Kontakt-E-Mail-Adresse'), { target: { value: 'neu@example.de' } });
    fireEvent.change(screen.getByLabelText('Dein Passwort zur Bestätigung'), { target: { value: 'geheim' } });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(zeige).toHaveBeenCalled());
    const body = JSON.parse(apiFetch.mock.calls.find((c) => c[1]?.method === 'PUT')![1].body);
    expect(body.passwort).toBe('geheim');
  });

  it('Zahlungsbereich mit Betreiber: Lastschrift zeigt den Wortlaut, die IBAN nie ganz; Mandat verlangt Zustimmung und Passwort', async () => {
    lade(ansicht({ betreiber: BETREIBER, lastschrift: true, ibanMaske: '••••3000', felder: { ...ansicht().felder, 'payment.method': 'direct_debit', 'payment.mandate.reference': 'SL-AAAAAAAAAA', 'payment.mandate.signedOn': '2026-12-01' } }));
    render(<OrganisationBereich />);
    expect(await screen.findByText('Zahlung an Grüne Horizonte')).toBeInTheDocument();
    expect(screen.getByText(/IBAN endet auf 3000, Mandat SL-AAAAAAAAAA vom 2026-12-01/)).toBeInTheDocument();
    expect(screen.queryByText(/DE89/)).not.toBeInTheDocument();

    expect(screen.queryByLabelText('Dein Passwort zur Bestätigung')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Neue IBAN (leer lassen, wenn das Konto bleibt)'), { target: { value: 'DE89 3704 0044 0532 0130 00' } });
    expect(screen.getByText('Ich ermächtige Verein Ostend e. V. (Referenz (wird beim Speichern vergeben)).')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Dein Passwort zur Bestätigung'), { target: { value: 'geheim' } });
    fireEvent.click(screen.getByLabelText('Ich habe den Wortlaut gelesen und erteile das Mandat.'));
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(zeige).toHaveBeenCalled());
    expect(JSON.parse(apiFetch.mock.calls.find((c) => c[1]?.method === 'PUT')![1].body)).toMatchObject({
      iban: 'DE89 3704 0044 0532 0130 00',
      einwilligung: true,
      passwort: 'geheim',
    });
  });

  it('Fehler des Servers erscheinen am Formular', async () => {
    const { ApiError } = await import('../../lib/api-client');
    lade(ansicht());
    render(<OrganisationBereich />);
    fireEvent.change(await screen.findByLabelText('Kontakt-E-Mail-Adresse'), { target: { value: 'neu@example.de' } });
    apiFetch.mockRejectedValueOnce(new (ApiError as never as new (f: { nachricht: string }) => Error)({ nachricht: 'Das Passwort stimmt nicht.' }));
    fireEvent.change(screen.getByLabelText('Dein Passwort zur Bestätigung'), { target: { value: 'falsch' } });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Das Passwort stimmt nicht.');
  });

  it('schickt die Revision als Basis mit; bei 409 lädt die Oberfläche neu und zeigt die Meldung', async () => {
    const { ApiError } = await import('../../lib/api-client');
    lade(ansicht());
    render(<OrganisationBereich />);
    fireEvent.change(await screen.findByLabelText('Name der Organisation'), { target: { value: 'Meiner' } });
    const E = ApiError as never as new (f: { nachricht: string }) => Error & { status?: number };
    const konflikt = new E({ nachricht: 'Die Angaben wurden inzwischen geändert, bitte prüfen und erneut speichern.' });
    konflikt.status = 409;
    apiFetch.mockImplementation(async (_p: string, opts?: { method?: string }) => {
      if (opts?.method === 'PUT') throw konflikt;
      return ansicht({ revision: 4, felder: { ...ansicht().felder, 'organisation.name': 'Von der Verwaltung' } });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('inzwischen geändert');
    expect(JSON.parse(apiFetch.mock.calls.find((c) => c[1]?.method === 'PUT')![1].body).revision).toBe(3);
    await waitFor(() => expect(screen.getByLabelText('Name der Organisation')).toHaveValue('Von der Verwaltung'));
  });

  it('keine verknüpfte Person: der Hinweis nennt den Anbieter, es gibt kein Speichern', async () => {
    lade(ansicht({ verbunden: true, darfAendern: false, verknuepfungFehlt: true }));
    render(<OrganisationBereich />);
    expect(await screen.findByText('Ändern kann nur die mit der Verwaltung verknüpfte Person. Wende dich an deinen Anbieter.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Speichern' })).not.toBeInTheDocument();
  });

  it('Kontoinhaber:in und BIC sind gesperrt, bis eine neue IBAN eingegeben wird; der Wortlaut setzt in einem Durchlauf ein', async () => {
    lade(ansicht({ betreiber: BETREIBER, lastschrift: true, felder: { ...ansicht().felder, 'payment.method': 'direct_debit' } }));
    render(<OrganisationBereich />);
    const halter = await screen.findByLabelText('Kontoinhaber:in (falls nicht die Organisation)');
    expect(halter).toBeDisabled();
    expect(screen.getByLabelText('BIC (optional)')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('IBAN'), { target: { value: 'DE89370400440532013000' } });
    expect(halter).toBeEnabled();
    fireEvent.change(halter, { target: { value: 'Meier $& {organisation}' } });
    expect(screen.getByText(/Ich ermächtige Verein Ostend e\. V\. \(Referenz/)).toBeInTheDocument();
  });
});
