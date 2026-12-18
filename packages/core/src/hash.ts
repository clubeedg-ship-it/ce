import { createHash } from 'node:crypto';
import { v5 } from 'uuid';

export function round(value: number, precision = 3): number {
  if (!Number.isFinite(value)) throw new Error('Non-finite numeric input');
  return Number(value.toFixed(precision)) || 0;
}
export function canonical(value: unknown, key = ''): unknown {
  if (typeof value === 'number') return round(value, /deg/.test(key) ? 6 : ['a', 'b', 'inward_normal', 'ratio'].includes(key) ? 12 : 3);
  if (Array.isArray(value)) {
    const items = value.every(v => v && typeof v === 'object' && typeof v.id === 'string') ? [...value].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : value;
    return items.map(v => canonical(v, key));
  }
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => [k, canonical(v, k === 'value' && (value as any).unit === 'ratio' ? 'ratio' : k)]));
  return value;
}
export const json = (v: unknown) => JSON.stringify(canonical(v), null, 2) + '\n';
export const sha256 = (v: unknown) => createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex');
export function ifcGuid(namespace: string, key: string): string {
  let value = BigInt('0x' + v5(key, namespace).replaceAll('-', ''));
  const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';
  let result = '';
  for (let i = 0; i < 22; i++) { result = alphabet[Number(value & 63n)] + result; value >>= 6n; }
  return result;
}
