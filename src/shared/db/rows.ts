import type { UserRole } from '../context.js';

/**
 * Row shapes of the persistence model (mirror of migrations/*.sql, camelCased).
 * One model-placement strategy for the whole project: tables are described once here,
 * both the in-memory store and the Postgres repositories return these shapes.
 */

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export interface UserRow {
  id: string;
  email: string;
  /** `null` for accounts created by a sign-in code (migrations/002, ADR 0011). */
  passwordHash: string | null;
  role: UserRole;
  createdAt: Date;
}

export interface SessionRow {
  tokenHash: string;
  userId: string;
  expiresAt: Date;
}

export interface LoginChallengeRow {
  id: string;
  email: string;
  codeHash: string;
  tokenHash: string;
  attempts: number;
  expiresAt: Date;
  consumedAt: Date | null;
  createdAt: Date;
}

/** The product a plan sells and a license unlocks (migrations/003). */
export type LicenseTier = 'ENGINE' | 'READY_ENGINE';
/** Ready model included in a Ready Engine purchase (migrations/007); its code prefixes the key. */
export type ReadyModel = 'OW' | 'RW' | 'AL';
export type PlanKind = 'SUBSCRIPTION' | 'LIFETIME';
/** ON_SALE — can be ordered; COMING_SOON — shown, not orderable; RETIRED — hidden. */
export type PlanStatus = 'ON_SALE' | 'COMING_SOON' | 'RETIRED';

export interface PlanRow {
  id: string;
  name: string;
  tier: LicenseTier;
  kind: PlanKind;
  status: PlanStatus;
  /** `null` only for a LIFETIME plan (CHECK plans_duration_matches_kind). */
  durationDays: number | null;
  priceCents: number;
}

export type OrderStatus = 'PENDING' | 'PAID' | 'FAILED';

export interface OrderRow {
  id: string;
  userId: string;
  planId: string;
  status: OrderStatus;
  amountCents: number;
  idempotencyKey: string;
  processId: string;
  createdAt: Date;
  paidAt: Date | null;
  /** Ready model chosen for a Ready Engine order; `null` for Engine. */
  model: ReadyModel | null;
}

export type PaymentResult = 'SUCCEEDED' | 'FAILED';

export interface PaymentEventRow {
  eventId: string;
  orderId: string;
  result: PaymentResult;
  receivedAt: Date;
}

/** A deposit address of one order on one network (migrations/004). Amounts are decimal strings. */
export interface CryptoInvoiceRow {
  id: string;
  orderId: string;
  method: string;
  amountDue: string;
  addressIn: string;
  ipnToken: string;
  createdAt: Date;
  /** The quote stops being offered; `null` only on rows older than migration 005 (backfilled). */
  expiresAt: Date | null;
  /** This invoice's receipts paid the order. */
  paidAt: Date | null;
  /** Total marked as refunded by the admin (decimal string); `null` = nothing yet. */
  refundedCoin: string | null;
  refundedAt: Date | null;
  refundNote: string | null;
}

export interface CryptoReceiptRow {
  invoiceId: string;
  txid: string;
  valueCoin: string;
  receivedAt: Date;
}

export type LicenseStatus = 'UNACTIVATED' | 'ACTIVE' | 'BANNED';

export interface LicenseRow {
  id: string;
  key: string;
  hwid: string | null;
  status: LicenseStatus;
  userId: string | null;
  orderId: string | null;
  tier: LicenseTier;
  /** Ready model the loader downloads; `null` for Engine and for keys issued by an admin. */
  model: ReadyModel | null;
  durationDays: number;
  activatedAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
}

export interface ConfigRow {
  id: string;
  userId: string;
  name: string;
  payload: JsonObject;
  updatedAt: Date;
}

// --- loader distribution (migrations/008) ---------------------------------

/** Why a session is over (docs/product/loader-contract.md, «Сесія»). */
export type SessionEndReason =
  'replaced' | 'timeout' | 'logout' | 'banned' | 'expired' | 'hwid_reset';

export interface LoaderSession {
  tokenHash: string;
  licenseId: string;
  hwid: string;
  createdAt: Date;
  lastSeenAt: Date;
  endedAt: Date | null;
  endReason: SessionEndReason | null;
}

/** What a file is to the loader: only for the progress it shows. */
export type LoaderFileKind = 'program' | 'runtime' | 'builder' | 'model';

/** One file of the program, addressed by its content. */
export interface LoaderFile {
  /** Relative to the program folder, `/`-separated. */
  path: string;
  size: number;
  /** Bytes on the wire: the file is stored and sent zstd-compressed. */
  zsize: number;
  sha256: string;
  kind?: LoaderFileKind | undefined;
}

export interface LoaderVariant {
  files: LoaderFile[];
  /** TensorRT engine builder per compute capability ("86" → its file); NVIDIA variant only. */
  builders?: Record<string, LoaderFile> | undefined;
}

export interface LoaderCuda {
  major: number;
  dll: string;
  url: string;
}

/** What the owner publishes: every file of every variant of one program version. */
export interface LoaderReleaseManifest {
  release: string;
  cuda: LoaderCuda | null;
  variants: { nvidia?: LoaderVariant | undefined; generic?: LoaderVariant | undefined };
}

export interface LoaderRelease {
  release: string;
  manifest: LoaderReleaseManifest;
  createdAt: Date;
  isCurrent: boolean;
}

export interface LoaderModel extends LoaderFile {
  /** Name of the sealed model without extension; the content key derives from it. */
  keyId: string;
  game: ReadyModel;
  createdAt: Date;
  retiredAt: Date | null;
}

export type NewLoaderModel = Omit<LoaderModel, 'createdAt' | 'retiredAt'>;

export interface LoaderSelf {
  version: string;
  minVersion: string;
  size: number;
  sha256: string;
  createdAt: Date;
  isCurrent: boolean;
}

export type NewLoaderSelf = Omit<LoaderSelf, 'createdAt' | 'isCurrent'>;
