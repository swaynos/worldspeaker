import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

export type SessionProvenance = 'unknown' | 'private' | 'unavailable';

/**
 * Durable negative provenance, not a session migration or declassification API.
 * The caller supplies an existing dedicated 0700 service-owned directory.
 * Missing records never assert that a pre-existing host session is clean.
 */
export class SessionProvenanceStore {
  private constructor(private readonly directory: string, private readonly device: bigint,
    private readonly inode: bigint) {}

  static async open(directory: string): Promise<SessionProvenanceStore> {
    if (!isAbsolute(directory) || await realpath(directory) !== directory)
      throw new Error('session provenance directory unavailable');
    const stat = await lstat(directory, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o777n) !== 0o700n ||
        typeof process.getuid !== 'function' || stat.uid !== BigInt(process.getuid()))
      throw new Error('session provenance directory unavailable');
    return new SessionProvenanceStore(directory, stat.dev, stat.ino);
  }

  private key(session: string): string {
    if (typeof session !== 'string' || session.length < 1 || Buffer.byteLength(session) > 4096)
      throw new Error('invalid session provenance key');
    return createHash('sha256').update('worldspeaker-session-provenance-v1\0').update(session).digest('hex');
  }

  private async checkDirectory(): Promise<void> {
    const stat = await lstat(this.directory, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.dev !== this.device || stat.ino !== this.inode ||
        (stat.mode & 0o777n) !== 0o700n || stat.uid !== BigInt(process.getuid!()) ||
        await realpath(this.directory) !== this.directory)
      throw new Error('session provenance directory changed');
  }

  async inspect(session: string): Promise<SessionProvenance> {
    try {
      const key = this.key(session);
      await this.checkDirectory();
      let file;
      try {
        file = await open(join(this.directory, key), constants.O_RDONLY | constants.O_NOFOLLOW);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'unknown';
        return 'unavailable';
      }
      try {
        const stat = await file.stat();
        const expected = `worldspeaker-private-session-v1 ${key}\n`;
        if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o777) !== 0o600 ||
            stat.uid !== process.getuid!() || stat.size !== Buffer.byteLength(expected)) return 'unavailable';
        const bytes = Buffer.alloc(Buffer.byteLength(expected) + 1);
        const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
        await this.checkDirectory();
        return bytesRead === Buffer.byteLength(expected) &&
          bytes.subarray(0, bytesRead).toString('utf8') === expected ? 'private' : 'unavailable';
      } finally { await file.close(); }
    } catch { return 'unavailable'; }
  }

  /** Must finish before any private context is exposed to a host capable of persistence. */
  async markPrivate(session: string): Promise<void> {
    const key = this.key(session);
    await this.checkDirectory();
    const path = join(this.directory, key);
    let file;
    try {
      file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
        constants.O_NOFOLLOW, 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || await this.inspect(session) !== 'private')
        throw new Error('session provenance write unavailable');
      // Re-sync an existing marker too: another writer may not yet have synced it.
      file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    }
    try {
      if ((await file.stat()).size === 0)
        await file.writeFile(`worldspeaker-private-session-v1 ${key}\n`);
      await file.sync();
    } finally { await file.close(); }
    const directory = await open(this.directory, constants.O_RDONLY | constants.O_NOFOLLOW);
    try { await directory.sync(); } finally { await directory.close(); }
    if (await this.inspect(session) !== 'private') throw new Error('session provenance write unavailable');
  }

  /** No trusted clean-session issuance exists yet. Neither absence nor restart grants permission. */
  async permitsPublication(session: string): Promise<boolean> {
    await this.inspect(session);
    return false;
  }
}
