import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Readable } from 'node:stream';
import { AppError, notFound } from '../../shared/errors.js';
import { isExpired } from '../../shared/license-key.js';
import { logger } from '../../shared/logger.js';
import type { LicenseTier, ReadyModel } from '../../shared/db/rows.js';
import { BlobMismatchError, type BlobStore } from './loader.blobs.js';
import type {
  LoaderCuda,
  LoaderFile,
  LoaderFileKind,
  LoaderLicense,
  LoaderModel,
  LoaderRelease,
  LoaderReleaseManifest,
  LoaderRepository,
  LoaderSelf,
  LoaderSessionWithLicense,
  NewLoaderModel,
  NewLoaderSelf,
  SessionEndReason,
} from './loader.repository.js';

/** How often the program sends a heartbeat, and how long a silent session lives (contract §5). */
export const HEARTBEAT_SEC = 30;
export const SESSION_TIMEOUT_SEC = 90;
/** A session's last_seen_at is written at most this often (a download is thousands of requests). */
const TOUCH_EVERY_MS = 10_000;
/** The current loader version is re-read at most this often (it is on the handshake path). */
const SELF_CACHE_MS = 30_000;
/** Prefix of the HMAC input a model's content key derives from (NZM2 files). */
const MODEL_KEY_CONTEXT = 'nzm2:';

export interface HandshakeResult {
  action: 'BOUND' | 'AUTHENTICATED';
  /** The product the key unlocks: the loader enables features by it. */
  tier: LicenseTier;
  /** Ready model the loader downloads after the key is entered; `null` = none. */
  model: ReadyModel | null;
  expiresAt: Date | null;
  /** Bearer token of every later loader / program request; only its sha256 is stored. */
  sessionToken: string;
  heartbeatSec: number;
  sessionTimeoutSec: number;
}

export interface ManifestFile extends LoaderFile {
  kind: LoaderFileKind;
}

export interface ManifestResult {
  release: string;
  variant: 'nvidia' | 'generic';
  sm: string | null;
  cuda: LoaderCuda | null;
  files: ManifestFile[];
}

export interface LoaderService {
  handshake(licenseKey: string, hwid: string, loaderVersion?: string): Promise<HandshakeResult>;
  /** The session behind a bearer token, kept alive; UNAUTHENTICATED / SESSION_ENDED otherwise. */
  authenticate(token: string | null): Promise<LoaderSessionWithLicense>;
  heartbeat(token: string | null): Promise<{ expiresAt: Date | null }>;
  logout(token: string | null): Promise<void>;

  /** The current loader build; NO_RELEASE before the first one is published. */
  version(): Promise<LoaderSelf>;
  /** The current loader exe itself (decompressed). */
  openSelf(): Promise<{ self: LoaderSelf; body: Readable }>;
  manifest(
    token: string | null,
    variant: 'nvidia' | 'generic',
    sm: string | null,
  ): Promise<ManifestResult>;
  /** A blob this session may download, from byte `start`; NOT_FOUND for anything else. */
  openBlob(
    token: string | null,
    sha256: string,
    start: number,
  ): Promise<{ zsize: number; body: Readable }>;
  /** Content keys (64 hex) of the license's ready models. */
  modelKeys(token: string | null, keyIds: string[]): Promise<Record<string, string>>;

  // --- publishing (owner's scripts, bearer LOADER_RELEASE_TOKEN) ---
  assertPublisher(token: string | null): void;
  /** Stored blob's compressed size; `null` = not stored. */
  blobZsize(sha256: string): Promise<number | null>;
  putBlob(sha256: string, compressed: Readable): Promise<{ size: number; zsize: number }>;
  publishRelease(manifest: LoaderReleaseManifest): Promise<LoaderRelease>;
  setCurrentRelease(release: string): Promise<void>;
  publishModel(model: NewLoaderModel, retireOthers: boolean): Promise<LoaderModel>;
  retireModel(keyId: string): Promise<void>;
  publishSelf(self: NewLoaderSelf): Promise<LoaderSelf>;
}

