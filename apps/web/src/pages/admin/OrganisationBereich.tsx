import { useEffect, useState } from 'react';
import { mandatWortlaut, type OrganisationAnsichtDTO } from '@soziolog/shared';
import { apiFetch, ApiError } from '../../lib/api-client';
import { Auswahl, Eingabefeld, Knopf, NoticeBar, Spinner, useToast } from '@soziolog/ui';

type Werte = Record<string, string>;

/** Pfad → Beschriftung, in der Reihenfolge der Anzeige, je Abschnitt. */
const ABSCHNITTE: { titel: string; felder: [string, string][] }[] = [
  {
    titel: 'Organisation',
    felder: [
      ['organisation.name', 'Name der Organisation'],
      ['organisation.legalForm', 'Rechtsform (z. B. e. V.)'],
      ['organisation.website', 'Webseite'],
      ['organisation.vatId', 'USt-IdNr. (optional)'],
    ],
  },
  {
    titel: 'Anschrift',
    felder: [
      ['address.street', 'Straße'],
      ['address.houseNumber', 'Hausnummer'],
      ['address.postalCode', 'Postleitzahl'],
      ['address.city', 'Ort'],
      ['address.country', 'Land'],
    ],
  },
  {
    titel: 'Rechnung',
    felder: [
      ['billing.email', 'Rechnungs-E-Mail-Adresse'],
      ['billing.name', 'Name auf der Rechnung (falls abweichend)'],
      ['billing.street', 'Straße (falls abweichend)'],
      ['billing.houseNumber', 'Hausnummer'],
      ['billing.postalCode', 'Postleitzahl'],
      ['billing.city', 'Ort'],
      ['billing.country', 'Land'],
    ],
  },
  {
    titel: 'Ansprechperson',
    felder: [
      ['contact.name', 'Name'],
      ['contact.email', 'Kontakt-E-Mail-Adresse'],
      ['contact.phone', 'Telefon (optional)'],
      ['contact.role', 'Funktion'],
    ],
  },
  {
    titel: 'Stellvertretung (optional)',
    felder: [
      ['deputy.name', 'Name'],
      ['deputy.email', 'E-Mail-Adresse'],
      ['deputy.phone', 'Telefon'],
      ['deputy.role', 'Funktion'],
    ],
  },
];

const alsWerte = (a: OrganisationAnsichtDTO): Werte =>
  Object.fromEntries(Object.entries(a.felder).map(([k, v]) => [k, v ?? '']));

