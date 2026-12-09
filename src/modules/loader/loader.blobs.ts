import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, type ReadStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Writable, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createZstdDecompress } from 'node:zlib';

/**
 * Files of the loader on disk, addressed by the sha256 of their content: one copy per content,
 * whatever release or model lists it. Stored as sent: zstd-compressed (<dir>/<aa>/<sha256>.zst).
 */
export interface BlobStore {
  /** Size of the stored (compressed) blob; `null` = not stored. */
  zsize(sha256: string): Promise<number | null>;
  /** The compressed bytes from `start` (Range: bytes=start-). */
  openCompressed(sha256: string, start?: number): ReadStream;
  /** The original bytes (decompressed on the fly). */
  openRaw(sha256: string): Readable;
  /**
   * Stores a compressed upload once its decompressed content hashes to `sha256`.
   * @returns the original (decompressed) size
   * @throws BlobMismatchError when it does not (nothing is stored)
   */
  put(sha256: string, compressed: Readable): Promise<{ size: number; zsize: number }>;
}

export class BlobMismatchError extends Error {
  constructor(
    readonly expected: string,
    readonly actual: string,
  ) {
    super(`blob content hashes to ${actual}, not ${expected}`);
    this.name = 'BlobMismatchError';
  }
}

export const SHA256_PATTERN = /^[0-9a-f]{64}$/;

export function createDiskBlobStore(dir: string): BlobStore {
  const pathOf = (sha256: string): string => {
    // Callers validate; this guard keeps any other string out of the file system.
    if (!SHA256_PATTERN.test(sha256)) throw new Error(`not a sha256: ${sha256}`);
    return join(dir, sha256.slice(0, 2), `${sha256}.zst`);
  };

  return {
    async zsize(sha256): Promise<number | null> {
      try {
        const info = await stat(pathOf(sha256));
        return info.isFile() ? info.size : null;
      } catch {
        return null;
      }
    },

    openCompressed(sha256, start = 0): ReadStream {
      return createReadStream(pathOf(sha256), { start });
    },

    openRaw(sha256): Readable {
      const raw = createZstdDecompress();
      createReadStream(pathOf(sha256))
        .on('error', (e) => raw.destroy(e))
        .pipe(raw);
      return raw;
    },

    async put(sha256, compressed): Promise<{ size: number; zsize: number }> {
      const target = pathOf(sha256);
      await mkdir(join(dir, sha256.slice(0, 2)), { recursive: true });
      const tmp = `${target}.${randomUUID()}.part`;
      try {
        // Two simple passes (publishing is rare): the upload to a temporary file, then its
        // decompressed content into the hash. Only a matching file takes the blob's name.
        await pipeline(compressed, createWriteStream(tmp));
        const hash = createHash('sha256');
        let size = 0;
        await pipeline(
          createReadStream(tmp),
          createZstdDecompress(),
          new Writable({
            write(chunk: Buffer, _enc, done): void {
              size += chunk.length;
              hash.update(chunk);
              done();
            },
          }),
        );
        const actual = hash.digest('hex');
        if (actual !== sha256) throw new BlobMismatchError(sha256, actual);
        const zsize = (await stat(tmp)).size;
        await rename(tmp, target);
        return { size, zsize };
      } catch (error) {
        await rm(tmp, { force: true });
        throw error;
      }
    },
  };
}
