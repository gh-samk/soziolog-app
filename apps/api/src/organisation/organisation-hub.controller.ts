import { Body, Controller, Get, Headers, HttpCode, HttpException, Put, Res, UseGuards, BadRequestException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { CsrfAusnahme } from '../common/guards/csrf-ausnahme';
import { OrganisationTokenGuard } from './organisation-token.guard';
import { OrganisationService } from './organisation.service';

/**
 * `GET`/`PUT /api/organisation` — der Austausch der Organisationsdaten mit SaaS-Instant
 * (Instanz-Vertrag 2, Schema `organisation.v1.json`). Allein mit `ORGANISATION_TOKEN`;
 * ohne dieses Token gibt es die Endpunkte nicht (404).
 *
 * Das `PUT` ist von der CSRF-Prüfung ausgenommen: Die Verwaltung schreibt ohne Browser und
 * ohne Cookie, und eine Sitzung gilt hier nie.
 */
@Controller('organisation')
@UseGuards(OrganisationTokenGuard)
// Die Verwaltung ruft selten ab; ein enges Limit macht das Raten des Tokens teuer.
@Throttle({ default: { limit: 30, ttl: 60_000 } })
export class OrganisationHubController {
  constructor(private readonly organisation: OrganisationService) {}

  @Get()
  async dokument(@Res({ passthrough: true }) res: Response): Promise<Record<string, unknown>> {
    const { dokument, revision } = await this.organisation.lesen();
    res.setHeader('ETag', `"r${revision}"`);
    return dokument;
  }

  @Put()
  @HttpCode(204)
  @CsrfAusnahme()
  async ersetzen(
    @Body() body: unknown,
    @Headers('x-contract-check') pruefNonce: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    // „Vertrag prüfen": Die Antwort trägt eine Signatur über die Nonce der Anfrage (die Verwaltung kann keine Meldung auslösen).
    if (pruefNonce !== undefined && !/^[A-Za-z0-9_-]{8,64}$/.test(pruefNonce)) {
      throw new BadRequestException('X-Contract-Check ist ungültig.');
    }
    // Ohne If-Match 428, bei abweichender Revision 412 (im Service, unter derselben Sperre wie das Schreiben)
    if (!ifMatch?.trim()) throw new HttpException('If-Match fehlt: bitte den Datensatz zuerst abrufen (ETag).', 428);
    await this.organisation.ersetzen(body, ifMatch);
    const signatur = pruefNonce === undefined ? null : this.organisation.pruefsignatur(pruefNonce);
    if (signatur) res.setHeader(signatur.kopf, signatur.wert);
  }
}
