import { describe, expect, it } from 'vitest';
import { writeBackup } from '../src/lib/backup';
import { readDeviceBackup } from '../src/lib/restoreArchive';
import { defaultData } from '../src/lib/model';

async function sample() {
  const chunks: Uint8Array[] = [];
  await writeBackup({ data: defaultData('en'), device: {} }, [{ id: 'a', blob: new Blob(['test']), addedAt: 123 }], { write: async chunk => { chunks.push(chunk.slice()); } });
  return new Blob(chunks.map(x => x.buffer as ArrayBuffer));
}
describe('device backup validation', () => {
  it('reads a valid archive and its attachment', async () => {
    const result = await readDeviceBackup(await sample());
    expect(result.files).toHaveLength(1);
    expect(result.files[0].id).toBe('a');
    expect(await result.files[0].blob.text()).toBe('test');
  });
  it('rejects a damaged archive', async () => {
    const bytes = new Uint8Array(await (await sample()).arrayBuffer());
    const needle = new TextEncoder().encode('test');
    const start = bytes.findIndex((v, i) => v === needle[0] && needle.every((x, j) => bytes[i + j] === x));
    expect(start).toBeGreaterThan(0);
    bytes[start] ^= 1;
    await expect(readDeviceBackup(new Blob([bytes]))).rejects.toThrow();
  });
  it('rejects a truncated archive', async () => {
    const blob = await sample();
    await expect(readDeviceBackup(blob.slice(0, blob.size - 5))).rejects.toThrow();
  });
});
