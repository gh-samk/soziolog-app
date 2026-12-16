import { SetMetadata } from '@nestjs/common';

export const CSRF_AUSNAHME = 'csrfAusnahme';

/**
 * Nimmt EINE Route von der CSRF-Prüfung aus. Nur für Aufrufe ohne Browser und ohne Sitzung, die ein eigenes
 * Geheimnis tragen (Bearer-Token): Es gibt dort weder Cookie noch Double-Submit-Token. Die Route darf die
 * Sitzung nie als Berechtigung gelten lassen, sonst wäre die Ausnahme ein Loch.
 */
export const CsrfAusnahme = () => SetMetadata(CSRF_AUSNAHME, true);
