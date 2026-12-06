/**
 * Exact decimal amounts without floats. Crypto amounts travel as decimal strings ("11.13",
 * "105.600000"); comparisons and sums use integer micro-units (6 decimals, like USDT/USDC).
 */

const MICROS = 1_000_000n;
const DECIMAL = /^\d+(\.\d+)?$/;

/** "11.130000" → 11130000n. Digits past the 6th decimal are cut, never rounded up. */
export function toMicros(value: string): bigint {
  const text = value.trim();
  if (!DECIMAL.test(text)) throw new Error(`not a non-negative decimal: "${value}"`);
  const [whole = '0', frac = ''] = text.split('.');
  return BigInt(whole) * MICROS + BigInt(frac.slice(0, 6).padEnd(6, '0'));
}

/** 11130000n → "11.13" (no trailing zeros). */
export function fromMicros(micros: bigint): string {
  const whole = micros / MICROS;
  const frac = (micros % MICROS).toString().padStart(6, '0').replace(/0+$/, '');
  return frac === '' ? whole.toString() : `${whole}.${frac}`;
}

/** Canonical form of a decimal string: "11.130000" → "11.13". */
export function normalizeDecimal(value: string): string {
  return fromMicros(toMicros(value));
}

/** 1113 cents → "11.13". */
export function centsToDecimal(cents: number): string {
  return fromMicros(BigInt(cents) * (MICROS / 100n));
}
