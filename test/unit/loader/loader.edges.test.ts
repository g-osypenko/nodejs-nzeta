import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createMemoryStore, type MemoryStore } from '../../../src/shared/db/memory-store.js';
import { AppError } from '../../../src/shared/errors.js';
import { returnedRow } from '../../../src/shared/db/returning.js';
import { createDiskBlobStore, type BlobStore } from '../../../src/modules/loader/loader.blobs.js';
import type {
  LoaderReleaseManifest,
  LoaderRepository,
} from '../../../src/modules/loader/loader.repository.js';
import { createMemoryLoaderRepository } from '../../../src/modules/loader/loader.repository.memory.js';
import {
  compareVersions,
  createLoaderService,
  hashToken,
  type LoaderService,
} from '../../../src/modules/loader/loader.service.js';
import { seedLicense } from '../../support/fixtures.js';

// The loader's error paths and edge cases that the end-to-end distribution tests do not reach.

const SHA = (n: number): string => n.toString(16).padStart(64, '0');
const FILE = (n: number): { path: string; size: number; zsize: number; sha256: string } => ({
  path: `f${n}.dll`,
  size: 10 + n,
  zsize: 5 + n,
  sha256: SHA(n),
});

async function codeOf(promise: Promise<unknown>): Promise<string> {
  const error: unknown = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  return error instanceof AppError ? error.code : `not an AppError: ${String(error)}`;
}

/** A blob store whose answers the test sets: every blob is `zsize` bytes unless listed as missing. */
function stubBlobs(
  opts: { missing?: string[]; zsize?: number; put?: () => Promise<never> } = {},
): BlobStore {
  return {
    zsize: async (sha256) => (opts.missing?.includes(sha256) ? null : (opts.zsize ?? 100)),
    openCompressed: () => Readable.from([]) as never,
    openRaw: () => Readable.from([]),
    put:
      opts.put ?? (async (): Promise<{ size: number; zsize: number }> => ({ size: 1, zsize: 1 })),
  };
}

describe('compareVersions', () => {
  it.each([
    ['0.10', '0.9', 1],
    ['0.2', '0.2.1', -1],
    ['0.2.0', '0.2', 0],
    ['0.3-beta', '0.3', 0],
  ])('%s vs %s → %d', (a, b, want) => {
    expect(compareVersions(a, b)).toBe(want);
  });
});

describe('returnedRow', () => {
  it('the row of RETURNING, or an Error naming the statement when there is none', () => {
    expect(returnedRow([{ id: 1 }], 'x')).toEqual({ id: 1 });
    expect(() => returnedRow([], 'publishSelf')).toThrow('publishSelf returned no row');
  });
});

