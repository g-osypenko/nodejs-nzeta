import { randomBytes } from 'node:crypto';
import type { LicenseTier, ReadyModel } from './db/rows.js';

/**
 * Two letters in front of every key name its product, so all keys keep one shape.
 * The database stays the source of truth (licenses.tier); the prefix is for people and the loader.
 */
export const KEY_PREFIX: Readonly<Record<LicenseTier, string>> = {
  ENGINE: 'EN',
  READY_ENGINE: 'RE',
};

/**
 * Ready models a Ready Engine purchase includes one of. A key bought with a model is prefixed
 * with its code instead of RE, so the buyer sees which model the key brings.
 */
export const READY_MODELS: readonly ReadyModel[] = ['OW', 'RW', 'AL'];

export function isReadyModel(value: string): value is ReadyModel {
  return (READY_MODELS as readonly string[]).includes(value);
}

/** Prefix of the keys issued before migrations/003 — all of them are Engine keys. */
export const LEGACY_KEY_PREFIX = 'APP';

/** Wire format shared by `licenses` (issues keys) and `loader` (validates them). */
export const LICENSE_KEY_PATTERN = new RegExp(
  `^(${[LEGACY_KEY_PREFIX, ...Object.values(KEY_PREFIX), ...READY_MODELS].join('|')})-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$`,
);

/**
 * <PREFIX>-XXXX-XXXX-XXXX, 48 random bits; the prefix is the ready model's code when there is one,
 * otherwise the product's. Collisions are handled by the repository (retry on unique violation).
 */
export function generateLicenseKey(tier: LicenseTier, model: ReadyModel | null = null): string {
  const hex = randomBytes(6).toString('hex').toUpperCase();
  return `${model ?? KEY_PREFIX[tier]}-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}`;
}

export function isExpired(expiresAt: Date | null, now: Date = new Date()): boolean {
  return expiresAt !== null && expiresAt <= now;
}
