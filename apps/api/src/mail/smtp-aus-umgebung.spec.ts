import * as nodemailer from 'nodemailer';
import { MailService } from './mail.service';

jest.mock('nodemailer', () => ({
  createTransport: jest.fn(() => ({ sendMail: jest.fn().mockResolvedValue({}) })),
}));

const createTransport = nodemailer.createTransport as unknown as jest.Mock;

/** Baut den Dienst mit einer Umgebung und optional gespeichertem Postausgang. */
function baueDienst(
  umgebung: Record<string, string | undefined>,
  gespeichert: unknown = null,
) {
  const config = {
    get: jest.fn((k: string, fallback?: unknown) => umgebung[k] ?? fallback),
  };
  const konfig = { holeSmtp: jest.fn().mockResolvedValue(gespeichert) };
  return new MailService(config as never, konfig as never);
}

const URL_RESET = 'https://kunde.soziolog.app/passwort-zuruecksetzen?token=x';

describe('Postausgang aus der Umgebung (SaaS-Instant)', () => {
  beforeEach(() => createTransport.mockClear());

  it('nutzt SMTP_* der Umgebung, wenn nichts gespeichert ist', async () => {
    await baueDienst({
      NODE_ENV: 'production',
      SMTP_HOST: 'smtp.test',
      SMTP_PORT: '587',
      SMTP_USER: 'u',
      SMTP_PASS: 'p',
    }).sendePasswortReset('a@demo.test', URL_RESET);

    expect(createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'smtp.test',
        port: 587,
        auth: { user: 'u', pass: 'p' },
        requireTLS: true,
      }),
    );
  });

  it('faellt ohne SMTP_HOST auf den Nur-Log-Transport zurueck', async () => {
    await baueDienst({ NODE_ENV: 'development' }).sendePasswortReset(
      'a@demo.test',
      URL_RESET,
    );

    expect(createTransport).toHaveBeenCalledWith({ jsonTransport: true });
  });

  it('bevorzugt den gespeicherten Postausgang vor SMTP_HOST', async () => {
    await baueDienst(
      { NODE_ENV: 'production', SMTP_HOST: 'smtp.test' },
      {
        host: 'gespeichert.test',
        port: 465,
        user: 'g',
        passwort: 'gp',
        absender: 'SozioLog <g@test>',
      },
    ).sendePasswortReset('a@demo.test', URL_RESET);

    expect(createTransport).toHaveBeenCalledWith(
      expect.objectContaining({ host: 'gespeichert.test', port: 465 }),
    );
    expect(createTransport).not.toHaveBeenCalledWith(
      expect.objectContaining({ host: 'smtp.test' }),
    );
  });
});