export interface LoaderDeps {
  repo: LoaderRepository;
  blobs?: BlobStore;
  /** HMAC secret of the model keys; `null` = no keys are given out. */
  modelsSecret?: string | null;
  /** Bearer token of the publishing API; `null` = publishing is off. */
  releaseToken?: string | null;
}

/** -1 / 0 / 1 for dot-separated numeric versions (0.2 < 0.10); a -suffix is ignored. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string): number[] => (v.split('-')[0] ?? '').split('.').map(Number);
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

export const hashToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

export function modelContentKey(secret: string, keyId: string): string {
  return createHmac('sha256', secret)
    .update(MODEL_KEY_CONTEXT + keyId)
    .digest('hex');
}

const sameSecret = (a: string, b: string): boolean =>
  timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

const sessionEnded = (reason: SessionEndReason): AppError =>
  new AppError('SESSION_ENDED', `Session ended: ${reason}`, { reason });

/** Every sha256 a release hands out, in any variant and for any card. */
function releaseBlobs(manifest: LoaderReleaseManifest): Set<string> {
  const all = new Set<string>();
  for (const variant of [manifest.variants.nvidia, manifest.variants.generic]) {
    if (!variant) continue;
    for (const f of variant.files) all.add(f.sha256);
    for (const f of Object.values(variant.builders ?? {})) all.add(f.sha256);
  }
  return all;
}

