import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthModule } from '../auth/auth.module';
import { AdminGuard } from '../common/guards/admin.guard';
import { SitzungGuard } from '../common/guards/sitzung.guard';
import { KonfigModule } from '../konfig/konfig.module';
import { OrganisationHubController } from './organisation-hub.controller';
import { OrganisationMeldungService } from './organisation-meldung.service';
import { OrganisationTokenGuard } from './organisation-token.guard';
import { OrganisationVerwaltungController } from './organisation-verwaltung.controller';
import { OrganisationService } from './organisation.service';

/**
 * Organisationsdaten im Austausch mit SaaS-Instant (Instanz-Vertrag 2). Ohne `ORGANISATION_*` läuft die
 * Instanz eigenständig: alles bleibt lokal, es gibt keinen Zahlungsbereich.
 */
@Module({
  imports: [JwtModule.register({}), KonfigModule, AuthModule],
  controllers: [OrganisationHubController, OrganisationVerwaltungController],
  providers: [OrganisationService, OrganisationMeldungService, OrganisationTokenGuard, SitzungGuard, AdminGuard],
  exports: [OrganisationService],
})
export class OrganisationModule {}
