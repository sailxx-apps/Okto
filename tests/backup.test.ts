import { describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { writeBackup } from '../src/lib/backup';

describe('device backup', () => {
  it('round-trips the snapshot and attachment bytes across multiple chunks', async () => {
    const bytes = new Uint8Array(300_000).map((_, i) => i % 251);
    const chunks: Uint8Array[] = [];
    await writeBackup({ data: { tasks: [{ id: 'one' }] } }, [{ id: 'safe/id', blob: new Blob([bytes], { type: 'text/plain' }), addedAt: 123 }], { write: async chunk => { chunks.push(chunk.slice()); } });
    const size = chunks.reduce((n, c) => n + c.length, 0);
    const zip = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { zip.set(chunk, offset); offset += chunk.length; }
    const files = unzipSync(zip);
    expect(JSON.parse(strFromU8(files['data.json']))).toEqual({ data: { tasks: [{ id: 'one' }] } });
    expect(JSON.parse(strFromU8(files['manifest.json'])).files[0]).toMatchObject({ id: 'safe/id', path: 'files/0', addedAt: 123 });
    expect(files['files/0']).toEqual(bytes);
  });

  it('reports an output failure', async () => {
    await expect(writeBackup({}, [], { write: async () => { throw new Error('disk full'); } })).rejects.toThrow('disk full');
  });
});
