import { z } from 'zod';
import { LICENSE_KEY_PATTERN, READY_MODELS } from '../../shared/license-key.js';
import type { ReadyModel } from '../../shared/db/rows.js';

/** Wire shapes of the loader API (docs/product/loader-contract.md). */

export const Sha256 = z.string().regex(/^[0-9a-f]{64}$/, 'sha256: 64 lower-case hex');

/** Loader / release version: dot-separated numbers with an optional -suffix (0.2, 2026.12.09-1). */
export const Version = z
  .string()
  .max(40)
  .regex(/^\d+(\.\d+)*(-[A-Za-z0-9.]+)?$/, 'version: numbers separated by dots, e.g. 0.2');

export const HandshakeBody = z.object({
  license_key: z
    .string()
    .regex(LICENSE_KEY_PATTERN, 'Expected EN-XXXX-XXXX-XXXX or RE-XXXX-XXXX-XXXX'),
  hwid: z
    .string()
    .min(8)
    .max(128)
    .regex(/^[A-Za-z0-9:_-]+$/),
  loader_version: Version.optional(),
});

export const Variant = z.enum(['nvidia', 'generic']);
export type Variant = z.infer<typeof Variant>;

export const ManifestQuery = z
  .object({
    variant: Variant,
    sm: z
      .string()
      .regex(/^\d{2,3}$/, 'sm: compute capability without the dot, e.g. 86')
      .optional(),
  })
  .refine((q) => (q.variant === 'nvidia') === (q.sm !== undefined), {
    message: 'sm is required for variant=nvidia and not allowed for generic',
    path: ['sm'],
  });

export const KeyId = z.string().regex(/^[A-Za-z0-9_.-]{1,200}$/, 'key_id: letters, digits, _ . -');

export const KeysBody = z.object({ models: z.array(KeyId).min(1).max(16) });

/**
 * A relative path inside the program folder: `/`-separated, no `..`, no drive, no backslash.
 * The loader checks the same before it writes anything.
 */
export const FilePath = z
  .string()
  .min(1)
  .max(300)
  .refine(
    (p) =>
      !p.startsWith('/') &&
      !/[\\:*?"<>|\x00-\x1f]/.test(p) &&
      p.split('/').every((part) => part !== '' && part !== '.' && part !== '..'),
    'path: relative, `/`-separated, without `..`',
  );

const Size = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const FileEntry = z.object({
  path: FilePath,
  size: Size,
  zsize: Size,
  sha256: Sha256,
  kind: z.enum(['program', 'runtime', 'builder', 'model']).optional(),
});

const VariantBody = z.object({
  files: z.array(FileEntry).max(20_000),
  builders: z.record(z.string().regex(/^\d{2,3}$/), FileEntry).optional(),
});

export const ReleaseBody = z.object({
  release: Version,
  cuda: z
    .object({
      major: z.number().int().positive(),
      dll: z.string().regex(/^[A-Za-z0-9_.-]+\.dll$/),
      url: z.url(),
    })
    .nullable(),
  variants: z
    .object({ nvidia: VariantBody.optional(), generic: VariantBody.optional() })
    .refine((v) => v.nvidia !== undefined || v.generic !== undefined, 'at least one variant'),
});

export const ModelBody = z.object({
  key_id: KeyId,
  game: z.enum(READY_MODELS as unknown as [ReadyModel, ...ReadyModel[]]),
  path: FilePath,
  size: Size,
  zsize: Size,
  sha256: Sha256,
  /** Default: the game's other current models stop being handed out (one ready model per game). */
  retire_others: z.boolean().default(true),
});

export const SelfBody = z.object({
  version: Version,
  min_version: Version,
  size: Size,
  sha256: Sha256,
});
