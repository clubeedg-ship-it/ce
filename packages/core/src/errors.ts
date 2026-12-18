import type { Diagnostic } from './schemas.ts';
export class DomainError extends Error {
  constructor(public diagnostics: Diagnostic[], public data: unknown = null) { super(diagnostics.map(d => d.message).join('; ')); }
}
export function reject(code: string, message: string, extra: Record<string, unknown> = {}): never { throw new DomainError([{ code, message, ...extra }]); }
