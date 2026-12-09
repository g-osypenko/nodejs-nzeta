import type {
  LicenseStatus,
  LicenseTier,
  SessionEndReason,
  LoaderSession,
  LoaderReleaseManifest,
  LoaderRelease,
  LoaderModel,
  NewLoaderModel,
  LoaderSelf,
  NewLoaderSelf,
  ReadyModel,
} from '../../shared/db/rows.js';

export type {
  SessionEndReason,
  LoaderSession,
  LoaderFile,
  LoaderFileKind,
  LoaderVariant,
  LoaderCuda,
  LoaderReleaseManifest,
  LoaderRelease,
  LoaderModel,
  NewLoaderModel,
  LoaderSelf,
  NewLoaderSelf,
} from '../../shared/db/rows.js';

/** Narrow read model of a license for the hot handshake path (ADR 0003: loader does not import licenses). */
export interface LoaderLicense {
  id: string;
  key: string;
  hwid: string | null;
  status: LicenseStatus;
  tier: LicenseTier;
  model: ReadyModel | null;
  expiresAt: Date | null;
}

/** A session with the current state of its license: one read per authenticated request. */
export interface LoaderSessionWithLicense {
  session: LoaderSession;
  license: LoaderLicense;
}

export interface LoaderRepository {
  findByKey(key: string): Promise<LoaderLicense | null>;
  /**
   * Atomic compare-and-set: binds `hwid` only if the license still has no HWID and is not banned;
   * starts the term on first activation. Returns `null` if another request won the race.
   */
  bindHwid(key: string, hwid: string, now: Date): Promise<LoaderLicense | null>;

  /** One transaction: ends the license's open sessions with `replaced`, then opens this one. */
  openSession(session: {
    tokenHash: string;
    licenseId: string;
    hwid: string;
    now: Date;
  }): Promise<void>;
  findSession(tokenHash: string): Promise<LoaderSessionWithLicense | null>;
  touchSession(tokenHash: string, now: Date): Promise<void>;
  /** Ends an open session; an already ended one keeps its first reason. */
  endSession(tokenHash: string, reason: SessionEndReason, now: Date): Promise<void>;

  currentRelease(): Promise<LoaderRelease | null>;
  /** Stores the release (replacing one of the same name) and makes it the only current one. */
  publishRelease(manifest: LoaderReleaseManifest, now: Date): Promise<LoaderRelease>;
  /** Rollback: makes an earlier release current again; `false` if there is no such release. */
  setCurrentRelease(release: string): Promise<boolean>;

  /** Models of the game that are handed out now (not retired), oldest first. */
  currentModels(game: ReadyModel): Promise<LoaderModel[]>;
  findModel(keyId: string): Promise<LoaderModel | null>;
  /**
   * Stores the model (replacing one with the same key_id); with `retireOthers`, the game's other
   * current models are retired in the same transaction (one ready model per game).
   */
  publishModel(model: NewLoaderModel, retireOthers: boolean, now: Date): Promise<LoaderModel>;
  retireModel(keyId: string, now: Date): Promise<boolean>;

  currentSelf(): Promise<LoaderSelf | null>;
  /** Stores this loader version (replacing one of the same name) and makes it current. */
  publishSelf(self: NewLoaderSelf, now: Date): Promise<LoaderSelf>;
}
