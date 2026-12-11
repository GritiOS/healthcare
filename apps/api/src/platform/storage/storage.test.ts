import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FileStorage, LocalDiskDriver } from './storage';

describe('FileStorage (local disk)', () => {
  const dirs: string[] = [];
  afterAll(async () => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));

  it('encrypts at rest, round-trips and refuses overwrites and unsafe keys', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hms-files-'));
    dirs.push(dir);
    const storage = new FileStorage(new LocalDiskDriver(dir), Buffer.alloc(32, 3));
    const plain = Buffer.from('%PDF-1.7 confidential patient letter');
    await storage.put('t1/p1/doc-1', plain);
    const raw = await readFile(join(dir, 't1/p1/doc-1'));
    expect(raw.includes(Buffer.from('confidential'))).toBe(false);
    expect((await storage.get('t1/p1/doc-1')).equals(plain)).toBe(true);
    await expect(storage.put('t1/p1/doc-1', plain)).rejects.toThrow();
    await expect(storage.put('../escape', plain)).rejects.toThrow(/Invalid storage key/);
    await expect(storage.put('/abs', plain)).rejects.toThrow(/Invalid storage key/);
    const other = new FileStorage(new LocalDiskDriver(dir), Buffer.alloc(32, 4));
    await expect(other.get('t1/p1/doc-1')).rejects.toThrow();
  });
});
