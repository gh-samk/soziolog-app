import { GoneException } from '@nestjs/common';
import { SetupGesperrtGuard } from './setup-gesperrt.guard';

function baueGuard(org: { id: string } | null) {
  const prisma = {
    organisation: { findFirst: jest.fn().mockResolvedValue(org) },
  };
  return new SetupGesperrtGuard(prisma as never);
}

describe('SetupGesperrtGuard', () => {
  it('antwortet nach abgeschlossenem Setup mit 410 Gone', async () => {
    await expect(
      baueGuard({ id: 'x' }).canActivate({} as never),
    ).rejects.toBeInstanceOf(GoneException);
  });

  it('laesst den Aufruf durch, solange kein Setup abgeschlossen ist', async () => {
    await expect(baueGuard(null).canActivate({} as never)).resolves.toBe(true);
  });
});