export function createLoaderService(deps: LoaderDeps): LoaderService {
  const { repo } = deps;
  const modelsSecret = deps.modelsSecret ?? null;
  const releaseToken = deps.releaseToken ?? null;

  const blobs = (): BlobStore => {
    if (!deps.blobs) throw new AppError('LOADER_UNAVAILABLE', 'No file storage configured');
    return deps.blobs;
  };

  const assertUsable = (license: LoaderLicense, now: Date): void => {
    if (license.status === 'BANNED') throw new AppError('KEY_BANNED', 'License is banned');
    if (isExpired(license.expiresAt, now)) throw new AppError('KEY_EXPIRED', 'License has expired');
  };

  // The current release's blob set, rebuilt only when another release becomes current.
  let releaseCache: { release: string; createdAt: number; blobs: Set<string> } | null = null;
  const currentReleaseBlobs = (release: LoaderRelease): Set<string> => {
    if (
      releaseCache?.release !== release.release ||
      releaseCache.createdAt !== release.createdAt.getTime()
    ) {
      releaseCache = {
        release: release.release,
        createdAt: release.createdAt.getTime(),
        blobs: releaseBlobs(release.manifest),
      };
    }
    return releaseCache.blobs;
  };

  let selfCache: { value: LoaderSelf | null; at: number } | null = null;
  const currentSelf = async (): Promise<LoaderSelf | null> => {
    if (selfCache === null || Date.now() - selfCache.at > SELF_CACHE_MS)
      selfCache = { value: await repo.currentSelf(), at: Date.now() };
    return selfCache.value;
  };

  const readyModelOf = (license: LoaderLicense): ReadyModel | null =>
    license.tier === 'READY_ENGINE' ? license.model : null;

  const openSession = async (
    license: LoaderLicense,
    hwid: string,
    now: Date,
  ): Promise<Pick<HandshakeResult, 'sessionToken' | 'heartbeatSec' | 'sessionTimeoutSec'>> => {
    const sessionToken = randomBytes(32).toString('base64url');
    await repo.openSession({
      tokenHash: hashToken(sessionToken),
      licenseId: license.id,
      hwid,
      now,
    });
    return { sessionToken, heartbeatSec: HEARTBEAT_SEC, sessionTimeoutSec: SESSION_TIMEOUT_SEC };
  };

  const assertBlobsStored = async (files: LoaderFile[]): Promise<void> => {
    const store = blobs();
    const missing: string[] = [];
    for (const f of files) if ((await store.zsize(f.sha256)) === null) missing.push(f.sha256);
    if (missing.length > 0)
      throw new AppError('VALIDATION_ERROR', 'Upload the files first', {
        missing: [...new Set(missing)],
      });
  };

  const service: LoaderService = {
    async handshake(licenseKey, hwid, loaderVersion) {
      const now = new Date();
      const self = await currentSelf();
      // Every loader v2 sends its version; a client without one (the site's own tests, scripts) is
      // not a loader that could update itself, so there is nothing to refuse it for.
      if (
        self &&
        loaderVersion !== undefined &&
        compareVersions(loaderVersion, self.minVersion) < 0
      ) {
        throw new AppError('LOADER_OUTDATED', 'Update the loader', {
          latest: self.version,
          min_version: self.minVersion,
        });
      }

      let license = await repo.findByKey(licenseKey);
      if (!license) throw new AppError('KEY_NOT_FOUND', 'License key not found');
      assertUsable(license, now);

      if (license.hwid === null) {
        const bound = await repo.bindHwid(licenseKey, hwid, now);
        if (bound) {
          logger.info({ licenseKey }, 'license bound to hwid');
          return {
            action: 'BOUND',
            tier: bound.tier,
            model: bound.model,
            expiresAt: bound.expiresAt,
            ...(await openSession(bound, hwid, now)),
          };
        }
        // Lost the race to a concurrent first activation: re-read and judge against the winner.
        license = await repo.findByKey(licenseKey);
        if (!license) throw new AppError('KEY_NOT_FOUND', 'License key not found');
        assertUsable(license, now);
      }

      if (license.hwid !== hwid) {
        logger.warn({ licenseKey }, 'hwid mismatch');
        throw new AppError('HWID_MISMATCH', 'License is bound to another device');
      }
      return {
        action: 'AUTHENTICATED',
        tier: license.tier,
        model: license.model,
        expiresAt: license.expiresAt,
        ...(await openSession(license, hwid, now)),
      };
    },

    async authenticate(token) {
      if (!token) throw new AppError('UNAUTHENTICATED', 'Session token required');
      const tokenHash = hashToken(token);
      const found = await repo.findSession(tokenHash);
      if (!found) throw new AppError('UNAUTHENTICATED', 'Unknown session token');
      const { session, license } = found;
      if (session.endedAt !== null) throw sessionEnded(session.endReason ?? 'logout');

      // Computed at the request, like an expired key: no background job ends sessions.
      const now = new Date();
      const reason: SessionEndReason | null =
        now.getTime() - session.lastSeenAt.getTime() > SESSION_TIMEOUT_SEC * 1000
          ? 'timeout'
          : license.status === 'BANNED'
            ? 'banned'
            : isExpired(license.expiresAt, now)
              ? 'expired'
              : license.hwid !== session.hwid
                ? 'hwid_reset'
                : null;
      if (reason !== null) {
        await repo.endSession(tokenHash, reason, now);
        throw sessionEnded(reason);
      }
      if (now.getTime() - session.lastSeenAt.getTime() >= TOUCH_EVERY_MS)
        await repo.touchSession(tokenHash, now);
      return found;
    },

    async heartbeat(token) {
      const { license } = await service.authenticate(token);
      return { expiresAt: license.expiresAt };
    },

    async logout(token) {
      await service.authenticate(token);
      await repo.endSession(hashToken(token ?? ''), 'logout', new Date());
    },

    async version() {
      const self = await currentSelf();
      if (!self) throw new AppError('NO_RELEASE', 'No loader is published yet');
      return self;
    },

    async openSelf() {
      const self = await service.version();
      return { self, body: blobs().openRaw(self.sha256) };
    },

    async manifest(token, variant, sm) {
      const { license } = await service.authenticate(token);
      const release = await repo.currentRelease();
      if (!release) throw new AppError('NO_RELEASE', 'No program release is published yet');
      const published = release.manifest.variants[variant];
      if (!published)
        throw new AppError('NO_RELEASE', `No ${variant} build in this release`, { variant });

      const files: ManifestFile[] = published.files.map((f) => ({
        ...f,
        kind: f.kind ?? 'runtime',
      }));
      if (variant === 'nvidia') {
        const builder = sm === null ? undefined : published.builders?.[sm];
        if (!builder) {
          throw new AppError('VALIDATION_ERROR', `No TensorRT builder for sm ${sm ?? '?'}`, {
            sm,
            supported: Object.keys(published.builders ?? {}),
          });
        }
        files.push({ ...builder, kind: 'builder' });
      }
      const game = readyModelOf(license);
      if (game) {
        for (const m of await repo.currentModels(game)) {
          files.push({
            path: m.path,
            size: m.size,
            zsize: m.zsize,
            sha256: m.sha256,
            kind: 'model',
          });
        }
      }
      return {
        release: release.release,
        variant,
        sm: variant === 'nvidia' ? sm : null,
        cuda: variant === 'nvidia' ? release.manifest.cuda : null,
        files,
      };
    },

    async openBlob(token, sha256, start) {
      const { license } = await service.authenticate(token);
      let allowed = false;
      const release = await repo.currentRelease();
      if (release && currentReleaseBlobs(release).has(sha256)) allowed = true;
      const game = readyModelOf(license);
      if (!allowed && game) {
        allowed = (await repo.currentModels(game)).some((m) => m.sha256 === sha256);
      }
      if (!allowed) throw notFound('File');
      const store = blobs();
      const zsize = await store.zsize(sha256);
      if (zsize === null) {
        logger.error({ sha256 }, 'published file is missing from the blob store');
        throw notFound('File');
      }
      if (start > zsize) throw new AppError('VALIDATION_ERROR', 'Range starts past the end');
      return { zsize, body: store.openCompressed(sha256, start) };
    },

    async modelKeys(token, keyIds) {
      const { license } = await service.authenticate(token);
      if (modelsSecret === null)
        throw new AppError('LOADER_UNAVAILABLE', 'Model keys are not configured');
      const game = readyModelOf(license);
      const keys: Record<string, string> = {};
      for (const keyId of keyIds) {
        const model = await repo.findModel(keyId);
        // A retired model of the same game still opens: the user may not have updated yet.
        if (!model || game === null || model.game !== game) throw notFound('Model');
        keys[keyId] = modelContentKey(modelsSecret, keyId);
      }
      return keys;
    },

    assertPublisher(token) {
      if (releaseToken === null)
        throw new AppError('LOADER_UNAVAILABLE', 'Publishing is not configured');
      if (!token || !sameSecret(token, releaseToken))
        throw new AppError('UNAUTHENTICATED', 'Release token required');
    },

    async blobZsize(sha256) {
      return blobs().zsize(sha256);
    },

    async putBlob(sha256, compressed) {
      try {
        return await blobs().put(sha256, compressed);
      } catch (error) {
        if (error instanceof BlobMismatchError)
          throw new AppError('VALIDATION_ERROR', error.message, { actual: error.actual });
        if (error instanceof Error && 'code' in error && String(error.code).startsWith('ZSTD_'))
          throw new AppError('VALIDATION_ERROR', 'The body is not zstd-compressed');
        throw error;
      }
    },

    async publishRelease(manifest) {
      const files = [manifest.variants.nvidia, manifest.variants.generic].flatMap((v) =>
        v ? [...v.files, ...Object.values(v.builders ?? {})] : [],
      );
      await assertBlobsStored(files);
      const release = await repo.publishRelease(manifest, new Date());
      logger.info({ release: release.release, files: files.length }, 'loader release published');
      return release;
    },

    async setCurrentRelease(release) {
      if (!(await repo.setCurrentRelease(release))) throw notFound('Release');
      logger.info({ release }, 'loader release made current');
    },

    async publishModel(model, retireOthers) {
      await assertBlobsStored([model]);
      const stored = await repo.publishModel(model, retireOthers, new Date());
      logger.info({ keyId: model.keyId, game: model.game }, 'ready model published');
      return stored;
    },

    async retireModel(keyId) {
      if (!(await repo.retireModel(keyId, new Date()))) throw notFound('Model');
    },

    async publishSelf(self) {
      if (compareVersions(self.minVersion, self.version) > 0)
        throw new AppError('VALIDATION_ERROR', 'min_version is above version');
      await assertBlobsStored([{ path: 'NeuralZeta_Loader.exe', zsize: 0, ...self }]);
      const stored = await repo.publishSelf(self, new Date());
      selfCache = { value: stored, at: Date.now() };
      return stored;
    },
  };
  return service;
}
