import { afterEach, describe, expect, it, vi } from 'vitest';

const call = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/android', () => ({ androidCall: call, isBundledAndroid: true }));
vi.mock('../src/lib/store.svelte', () => ({ store: {} }));
import { downloadDriveCopy } from '../src/lib/autoBackup';

describe('Drive backup download', () => {
  afterEach(() => { vi.unstubAllGlobals(); call.mockReset(); });
  it('returns a complete small archive and closes the native download', async () => {
    const data = new Uint8Array(22).fill(42);
    call.mockImplementation(async ({ type }: { type: string }) => {
      if (type === 'driveDownloadStart') return data.length;
      if (type === 'driveDownloadChunk') return call.mock.calls.filter(([m]) => m.type === type).length === 1 ? btoa(String.fromCharCode(...data)) : '';
    });
    const result = await downloadDriveCopy('test');
    expect(new Uint8Array(await result.file.arrayBuffer())).toEqual(data);
    expect(call.mock.calls.at(-1)?.[0].type).toBe('driveDownloadClose');
  });
  it('aborts and removes the temporary file when a large download is incomplete', async () => {
    const abort = vi.fn(async () => {}), removeEntry = vi.fn(async () => {});
    const writable = { write: vi.fn(async () => {}), abort };
    const directory = { getFileHandle: vi.fn(async () => ({ createWritable: async () => writable })), removeEntry };
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => directory } });
    call.mockImplementation(async ({ type }: { type: string }) => type === 'driveDownloadStart' ? 161 * 1024 * 1024 : type === 'driveDownloadChunk' ? '' : undefined);
    await expect(downloadDriveCopy('test')).rejects.toThrow('Incomplete download');
    expect(abort).toHaveBeenCalledOnce();
    expect(removeEntry).toHaveBeenCalledOnce();
    expect(call.mock.calls.at(-1)?.[0].type).toBe('driveDownloadClose');
  });
});