describe('loader service edges (memory repository)', () => {
  let store: MemoryStore;
  let repo: LoaderRepository;
  let loader: LoaderService;
  const now = new Date();

  /** An open session of a fresh Ready Engine license, last seen `agoMs` ago; its token. */
  function session(agoMs = 0, patch: Parameters<typeof seedLicense>[1] = {}): string {
    const license = seedLicense(store, {
      tier: 'READY_ENGINE',
      hwid: 'HWID-EDGE-0001',
      status: 'ACTIVE',
      ...patch,
    });
    const token = `tok-${store.loaderSessions.size}`;
    store.loaderSessions.set(hashToken(token), {
      tokenHash: hashToken(token),
      licenseId: license.id,
      hwid: 'HWID-EDGE-0001',
      createdAt: new Date(now.getTime() - agoMs),
      lastSeenAt: new Date(Date.now() - agoMs),
      endedAt: null,
      endReason: null,
    });
    return token;
  }

  const release = async (manifest: Partial<LoaderReleaseManifest['variants']>): Promise<void> => {
    await repo.publishRelease({ release: 'r1', cuda: null, variants: manifest }, now);
  };

  beforeEach(() => {
    store = createMemoryStore();
    repo = createMemoryLoaderRepository(store);
    loader = createLoaderService({
      repo,
      blobs: stubBlobs(),
      modelsSecret: 'models-secret-0123456789-0123456789',
    });
  });

  it('no blob store or no models secret configured → LOADER_UNAVAILABLE', async () => {
    const bare = createLoaderService({ repo });
    expect(await codeOf(bare.blobZsize(SHA(1)))).toBe('LOADER_UNAVAILABLE');
    expect(await codeOf(bare.modelKeys(session(), ['RW_v1']))).toBe('LOADER_UNAVAILABLE');
  });

  it('a session ended without a stored reason reads as logout', async () => {
    const token = session();
    const hash = hashToken(token);
    store.loaderSessions.set(hash, { ...store.loaderSessions.get(hash)!, endedAt: now });
    const error = await loader.heartbeat(token).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).details).toEqual({ reason: 'logout' });
  });

  it('a request after 10 s of quiet moves last_seen_at; a fresh one does not write', async () => {
    const quiet = session(20_000);
    await loader.heartbeat(quiet);
    expect(store.loaderSessions.get(hashToken(quiet))?.lastSeenAt.getTime()).toBeGreaterThan(
      Date.now() - 5_000,
    );
    const fresh = session(0);
    const before = store.loaderSessions.get(hashToken(fresh))?.lastSeenAt;
    await loader.heartbeat(fresh);
    expect(store.loaderSessions.get(hashToken(fresh))?.lastSeenAt).toEqual(before);
  });

  it('logout ends the session it was asked with; later requests see SESSION_ENDED', async () => {
    const token = session();
    await loader.logout(token);
    expect(store.loaderSessions.get(hashToken(token))?.endReason).toBe('logout');
    expect(await codeOf(loader.heartbeat(token))).toBe('SESSION_ENDED');
  });

  it('manifest before any release is published → NO_RELEASE', async () => {
    expect(await codeOf(loader.manifest(session(), 'generic', null))).toBe('NO_RELEASE');
  });

  it('manifest: a variant missing from the release, an nvidia card without sm or builders', async () => {
    await release({ nvidia: { files: [FILE(1)] } });
    const token = session();
    expect(await codeOf(loader.manifest(token, 'generic', null))).toBe('NO_RELEASE');
    const noSm = await loader.manifest(token, 'nvidia', null).catch((e: unknown) => e);
    expect((noSm as AppError).code).toBe('VALIDATION_ERROR');
    expect((noSm as AppError).details).toEqual({ sm: null, supported: [] });
  });

  it('a blob of the release missing from the store → NOT_FOUND; a start past the end → VALIDATION_ERROR', async () => {
    await release({ generic: { files: [FILE(1), FILE(2)] } });
    loader = createLoaderService({ repo, blobs: stubBlobs({ missing: [SHA(2)], zsize: 50 }) });
    const token = session();
    expect(await codeOf(loader.openBlob(token, SHA(2), 0))).toBe('NOT_FOUND');
    expect(await codeOf(loader.openBlob(token, SHA(1), 51))).toBe('VALIDATION_ERROR');
    expect((await loader.openBlob(token, SHA(1), 50)).zsize).toBe(50);
  });

  it('an Engine key downloads release files but no model', async () => {
    await release({ generic: { files: [FILE(1)] } });
    await repo.publishModel({ keyId: 'RW_v1', game: 'RW', ...FILE(9) }, true, now);
    const engine = session(0, { tier: 'ENGINE' });
    expect((await loader.openBlob(engine, SHA(1), 0)).zsize).toBe(100);
    expect(await codeOf(loader.openBlob(engine, SHA(9), 0))).toBe('NOT_FOUND');
  });

  it('putBlob: a body that is not zstd → VALIDATION_ERROR; any other failure is rethrown', async () => {
    const zstd = Object.assign(new Error('bad frame'), { code: 'ZSTD_ERROR_DATA' });
    loader = createLoaderService({ repo, blobs: stubBlobs({ put: () => Promise.reject(zstd) }) });
    expect(await codeOf(loader.putBlob(SHA(1), Readable.from([])))).toBe('VALIDATION_ERROR');
    const disk = new Error('disk full');
    loader = createLoaderService({ repo, blobs: stubBlobs({ put: () => Promise.reject(disk) }) });
    await expect(loader.putBlob(SHA(1), Readable.from([]))).rejects.toBe(disk);
  });

  it('retireModel: a current model stops being handed out; an unknown or retired one → NOT_FOUND', async () => {
    await loader.publishModel({ keyId: 'RW_v1', game: 'RW', ...FILE(3) }, true);
    await loader.retireModel('RW_v1');
    expect(await repo.currentModels()).toEqual([]);
    expect(await codeOf(loader.retireModel('RW_v1'))).toBe('NOT_FOUND');
    expect(await codeOf(loader.retireModel('nope'))).toBe('NOT_FOUND');
  });

  it('publishSelf: min_version above version → VALIDATION_ERROR', async () => {
    expect(
      await codeOf(
        loader.publishSelf({ version: '0.3', minVersion: '0.4', size: 1, sha256: SHA(4) }),
      ),
    ).toBe('VALIDATION_ERROR');
  });
});

