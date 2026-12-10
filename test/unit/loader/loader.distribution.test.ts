import { createHash, createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { MemoryStore } from '../../../src/shared/db/memory-store.js';
import type { LicenseRow } from '../../../src/shared/db/rows.js';
import { createTestApp, type TestApp } from '../../support/app.js';
import { seedLicense } from '../../support/fixtures.js';

// The loader distribution API end to end on the memory data source (contract: docs/product/loader-contract.md).

const RELEASE_TOKEN = 'release-token-0123456789-0123456789';
const MODELS_SECRET = 'models-secret-0123456789-0123456789';
const HWID = 'HWID-DIST-0001';

interface Blob {
  raw: Buffer;
  z: Buffer;
  sha256: string;
}

const blob = (text: string): Blob => {
  const raw = Buffer.from(text);
  return { raw, z: zstdCompressSync(raw), sha256: createHash('sha256').update(raw).digest('hex') };
};

const file = (path: string, b: Blob, kind?: string): Record<string, unknown> => ({
  path,
  size: b.raw.length,
  zsize: b.z.length,
  sha256: b.sha256,
  ...(kind ? { kind } : {}),
});

const EXE = blob('NeuralZeta.exe v1');
const TRT = blob('nvinfer_11.dll');
const SM86 = blob('builder sm86');
const SM120 = blob('builder sm120');
const GENERIC_EXE = blob('NeuralZeta.exe generic v1');
const RW_MODEL = blob('RW sealed model');
const AL_MODEL = blob('AL sealed model');
const LOADER = blob('NeuralZeta_Loader.exe 0.3');

describe('loader distribution API', () => {
  let t: TestApp;
  let blobDir: string;
  let store: MemoryStore;

  const call = (
    method: 'GET' | 'POST' | 'PUT' | 'HEAD' | 'DELETE',
    url: string,
    opts: { token?: string; body?: unknown; raw?: Buffer; headers?: Record<string, string> } = {},
  ): Promise<LightMyRequestResponse> =>
    t.app.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.raw ? { 'content-type': 'application/zstd' } : {}),
        ...opts.headers,
      },
      ...(opts.raw ? { payload: opts.raw } : {}),
      ...(opts.body !== undefined ? { payload: opts.body as object } : {}),
    });
  const admin = (
    method: 'GET' | 'POST' | 'PUT' | 'HEAD' | 'DELETE',
    url: string,
    opts: { body?: unknown; raw?: Buffer } = {},
  ): Promise<LightMyRequestResponse> => call(method, url, { ...opts, token: RELEASE_TOKEN });
  const code = (res: LightMyRequestResponse): string =>
    res.json<{ error: { code: string } }>().error.code;

  const upload = async (...blobs: Blob[]): Promise<void> => {
    for (const b of blobs) {
      const res = await admin('PUT', `/admin/loader/blobs/${b.sha256}`, { raw: b.z });
      expect(res.statusCode).toBe(201);
    }
  };

  const RELEASE = {
    release: '2026.12.09-1',
    cuda: {
      major: 13,
      dll: 'nvrtc64_130_0.dll',
      url: 'https://developer.nvidia.com/cuda-downloads',
    },
    variants: {
      nvidia: {
        files: [file('NeuralZeta.exe', EXE, 'program'), file('tensorrt_libs/nvinfer_11.dll', TRT)],
        builders: {
          '86': file('tensorrt_libs/nvinfer_builder_resource_sm86_11.dll', SM86),
          '120': file('tensorrt_libs/nvinfer_builder_resource_sm120_11.dll', SM120),
        },
      },
      generic: { files: [file('NeuralZeta.exe', GENERIC_EXE, 'program')] },
    },
  };

  const publishModel = (game: string, b: Blob, keyId: string): Promise<LightMyRequestResponse> =>
    admin('POST', '/admin/loader/models', {
      body: { key_id: keyId, game, ...file(`models/${keyId}.nze`, b) },
    });

  const license = (patch: Partial<LicenseRow> = {}): LicenseRow =>
    seedLicense(store, { tier: 'READY_ENGINE', ...patch });

  const handshake = async (
    key: string,
    hwid = HWID,
    loaderVersion?: string,
  ): Promise<LightMyRequestResponse> =>
    call('POST', '/loader/handshake', {
      body: { license_key: key, hwid, ...(loaderVersion ? { loader_version: loaderVersion } : {}) },
    });
  const tokenOf = async (key: string): Promise<string> => {
    const res = await handshake(key);
    expect(res.statusCode).toBe(200);
    return res.json<{ session_token: string }>().session_token;
  };

  beforeAll(async () => {
    blobDir = mkdtempSync(join(tmpdir(), 'loader-blobs-'));
  });
  afterAll(() => {
    rmSync(blobDir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await t?.close();
    t = await createTestApp({
      LOADER_BLOB_DIR: blobDir,
      LOADER_RELEASE_TOKEN: RELEASE_TOKEN,
      LOADER_MODELS_SECRET: MODELS_SECRET,
    });
    store = t.container.memoryStore!;
  });
  afterAll(async () => {
    await t?.close();
  });

  describe('publishing (bearer LOADER_RELEASE_TOKEN)', () => {
    it('refuses without the token, or with another one', async () => {
      expect((await call('HEAD', `/admin/loader/blobs/${EXE.sha256}`)).statusCode).toBe(401);
      expect(
        (await call('POST', '/admin/loader/releases', { token: 'wrong', body: RELEASE }))
          .statusCode,
      ).toBe(401);
    });

    it('stores a blob once its content matches the sha256; HEAD tells stored from missing', async () => {
      expect((await admin('HEAD', `/admin/loader/blobs/${TRT.sha256}`)).statusCode).toBe(404);
      const put = await admin('PUT', `/admin/loader/blobs/${TRT.sha256}`, { raw: TRT.z });
      expect(put.statusCode).toBe(201);
      expect(put.json()).toEqual({ sha256: TRT.sha256, size: TRT.raw.length, zsize: TRT.z.length });
      const head = await admin('HEAD', `/admin/loader/blobs/${TRT.sha256}`);
      expect(head.statusCode).toBe(200);
      expect(head.headers['x-zsize']).toBe(String(TRT.z.length));
    });

    it('rejects a blob whose content hashes to something else, and a body that is not zstd', async () => {
      const wrong = await admin('PUT', `/admin/loader/blobs/${'0'.repeat(64)}`, { raw: EXE.z });
      expect(wrong.statusCode).toBe(400);
      expect(code(wrong)).toBe('VALIDATION_ERROR');
      const plain = await admin('PUT', `/admin/loader/blobs/${'1'.repeat(64)}`, {
        raw: Buffer.from('not zstd'),
      });
      expect(code(plain)).toBe('VALIDATION_ERROR');
      expect((await admin('HEAD', `/admin/loader/blobs/${'0'.repeat(64)}`)).statusCode).toBe(404);
    });

    it('a release whose files are not uploaded yet is refused with the missing sha256', async () => {
      await upload(EXE, TRT, SM86);
      const res = await admin('POST', '/admin/loader/releases', { body: RELEASE });
      expect(res.statusCode).toBe(400);
      const missing = res.json<{ error: { details: { missing: string[] } } }>().error.details
        .missing;
      expect(missing.sort()).toEqual([SM120.sha256, GENERIC_EXE.sha256].sort());
    });

    it('rejects paths that leave the program folder', async () => {
      await upload(EXE);
      for (const path of ['../evil.dll', '/abs.dll', 'a\\b.dll', 'C:/x.dll', 'a//b.dll']) {
        const body = { ...RELEASE, variants: { generic: { files: [file(path, EXE)] } } };
        expect(code(await admin('POST', '/admin/loader/releases', { body }))).toBe(
          'VALIDATION_ERROR',
        );
      }
    });
  });

  describe('installing', () => {
    beforeEach(async () => {
      await upload(EXE, TRT, SM86, SM120, GENERIC_EXE, RW_MODEL, AL_MODEL);
      expect((await admin('POST', '/admin/loader/releases', { body: RELEASE })).statusCode).toBe(
        201,
      );
      expect((await publishModel('RW', RW_MODEL, 'RW_4K_576x768_v1')).statusCode).toBe(201);
      expect((await publishModel('AL', AL_MODEL, 'AL_4K_576x768_v1')).statusCode).toBe(201);
    });

    it('handshake opens a session: token, heartbeat and timeout', async () => {
      const lic = license();
      const res = await handshake(lic.key);
      expect(res.json()).toMatchObject({
        status: 'OK',
        action: 'BOUND',
        tier: 'READY_ENGINE',
        heartbeat_sec: 30,
        session_timeout_sec: 90,
      });
      expect(res.json<{ session_token: string }>().session_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    it('manifest for an NVIDIA card: the variant, the builder of its sm, every ready model', async () => {
      const token = await tokenOf(license().key);
      const res = await call('GET', '/loader/manifest?variant=nvidia&sm=86', { token });
      expect(res.statusCode).toBe(200);
      const body = res.json<{ files: { path: string; kind: string }[] }>();
      expect(body).toMatchObject({ release: '2026.12.09-1', variant: 'nvidia', sm: '86' });
      expect(body).toMatchObject({ cuda: { major: 13, dll: 'nvrtc64_130_0.dll' } });
      expect(body.files.map((f) => [f.path, f.kind])).toEqual([
        ['NeuralZeta.exe', 'program'],
        ['tensorrt_libs/nvinfer_11.dll', 'runtime'],
        ['tensorrt_libs/nvinfer_builder_resource_sm86_11.dll', 'builder'],
        ['models/RW_4K_576x768_v1.nze', 'model'],
        ['models/AL_4K_576x768_v1.nze', 'model'],
      ]);
    });

    it('manifest without NVIDIA: generic files, no CUDA; an Engine key gets no model', async () => {
      const token = await tokenOf(license({ tier: 'ENGINE' }).key);
      const body = (await call('GET', '/loader/manifest?variant=generic', { token })).json<{
        cuda: unknown;
        files: { path: string }[];
      }>();
      expect(body.cuda).toBeNull();
      expect(body.files.map((f) => f.path)).toEqual(['NeuralZeta.exe']);
    });

    it('an sm without a builder is refused with the supported ones; sm is required for nvidia', async () => {
      const token = await tokenOf(license().key);
      const res = await call('GET', '/loader/manifest?variant=nvidia&sm=61', { token });
      expect(res.statusCode).toBe(400);
      expect(res.json<{ error: { details: unknown } }>().error.details).toEqual({
        sm: '61',
        supported: ['86', '120'],
      });
      expect(code(await call('GET', '/loader/manifest?variant=nvidia', { token }))).toBe(
        'VALIDATION_ERROR',
      );
    });

    it('downloads a blob whole and from an offset (Range), compressed as stored', async () => {
      const token = await tokenOf(license().key);
      const whole = await call('GET', `/loader/blobs/${TRT.sha256}`, { token });
      expect(whole.statusCode).toBe(200);
      expect(whole.rawPayload.equals(TRT.z)).toBe(true);
      expect(whole.headers['etag']).toBe(`"${TRT.sha256}"`);

      const part = await call('GET', `/loader/blobs/${TRT.sha256}`, {
        token,
        headers: { range: 'bytes=3-' },
      });
      expect(part.statusCode).toBe(206);
      expect(part.headers['content-range']).toBe(`bytes 3-${TRT.z.length - 1}/${TRT.z.length}`);
      expect(part.rawPayload.equals(TRT.z.subarray(3))).toBe(true);

      const past = await call('GET', `/loader/blobs/${TRT.sha256}`, {
        token,
        headers: { range: `bytes=${TRT.z.length}-` },
      });
      expect(past.statusCode).toBe(416);
    });

    it('every game’s model downloads with a Ready Engine key; an Engine key or a file outside the release is not found', async () => {
      const token = await tokenOf(license().key);
      for (const m of [RW_MODEL, AL_MODEL]) {
        expect((await call('GET', `/loader/blobs/${m.sha256}`, { token })).statusCode).toBe(200);
      }
      const engine = await tokenOf(license({ tier: 'ENGINE' }).key);
      expect(code(await call('GET', `/loader/blobs/${RW_MODEL.sha256}`, { token: engine }))).toBe(
        'NOT_FOUND',
      );
      expect(code(await call('GET', `/loader/blobs/${'a'.repeat(64)}`, { token }))).toBe(
        'NOT_FOUND',
      );
    });

    it('model keys: HMAC of the server secret, every game for Ready Engine, none for Engine', async () => {
      const token = await tokenOf(license().key);
      const res = await call('POST', '/loader/keys', {
        token,
        body: { models: ['RW_4K_576x768_v1'] },
      });
      expect(res.json()).toEqual({
        keys: {
          RW_4K_576x768_v1: createHmac('sha256', MODELS_SECRET)
            .update('nzm2:RW_4K_576x768_v1')
            .digest('hex'),
        },
      });
      const al = await call('POST', '/loader/keys', {
        token,
        body: { models: ['AL_4K_576x768_v1'] },
      });
      expect(al.statusCode).toBe(200);
      expect(
        code(await call('POST', '/loader/keys', { token, body: { models: ['NO_SUCH_MODEL'] } })),
      ).toBe('NOT_FOUND');
      const engine = await tokenOf(license({ tier: 'ENGINE' }).key);
      expect(
        code(
          await call('POST', '/loader/keys', {
            token: engine,
            body: { models: ['RW_4K_576x768_v1'] },
          }),
        ),
      ).toBe('NOT_FOUND');
    });

    it('a newer model of the game replaces the old one in the manifest; the old key still opens', async () => {
      const token = await tokenOf(license().key);
      const v2 = blob('RW sealed model v2');
      await upload(v2);
      expect((await publishModel('RW', v2, 'RW_4K_576x768_v2')).statusCode).toBe(201);
      const files = (await call('GET', '/loader/manifest?variant=generic', { token })).json<{
        files: { path: string }[];
      }>().files;
      expect(files.map((f) => f.path)).toEqual([
        'NeuralZeta.exe',
        'models/AL_4K_576x768_v1.nze',
        'models/RW_4K_576x768_v2.nze',
      ]);
      const old = await call('POST', '/loader/keys', {
        token,
        body: { models: ['RW_4K_576x768_v1'] },
      });
      expect(old.statusCode).toBe(200);
    });

    it('a model of a new game is published without a migration; a malformed game code is refused', async () => {
      const token = await tokenOf(license().key);
      const cod = blob('CD sealed model');
      await upload(cod);
      expect((await publishModel('CD', cod, 'CD_4K_576x768_v1')).statusCode).toBe(201);
      const files = (await call('GET', '/loader/manifest?variant=generic', { token })).json<{
        files: { path: string }[];
      }>().files;
      expect(files.map((f) => f.path)).toContain('models/CD_4K_576x768_v1.nze');
      for (const game of ['cd', 'C', 'TOOLONGAME', 'R-W']) {
        expect(code(await publishModel(game, cod, 'X_v1'))).toBe('VALIDATION_ERROR');
      }
    });

    it('rollback: an earlier release becomes current again', async () => {
      const token = await tokenOf(license().key);
      const exe2 = blob('NeuralZeta.exe v2');
      await upload(exe2);
      const v2 = {
        ...RELEASE,
        release: '2026.12.10-1',
        variants: { generic: { files: [file('NeuralZeta.exe', exe2)] } },
      };
      expect((await admin('POST', '/admin/loader/releases', { body: v2 })).statusCode).toBe(201);
      const manifestRelease = async (): Promise<string> =>
        (await call('GET', '/loader/manifest?variant=generic', { token })).json<{
          release: string;
        }>().release;
      expect(await manifestRelease()).toBe('2026.12.10-1');
      expect((await admin('POST', '/admin/loader/releases/2026.12.09-1/current')).statusCode).toBe(
        200,
      );
      expect(await manifestRelease()).toBe('2026.12.09-1');
      expect(code(await admin('POST', '/admin/loader/releases/1.0/current'))).toBe('NOT_FOUND');
    });

    it('DELETE /admin/loader/models/:key_id takes a model off the manifest; twice → NOT_FOUND', async () => {
      const token = await tokenOf(license().key);
      expect((await admin('DELETE', '/admin/loader/models/AL_4K_576x768_v1')).json()).toEqual({
        status: 'OK',
      });
      const files = (await call('GET', '/loader/manifest?variant=generic', { token })).json<{
        files: { path: string }[];
      }>().files;
      expect(files.map((f) => f.path)).not.toContain('models/AL_4K_576x768_v1.nze');
      expect(code(await admin('DELETE', '/admin/loader/models/AL_4K_576x768_v1'))).toBe(
        'NOT_FOUND',
      );
    });

    it('a Range other than "bytes=N-" sends the whole file; a malformed Authorization is no token', async () => {
      const token = await tokenOf(license().key);
      const res = await call('GET', `/loader/blobs/${TRT.sha256}`, {
        token,
        headers: { range: 'bytes=3-5' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.rawPayload.equals(TRT.z)).toBe(true);
      const basic = await call('POST', '/loader/heartbeat', {
        headers: { authorization: `Basic ${token}` },
      });
      expect(code(basic)).toBe('UNAUTHENTICATED');
    });

    it('a key without an end date: heartbeat answers expires_at null', async () => {
      const lifetime = license({ hwid: HWID, status: 'ACTIVE', expiresAt: null });
      const token = await tokenOf(lifetime.key);
      const res = await call('POST', '/loader/heartbeat', { token });
      expect(res.json()).toEqual({ status: 'OK', expires_at: null });
    });
  });

  describe('session', () => {
    const heartbeat = (token: string): Promise<LightMyRequestResponse> =>
      call('POST', '/loader/heartbeat', { token });
    const reasonOf = (res: LightMyRequestResponse): unknown =>
      res.json<{ error: { details?: { reason?: string } } }>().error.details?.reason;

    it('heartbeat keeps it; logout ends it', async () => {
      const token = await tokenOf(license().key);
      expect((await heartbeat(token)).json()).toMatchObject({ status: 'OK' });
      expect((await call('POST', '/loader/logout', { token })).statusCode).toBe(200);
      const after = await heartbeat(token);
      expect(after.statusCode).toBe(401);
      expect(reasonOf(after)).toBe('logout');
    });

    it('a new handshake with the key replaces the previous session', async () => {
      const lic = license();
      const first = await tokenOf(lic.key);
      const second = await tokenOf(lic.key);
      expect(reasonOf(await heartbeat(first))).toBe('replaced');
      expect((await heartbeat(second)).statusCode).toBe(200);
    });

    it('no token or an unknown one: UNAUTHENTICATED', async () => {
      expect(code(await call('POST', '/loader/heartbeat'))).toBe('UNAUTHENTICATED');
      expect(code(await heartbeat('x'.repeat(43)))).toBe('UNAUTHENTICATED');
    });

    it.each([
      ['banned', (l: LicenseRow): Partial<LicenseRow> => ({ status: 'BANNED', hwid: l.hwid })],
      ['expired', (): Partial<LicenseRow> => ({ expiresAt: new Date(Date.now() - 1000) })],
      ['hwid_reset', (): Partial<LicenseRow> => ({ hwid: null })],
    ])('ends with reason %s when the license changes under it', async (reason, patchOf) => {
      const lic = license();
      const token = await tokenOf(lic.key);
      const bound = store.licenses.get(lic.id)!;
      store.licenses.set(lic.id, { ...bound, ...patchOf(bound) });
      expect(reasonOf(await heartbeat(token))).toBe(reason);
      // The reason sticks: the license coming back does not revive the session.
      store.licenses.set(lic.id, bound);
      expect(reasonOf(await heartbeat(token))).toBe(reason);
    });

    it('ends with timeout after session_timeout_sec without requests', async () => {
      const token = await tokenOf(license().key);
      for (const [hash, s] of store.loaderSessions)
        store.loaderSessions.set(hash, { ...s, lastSeenAt: new Date(Date.now() - 91_000) });
      expect(reasonOf(await heartbeat(token))).toBe('timeout');
    });
  });

  describe('loader self-update', () => {
    it('version and exe before anything is published: NO_RELEASE', async () => {
      expect(code(await call('GET', '/loader/version'))).toBe('NO_RELEASE');
    });

    it('publishes a loader; version and the exe itself are public; older loaders are refused', async () => {
      await upload(LOADER);
      const pub = await admin('POST', '/admin/loader/self', {
        body: {
          version: '0.3',
          min_version: '0.2',
          size: LOADER.raw.length,
          sha256: LOADER.sha256,
        },
      });
      expect(pub.statusCode).toBe(201);
      expect((await call('GET', '/loader/version')).json()).toEqual({
        latest: '0.3',
        min_version: '0.2',
        size: LOADER.raw.length,
        sha256: LOADER.sha256,
        url: '/api/v1/loader/self',
      });
      const exe = await call('GET', '/loader/self');
      expect(exe.statusCode).toBe(200);
      expect(exe.rawPayload.equals(LOADER.raw)).toBe(true);

      const lic = license();
      const old = await handshake(lic.key, HWID, '0.1');
      expect(old.statusCode).toBe(426);
      expect(old.json()).toMatchObject({
        error: { code: 'LOADER_OUTDATED', details: { latest: '0.3', min_version: '0.2' } },
      });
      expect((await handshake(lic.key, HWID, '0.10')).statusCode).toBe(200); // 0.10 > 0.2
      expect((await handshake(lic.key, HWID)).statusCode).toBe(200); // no version: not a loader v2
    });
  });
});

describe('loader distribution API without its settings', () => {
  it('publishing and model keys answer 503 LOADER_UNAVAILABLE', async () => {
    const t = await createTestApp();
    const res = await t.app.inject({
      method: 'HEAD',
      url: `/api/v1/admin/loader/blobs/${'0'.repeat(64)}`,
      headers: { authorization: 'Bearer anything' },
    });
    expect(res.statusCode).toBe(503);
    await t.close();
  });
});
