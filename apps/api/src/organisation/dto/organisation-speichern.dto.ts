import { IsBoolean, IsInt, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * Eingabe der Einstellungen. Die einzelnen Felder (Pfade des Vertrags, z. B. `contact.email`) prüft der
 * Service gegen die Feldliste des Vertrags; eine Klasse je Feld wäre eine zweite Kopie derselben Liste.
 */
export class OrganisationSpeichernDto {
  @IsObject({ message: 'Die Felder fehlen.' })
  felder!: Record<string, unknown>;

  /** Nur eine NEUE IBAN. Leer oder weggelassen = unverändert. */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  iban?: string;

  @IsOptional()
  @IsBoolean()
  einwilligung?: boolean;

  /** Für eine neue Kontaktadresse und ein neues Mandat. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  passwort?: string;

  /** Die Revision, auf der das Formular beruht (Pflicht; 409 bei Abweichung). */
  @IsInt({ message: 'Die Revision fehlt.' })
  revision!: number;
}
