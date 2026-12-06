import { beforeEach, describe, expect, it } from 'vitest';
import { createMemoryAuthRepository } from '../../../src/modules/auth/auth.repository.memory.js';
import { createAuthService, type AuthService } from '../../../src/modules/auth/auth.service.js';
import { createMemoryStore, type MemoryStore } from '../../../src/shared/db/memory-store.js';
import { AppError } from '../../../src/shared/errors.js';
import { asUser, runAs } from '../../support/fixtures.js';

const creds = { email: 'alice@test.local', password: 'alice-password' };
const T0 = new Date('2026-11-09T12:00:00.000Z');
const TTL_MS = 2 * 3_600_000;

async function codeOf(p: Promise<unknown>): Promise<string | null> {
  return p.then(
    () => null,
    (e: unknown) => (e instanceof AppError ? e.code : `non-AppError: ${String(e)}`),
  );
}

describe('auth.service', () => {
  let store: MemoryStore;
  let auth: AuthService;
  // The service reads time only through `now` (deps), so tests move the clock by data, not by
  // waiting or faking globals; scrypt's real duration cannot shift any expected value.
  let clock: Date;

  beforeEach(() => {
    store = createMemoryStore();
    clock = T0;
    auth = createAuthService({
      repo: createMemoryAuthRepository(store),
      sessionTtlHours: 2,
      now: () => clock,
    });
  });

  it('register stores a USER with a scrypt hash, never the plain password', async () => {
    const user = await auth.register(creds);
    expect(user).toMatchObject({ email: creds.email, role: 'USER' });
    expect(user.passwordHash).toMatch(/^scrypt\$/);
    expect(user.passwordHash).not.toContain(creds.password);
  });

  it('register with a taken email → EMAIL_TAKEN, no second user', async () => {
    await auth.register(creds);
    expect(await codeOf(auth.register({ ...creds, password: 'other-password' }))).toBe(
      'EMAIL_TAKEN',
    );
    expect(store.users.size).toBe(1);
  });

  it('login returns an opaque token; only its sha256 is stored; expiry = now + TTL', async () => {
    const user = await auth.register(creds);
    const { token, expiresAt } = await auth.login(creds);

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 random bytes, base64url
    const [session] = [...store.sessions.values()];
    expect(session?.userId).toBe(user.id);
    expect(session?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(session?.tokenHash).not.toBe(token);
    expect(expiresAt).toEqual(new Date(T0.getTime() + TTL_MS));
    expect(session?.expiresAt).toEqual(expiresAt);
  });

  it('login: unknown email and wrong password give the SAME error (no user enumeration)', async () => {
    await auth.register(creds);
    expect(await codeOf(auth.login({ ...creds, password: 'wrong-password' }))).toBe(
      'INVALID_CREDENTIALS',
    );
    expect(await codeOf(auth.login({ ...creds, email: 'bob@test.local' }))).toBe(
      'INVALID_CREDENTIALS',
    );
    expect(store.sessions.size).toBe(0);
  });

  it('authenticate resolves a live token to the user; unknown/expired → null', async () => {
    const user = await auth.register(creds);
    const { token } = await auth.login(creds);
    expect(await auth.authenticate(token)).toEqual(asUser(user));
    expect(await auth.authenticate('not-a-token')).toBeNull();

    clock = new Date(T0.getTime() + TTL_MS + 1);
    expect(await auth.authenticate(token)).toBeNull();
  });

  it('authenticate: session at exactly its expiry instant is already dead (boundary)', async () => {
    await auth.register(creds);
    const { token } = await auth.login(creds);
    clock = new Date(T0.getTime() + TTL_MS - 1);
    expect(await auth.authenticate(token)).not.toBeNull();
    clock = new Date(T0.getTime() + TTL_MS);
    expect(await auth.authenticate(token)).toBeNull();
  });

  it('logout requires a user and deletes only that session', async () => {
    const user = await auth.register(creds);
    const a = await auth.login(creds);
    const b = await auth.login(creds);

    expect(await codeOf(runAs(null, () => auth.logout(a.token)))).toBe('UNAUTHENTICATED');
    await runAs(asUser(user), () => auth.logout(a.token));

    expect(await auth.authenticate(a.token)).toBeNull();
    expect(await auth.authenticate(b.token)).not.toBeNull();
  });

  it('me returns the current user; NOT_FOUND if the account vanished; 401 when anonymous', async () => {
    const user = await auth.register(creds);
    expect(await runAs(asUser(user), () => auth.me())).toEqual(user);
    expect(await codeOf(runAs(null, () => auth.me()))).toBe('UNAUTHENTICATED');
    store.users.delete(user.id);
    expect(await codeOf(runAs(asUser(user), () => auth.me()))).toBe('NOT_FOUND');
  });

  it('ensureAdmin is idempotent and never changes an existing account', async () => {
    await auth.ensureAdmin('root@test.local', 'root-password');
    await auth.ensureAdmin('root@test.local', 'another-password');
    const admins = [...store.users.values()];
    expect(admins).toHaveLength(1);
    expect(admins[0]?.role).toBe('ADMIN');
    await expect(
      auth.login({ email: 'root@test.local', password: 'root-password' }),
    ).resolves.toBeTruthy();
  });
});
