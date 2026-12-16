import { ForbiddenException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { CsrfAusnahme } from './csrf-ausnahme';
import { CsrfGuard } from './csrf.guard';

class Ziel {
  normal(): void {}
  @CsrfAusnahme()
  ausgenommen(): void {}
}

function kontext(methode: string, handler: () => void, cookie?: string, kopf?: string): ExecutionContext {
  const req = { method: methode, cookies: cookie ? { csrf: cookie } : {}, headers: kopf ? { 'x-csrf-token': kopf } : {} };
  return { switchToHttp: () => ({ getRequest: () => req }), getHandler: () => handler } as unknown as ExecutionContext;
}

describe('CsrfGuard', () => {
  const guard = new CsrfGuard(new Reflector());
  const ziel = new Ziel();

  it('lässt lesende Methoden durch', () => {
    expect(guard.canActivate(kontext('GET', ziel.normal))).toBe(true);
  });

  it('schreibend: Cookie und Kopfzeile müssen übereinstimmen', () => {
    expect(guard.canActivate(kontext('PUT', ziel.normal, 'abc', 'abc'))).toBe(true);
    expect(() => guard.canActivate(kontext('PUT', ziel.normal))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(kontext('POST', ziel.normal, 'abc', 'xyz'))).toThrow(ForbiddenException);
  });

  it('nur eine Route mit @CsrfAusnahme() braucht das Token nicht', () => {
    expect(guard.canActivate(kontext('PUT', ziel.ausgenommen))).toBe(true);
    expect(() => guard.canActivate(kontext('PUT', ziel.normal))).toThrow(ForbiddenException);
  });
});
