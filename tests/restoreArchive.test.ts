import { describe, expect, it } from 'vitest';
import { writeBackup } from '../src/lib/backup';
import { readDeviceBackup } from '../src/lib/restoreArchive';
import { defaultData, newNote, newTask } from '../src/lib/model';
import { planRestore } from '../src/lib/restorePlan';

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
  it('reads an attachment larger than the previous 128 MB limit', async () => {
    const size = 129 * 1024 * 1024;
    const chunk = new Uint8Array(1024 * 1024);
    chunk[0] = 42;
    const source = new Blob(Array.from({ length: 129 }, () => chunk));
    const parts: BlobPart[] = [];
    await writeBackup({ data: defaultData('en'), device: {} }, [{ id: 'large', blob: source, addedAt: 1 }], { write: async bytes => { parts.push(bytes.slice().buffer as ArrayBuffer); } });
    const result = await readDeviceBackup(new Blob(parts));
    expect(result.files[0].blob.size).toBe(size);
    expect(new Uint8Array(await result.files[0].blob.slice(0, 1).arrayBuffer())[0]).toBe(42);
  }, 30000);
  it('moves an archive with shared binary attachments to independent destination data without changing it', async () => {
    const source = defaultData('en');
    const listId = Object.keys(source.lists)[0];
    const payload = new Uint8Array([0, 255, 17, 128, 42]);
    const attachment = { id: 'photo', name: 'photo.bin', type: 'application/octet-stream', size: payload.length, addedAt: 1 };
    source.tasks.t = newTask({ id: 't', title: 'Source task', listId, attachments: [attachment] });
    source.notes.n = newNote({ id: 'n', title: 'Source note', attachments: [attachment] });
    const parts: BlobPart[] = [];
    await writeBackup({ data: source, device: {} }, [{ id: 'photo', blob: new Blob([payload]), addedAt: 1 }], { write: async bytes => { parts.push(bytes.slice().buffer as ArrayBuffer); } });
    const archive = await readDeviceBackup(new Blob(parts));
    const destination = defaultData('en');
    const before = JSON.stringify(destination);
    let id = 0;
    const result = planRestore(destination, archive.data, archive.files, 100, () => `restored${++id}`);
    expect(JSON.stringify(destination)).toBe(before);
    const task = result.changes.find(row => row.collection === 'tasks')!.record;
    const note = result.changes.find(row => row.collection === 'notes')!.record;
    expect(task.title).toBe('Source task');
    expect(note.attachments[0].id).toBe(task.attachments[0].id);
    expect(new Uint8Array(await result.files[0].blob.arrayBuffer())).toEqual(payload);
  });
});
