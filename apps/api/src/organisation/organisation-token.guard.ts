import {
  CanActivate,
  ExecutionContext,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { gleich, tokenAus } from '../intern/kennzahlen-token.guard';
import { organisationAnbindung } from './organisation-konfig';

/**
 * Schutz von `GET`/`PUT /api/organisation`: das eigene Geheimnis `ORGANISATION_TOKEN`
 * (je Instanz von SaaS-Instant erzeugt, mindestens 32 Zeichen). Es ist ABSICHTLICH nicht
 * das lesende `METRICS_TOKEN`: dieses Token darf schreiben und die volle IBAN lesen.
 *
 * Ohne Token gibt es die Endpunkte nicht (404), mit falschem Token 401. Der Vergleich ist
 * zeitkonstant. Eine Sitzung ersetzt das Token nie.
 */
@Injectable()
export class OrganisationTokenGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    context.switchToHttp().getResponse<Response>().setHeader('Cache-Control', 'no-store');
    // Nur mit allen drei Variablen: sonst ist der Abgleich aus (alle drei oder keine).
    const { token, verbunden } = organisationAnbindung(this.config);
    if (!verbunden) throw new NotFoundException('Unbekannter Endpunkt.');
    const angeboten = tokenAus(context.switchToHttp().getRequest<Request>());
    if (angeboten === null || !gleich(angeboten, token)) throw new UnauthorizedException('Kein Zugriff.');
    return true;
  }
}
