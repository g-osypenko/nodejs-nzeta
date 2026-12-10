import { randomBytes } from 'node:crypto';
import type { LicenseTier } from './db/rows.js';

/**
 * Two letters in front of every key name its product, so all keys keep one shape.
 * The database stays the source of truth (licenses.tier); the prefix is for people and the loader.
 */
export const KEY_PREFIX: Readonly<Record<LicenseTier, string>> = {
  ENGINE: 'EN',
  READY_ENGINE: 'RE',
};

/**
 * Code of the game a ready model is for (loader_models.game, migrations/009): OW, RW, AL, … A Ready
 * Engine key opens every game's model (2026-12-10), so the code only groups models for publishing.
 */
export const GAME_CODE_PATTERN = /^[A-Z0-9]{2,8}$/;

/** Prefix of the keys issued before migrations/003 — all of them are Engine keys. */
export const LEGACY_KEY_PREFIX = 'APP';

/** Wire format shared by `licenses` (issues keys) and `loader` (validates them). */
export const LICENSE_KEY_PATTERN = new RegExp(
  `^(${[LEGACY_KEY_PREFIX, ...Object.values(KEY_PREFIX)].join('|')})-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$`,
);

/**
 * <PREFIX>-XXXX-XXXX-XXXX, 48 random bits; the prefix is the product's.
 * Collisions are handled by the repository (retry on unique violation).
 */
export function generateLicenseKey(tier: LicenseTier): string {
  const hex = randomBytes(6).toString('hex').toUpperCase();
  return `${KEY_PREFIX[tier]}-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}`;
}

export function isExpired(expiresAt: Date | null, now: Date = new Date()): boolean {
  return expiresAt !== null && expiresAt <= now;
}
