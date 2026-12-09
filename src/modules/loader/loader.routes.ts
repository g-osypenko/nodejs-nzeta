import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { Readable } from 'node:stream';
import { z } from 'zod';
import type { RateLimit } from '../../shared/rate-limit.js';
import {
  HandshakeBody,
  KeyId,
  KeysBody,
  ManifestQuery,
  ModelBody,
  ReleaseBody,
  SelfBody,
  Sha256,
  Version,
} from './loader.schemas.js';
import type { LoaderService } from './loader.service.js';

/** A key typed by hand is retried; a script guessing keys is not (per address). */
const HANDSHAKES: RateLimit = { max: 30, windowMs: 10 * 60_000, by: 'ip' };

const ShaParam = z.object({ sha256: Sha256 });

function bearer(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

/** `Range: bytes=N-` (the only form the loader sends): N, or 0 without a usable header. */
function rangeStart(request: FastifyRequest): number | null {
  const header = request.headers.range;
  if (typeof header !== 'string') return null;
  const match = /^bytes=(\d+)-$/.exec(header.trim());
  return match ? Number(match[1]) : null;
}

const sendFile = (reply: FastifyReply, body: Readable): FastifyReply =>
  reply.header('content-type', 'application/octet-stream').send(body);

/** What the loader and the program call (docs/product/loader-contract.md). */
export function loaderRoutes(loader: LoaderService): FastifyPluginAsync {
  return async (app) => {
    app.post('/loader/handshake', { config: { rateLimit: HANDSHAKES } }, async (request) => {
      const body = HandshakeBody.parse(request.body);
      const result = await loader.handshake(body.license_key, body.hwid, body.loader_version);
      return {
        status: 'OK',
        action: result.action,
        tier: result.tier,
        model: result.model,
        expires_at: result.expiresAt?.toISOString() ?? null,
        session_token: result.sessionToken,
        heartbeat_sec: result.heartbeatSec,
        session_timeout_sec: result.sessionTimeoutSec,
      };
    });

    app.post('/loader/heartbeat', async (request) => {
      const { expiresAt } = await loader.heartbeat(bearer(request));
      return { status: 'OK', expires_at: expiresAt?.toISOString() ?? null };
    });

    app.post('/loader/logout', async (request) => {
      await loader.logout(bearer(request));
      return { status: 'OK' };
    });

    app.get('/loader/version', async () => {
      const self = await loader.version();
      return {
        latest: self.version,
        min_version: self.minVersion,
        size: self.size,
        sha256: self.sha256,
        url: '/api/v1/loader/self',
      };
    });

    app.get('/loader/self', async (_request, reply) => {
      const { self, body } = await loader.openSelf();
      return sendFile(
        reply
          .header('content-length', String(self.size))
          .header('content-disposition', 'attachment; filename="NeuralZeta_Loader.exe"')
          .header('etag', `"${self.sha256}"`),
        body,
      );
    });

    app.get('/loader/manifest', async (request) => {
      const query = ManifestQuery.parse(request.query);
      const result = await loader.manifest(bearer(request), query.variant, query.sm ?? null);
      return {
        release: result.release,
        variant: result.variant,
        sm: result.sm,
        cuda: result.cuda,
        files: result.files.map((f) => ({
          path: f.path,
          size: f.size,
          zsize: f.zsize,
          sha256: f.sha256,
          kind: f.kind,
        })),
      };
    });

    app.get('/loader/blobs/:sha256', async (request, reply) => {
      const { sha256 } = ShaParam.parse(request.params);
      const start = rangeStart(request);
      const { zsize, body } = await loader.openBlob(bearer(request), sha256, start ?? 0);
      void reply
        .header('etag', `"${sha256}"`)
        .header('cache-control', 'private, max-age=31536000, immutable')
        .header('accept-ranges', 'bytes');
      if (start !== null && start > 0) {
        if (start >= zsize) {
          body.destroy();
          return reply.status(416).header('content-range', `bytes */${zsize}`).send();
        }
        void reply
          .status(206)
          .header('content-range', `bytes ${start}-${zsize - 1}/${zsize}`)
          .header('content-length', String(zsize - start));
      } else {
        void reply.header('content-length', String(zsize));
      }
      return sendFile(reply, body);
    });

    app.post('/loader/keys', async (request) => {
      const { models } = KeysBody.parse(request.body);
      return { keys: await loader.modelKeys(bearer(request), models) };
    });
  };
}

/** The owner's publishing scripts (bearer LOADER_RELEASE_TOKEN), contract §11. */
export function loaderAdminRoutes(loader: LoaderService): FastifyPluginAsync {
  return async (app) => {
    // Uploads are streamed to disk as they come: no body limit, no buffering.
    app.addContentTypeParser(
      ['application/zstd', 'application/octet-stream'],
      (_request, payload, done) => done(null, payload),
    );
    app.addHook('onRequest', async (request) => loader.assertPublisher(bearer(request)));

    app.head('/admin/loader/blobs/:sha256', async (request, reply) => {
      const { sha256 } = ShaParam.parse(request.params);
      const zsize = await loader.blobZsize(sha256);
      // x-zsize: the publishing script needs it for the manifest without uploading the file again
      if (zsize === null) return reply.status(404).send();
      return reply.status(200).header('x-zsize', String(zsize)).send();
    });

    app.put('/admin/loader/blobs/:sha256', async (request, reply) => {
      const { sha256 } = ShaParam.parse(request.params);
      const stored = await loader.putBlob(sha256, request.body as Readable);
      return reply.status(201).send({ sha256, size: stored.size, zsize: stored.zsize });
    });

    app.post('/admin/loader/releases', async (request, reply) => {
      const body = ReleaseBody.parse(request.body);
      const release = await loader.publishRelease(body);
      return reply.status(201).send({ release: release.release, current: release.isCurrent });
    });

    app.post('/admin/loader/releases/:release/current', async (request) => {
      const { release } = z.object({ release: Version }).parse(request.params);
      await loader.setCurrentRelease(release);
      return { status: 'OK', release };
    });

    app.post('/admin/loader/models', async (request, reply) => {
      const body = ModelBody.parse(request.body);
      const model = await loader.publishModel(
        {
          keyId: body.key_id,
          game: body.game,
          path: body.path,
          size: body.size,
          zsize: body.zsize,
          sha256: body.sha256,
        },
        body.retire_others,
      );
      return reply.status(201).send({ key_id: model.keyId, game: model.game });
    });

    app.delete('/admin/loader/models/:key_id', async (request) => {
      const { key_id: keyId } = z.object({ key_id: KeyId }).parse(request.params);
      await loader.retireModel(keyId);
      return { status: 'OK' };
    });

    app.post('/admin/loader/self', async (request, reply) => {
      const body = SelfBody.parse(request.body);
      const self = await loader.publishSelf({
        version: body.version,
        minVersion: body.min_version,
        size: body.size,
        sha256: body.sha256,
      });
      return reply.status(201).send({ version: self.version, min_version: self.minVersion });
    });
  };
}
