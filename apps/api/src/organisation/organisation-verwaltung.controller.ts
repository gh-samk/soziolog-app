import { Body, Controller, Get, Put, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { AktuellePerson } from '../common/decorators/aktuelle-person.decorator';
import { AdminGuard } from '../common/guards/admin.guard';
import { SitzungGuard, type SitzungsPerson } from '../common/guards/sitzung.guard';
import { OrganisationSpeichernDto } from './dto/organisation-speichern.dto';
import { OrganisationService } from './organisation.service';

/** Die Organisationsdaten in der Verwaltung. Lesen darf jede Admin-Person; ändern regelt der Service. */
@Controller('organisation/verwaltung')
@UseGuards(SitzungGuard, AdminGuard)
export class OrganisationVerwaltungController {
  constructor(private readonly organisation: OrganisationService) {}

  @Get()
  ansicht(@AktuellePerson() person: SitzungsPerson) {
    return this.organisation.ansicht(person);
  }

  @Put()
  // Zusätzlich zur Kontosperre im Service: begrenzt Passwortversuche aus einer fremden Sitzung.
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  aendern(
    @AktuellePerson() person: SitzungsPerson,
    @Body() dto: OrganisationSpeichernDto,
    @Req() req: Request,
  ) {
    // Die vollständige Adresse für den Mandatsnachweis (IPv4 wie IPv6), `req.ip` folgt `TRUST_PROXY`.
    return this.organisation.aendern(person, dto, (req.ip ?? 'unbekannt').replace(/^::ffff:/i, ''));
  }
}