/** Verwaltungs-Reiter „Organisation": der gemeinsame Datensatz mit SaaS-Instant; ohne SaaS-Instant rein lokal. */
export function OrganisationBereich() {
  const toast = useToast();
  const [ansicht, setAnsicht] = useState<OrganisationAnsichtDTO | null>(null);
  const [geladen, setGeladen] = useState<Werte>({});
  const [werte, setWerte] = useState<Werte>({});
  const [iban, setIban] = useState('');
  const [einwilligung, setEinwilligung] = useState(false);
  const [passwort, setPasswort] = useState('');
  const [fehler, setFehler] = useState<string | null>(null);
  const [sendet, setSendet] = useState(false);

  function uebernehme(a: OrganisationAnsichtDTO) {
    setAnsicht(a);
    setGeladen(alsWerte(a));
    setWerte(alsWerte(a));
    setIban('');
    setEinwilligung(false);
    setPasswort('');
  }

  useEffect(() => {
    apiFetch<OrganisationAnsichtDTO>('/api/organisation/verwaltung')
      .then(uebernehme)
      .catch((e) => setFehler(e instanceof ApiError ? e.fehler.nachricht : 'Die Organisationsdaten konnten nicht geladen werden.'));
  }, []);

  if (!ansicht) return fehler ? <p className="text-gefahr" role="alert">{fehler}</p> : <Spinner />;

  const revision = ansicht.revision;
  const gesperrt = !ansicht.darfAendern;
  const betreiber = ansicht.betreiber;
  const methode = werte['payment.method'] ?? '';
  const lastschrift = methode === 'direct_debit';
  const neueAdresse =
    (geladen['contact.email'] ?? '') !== '' &&
    (werte['contact.email'] ?? '').trim().toLowerCase() !== geladen['contact.email'].toLowerCase();
  const neuesMandat = lastschrift && iban.trim() !== '';
  const name = werte['organisation.name'] ?? '';
  const wortlaut = mandatWortlaut(betreiber?.mandateText ?? '', {
    referenz: '(wird beim Speichern vergeben)',
    kontoinhaber: werte['payment.accountHolder'] || name,
    organisation: name,
  });

  const setze = (pfad: string, wert: string) => setWerte((w) => ({ ...w, [pfad]: wert }));
  const feld = (pfad: string, label: string, typ = 'text', gesperrtBis = false) => (
    <Eingabefeld
      key={pfad}
      id={pfad}
      label={label}
      type={typ}
      value={werte[pfad] ?? ''}
      disabled={gesperrt || gesperrtBis}
      onChange={(e) => setze(pfad, e.target.value)}
    />
  );

  async function speichern(e: React.FormEvent) {
    e.preventDefault();
    setFehler(null);
    setSendet(true);
    try {
      const neu = await apiFetch<OrganisationAnsichtDTO>('/api/organisation/verwaltung', {
        method: 'PUT',
        stumm: true,
        body: JSON.stringify({
          // Der Mandatsnachweis (Referenz, Wortlaut, Zeitpunkt) kommt allein vom Server
          felder: {
            ...Object.fromEntries(Object.entries(werte).filter(([k]) => !k.startsWith('payment.mandate.'))),
            // Ohne neue IBAN gehen Kontoinhaber:in und BIC genau so zurück, wie sie gespeichert sind
            ...(neuesMandat ? {} : { 'payment.accountHolder': geladen['payment.accountHolder'] ?? '', 'payment.bic': geladen['payment.bic'] ?? '' }),
          },
          revision,
          ...(neuesMandat ? { iban, einwilligung } : {}),
          ...(neueAdresse || neuesMandat ? { passwort } : {}),
        }),
      });
      uebernehme(neu);
      toast.zeige('Organisationsdaten gespeichert.');
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        // Inzwischen geändert (z. B. von SaaS-Instant): neuen Stand laden, Eingaben verwerfen, Meldung zeigen
        await apiFetch<OrganisationAnsichtDTO>('/api/organisation/verwaltung').then(uebernehme);
      }
      setFehler(err instanceof ApiError ? err.fehler.nachricht : 'Speichern fehlgeschlagen.');
    } finally {
      setSendet(false);
    }
  }

  return (
    <form onSubmit={speichern} className="max-w-2xl space-y-6" noValidate>
      <div className="space-y-2">
        {ansicht.verbunden && gesperrt && (
          <NoticeBar art="hinweis">
            {ansicht.verknuepfungFehlt
              ? 'Ändern kann nur die mit der Verwaltung verknüpfte Person. Wende dich an deinen Anbieter.'
              : 'Diese Angaben kann nur die mit SaaS-Instant verknüpfte Person ändern. Du siehst sie hier zum Lesen.'}
          </NoticeBar>
        )}
        {ansicht.weitereApps.length > 0 && (
          <NoticeBar art="hinweis">
            Diese Angaben gelten für alle deine Apps bei SaaS-Instant ({ansicht.weitereApps.join(', ')}): Eine Änderung hier
            ändert sie auch dort.
          </NoticeBar>
        )}
        {ansicht.verbunden && !gesperrt && neueAdresse && (
          <NoticeBar art="hinweis">
            Die neue Adresse ist hier sofort gespeichert. Für Mails und Rechnungen der Verwaltung gilt sie erst, wenn sie über den Link
            bestätigt ist, den die Verwaltung an die neue Adresse schickt.
          </NoticeBar>
        )}
      </div>

      {ABSCHNITTE.map((a) => (
        <section key={a.titel}>
          <h2 className="mb-3 font-serif text-xl font-bold text-text">{a.titel}</h2>
          <div className="grid gap-x-4 sm:grid-cols-2">{a.felder.map(([pfad, label]) => feld(pfad, label, pfad.endsWith('email') ? 'email' : 'text'))}</div>
        </section>
      ))}

      {betreiber && (
        <section>
          <h2 className="mb-3 font-serif text-xl font-bold text-text">Zahlung an {betreiber.name}</h2>
          <div className="mb-4">
            <label htmlFor="payment.method" className="mb-1 block text-sm font-medium text-text">Zahlungsart</label>
            <Auswahl id="payment.method" value={methode} disabled={gesperrt} onChange={(e) => setze('payment.method', e.target.value)}>
              <option value="">Noch nicht gewählt</option>
              <option value="bank_transfer">Überweisung</option>
              {(ansicht.lastschrift || lastschrift) && <option value="direct_debit">SEPA-Lastschrift</option>}
            </Auswahl>
          </div>
          {lastschrift && (
            <>
              {ansicht.ibanMaske && (
                <p className="mb-3 text-sm text-text">
                  Gespeichertes Konto: IBAN endet auf {ansicht.ibanMaske.slice(-4)}
                  {geladen['payment.mandate.reference'] && <>, Mandat {geladen['payment.mandate.reference']}</>}
                  {geladen['payment.mandate.signedOn'] && <> vom {geladen['payment.mandate.signedOn']}</>}.
                </p>
              )}
              <div className="grid gap-x-4 sm:grid-cols-2">
                {feld('payment.accountHolder', 'Kontoinhaber:in (falls nicht die Organisation)', 'text', !neuesMandat)}
                {feld('payment.bic', 'BIC (optional)', 'text', !neuesMandat)}
              </div>
              <Eingabefeld
                id="iban"
                label={ansicht.ibanMaske ? 'Neue IBAN (leer lassen, wenn das Konto bleibt)' : 'IBAN'}
                value={iban}
                disabled={gesperrt}
                autoComplete="off"
                onChange={(e) => setIban(e.target.value)}
              />
              {neuesMandat && (
                <div className="mb-4 rounded-lg border border-rahmen bg-flaeche-2 p-3 text-sm text-text">
                  <p className="mb-2 font-medium">SEPA-Lastschriftmandat</p>
                  <p className="mb-3 whitespace-pre-line">{wortlaut}</p>
                  <label className="flex items-start gap-2">
                    <input type="checkbox" checked={einwilligung} onChange={(e) => setEinwilligung(e.target.checked)} className="mt-1" />
                    <span>Ich habe den Wortlaut gelesen und erteile das Mandat.</span>
                  </label>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {(neueAdresse || neuesMandat) && (
        <Eingabefeld
          id="passwort"
          label="Dein Passwort zur Bestätigung"
          type="password"
          autoComplete="current-password"
          helfertext={neuesMandat ? 'Ein neues Mandat und eine neue Kontakt-E-Mail-Adresse bestätigst du mit deinem Passwort.' : 'Eine neue Kontakt-E-Mail-Adresse bestätigst du mit deinem Passwort.'}
          value={passwort}
          onChange={(e) => setPasswort(e.target.value)}
        />
      )}

      {fehler && <p className="text-sm text-gefahr" role="alert">{fehler}</p>}
      {!gesperrt && (
        <Knopf type="submit" variante="primaer" laedt={sendet}>
          Speichern
        </Knopf>
      )}
    </form>
  );
}