describe('memory loader repository edges', () => {
  let store: MemoryStore;
  let repo: LoaderRepository;
  const now = new Date();

  beforeEach(() => {
    store = createMemoryStore();
    repo = createMemoryLoaderRepository(store);
  });

  it('touch and end leave an ended or unknown session alone', async () => {
    const license = seedLicense(store, { hwid: 'H-1', status: 'ACTIVE' });
    await repo.openSession({ tokenHash: 'h', licenseId: license.id, hwid: 'H-1', now });
    await repo.endSession('h', 'logout', now);
    const later = new Date(now.getTime() + 1000);
    await repo.touchSession('h', later);
    await repo.endSession('h', 'banned', later);
    expect(store.loaderSessions.get('h')).toMatchObject({ lastSeenAt: now, endReason: 'logout' });
    await repo.touchSession('nope', later);
    await repo.endSession('nope', 'logout', later);
    expect(store.loaderSessions.size).toBe(1);
  });

  it('releases, models and loader versions: nothing current at first, one current after each publish', async () => {
    expect(await repo.currentRelease()).toBeNull();
    expect(await repo.currentSelf()).toBeNull();
    for (const r of ['1', '2', '3'])
      await repo.publishRelease({ release: r, cuda: null, variants: {} }, now);
    expect(
      [...store.loaderReleases.values()].filter((r) => r.isCurrent).map((r) => r.release),
    ).toEqual(['3']);
    for (const v of ['0.2', '0.3', '0.4'])
      await repo.publishSelf({ version: v, minVersion: '0.2', size: 1, sha256: SHA(5) }, now);
    expect((await repo.currentSelf())?.version).toBe('0.4');
    await repo.publishModel({ keyId: 'RW_v1', game: 'RW', ...FILE(6) }, true, now);
    await repo.publishModel({ keyId: 'RW_v2', game: 'RW', ...FILE(7) }, false, now);
    expect((await repo.currentModels()).map((m) => m.keyId)).toEqual(['RW_v1', 'RW_v2']);
  });
});

describe('disk blob store edges', () => {
  const dir = mkdtempSync(join(tmpdir(), 'blob-edges-'));
  const blobs = createDiskBlobStore(dir);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('refuses anything that is not a sha256 before touching the disk', async () => {
    expect(() => blobs.openCompressed('../etc/passwd')).toThrow('not a sha256');
  });

  it('a directory where the blob should be is not a blob', async () => {
    mkdirSync(join(dir, SHA(8).slice(0, 2), `${SHA(8)}.zst`), { recursive: true });
    expect(await blobs.zsize(SHA(8))).toBeNull();
  });

  it('opening a missing blob fails the decompressed stream, not the process', async () => {
    const raw = blobs.openRaw(SHA(9));
    const error = await new Promise<unknown>((resolve) => raw.on('error', resolve));
    expect(String(error)).toMatch(/ENOENT/);
  });
});
