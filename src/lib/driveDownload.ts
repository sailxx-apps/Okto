type AndroidCall = <T>(message: { type: string; [key: string]: unknown }) => Promise<T>;

export async function downloadDriveCopyWith(id: string, androidCall: AndroidCall): Promise<{ file: Blob; cleanup: () => Promise<void> }> {
  const expected = await androidCall<number>({ type: 'driveDownloadStart', id });
  if (!Number.isSafeInteger(expected) || expected < 22 || expected > 1024 * 1024 * 1024) { await androidCall({ type: 'driveDownloadClose' }); throw new Error('Backup too large'); }
  const chunks: BlobPart[] = [];
  let directory: FileSystemDirectoryHandle | undefined;
  let writable: FileSystemWritableFileStream | undefined;
  const name = `okto-restore-${crypto.randomUUID()}.tmp`;
  const cleanup = async () => { if (directory) await directory.removeEntry(name).catch(() => {}); };
  let total = 0;
  try {
    if (expected > 160 * 1024 * 1024) {
      if (!navigator.storage?.getDirectory) throw new Error('Large backup storage is unavailable');
      directory = await navigator.storage.getDirectory();
      writable = await (await directory.getFileHandle(name, { create: true })).createWritable();
    }
    while (true) {
      const encoded = await androidCall<string>({ type: 'driveDownloadChunk' });
      if (!encoded) break;
      const binary = atob(encoded), bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      total += bytes.length;
      if (total > expected) throw new Error('Invalid download');
      if (writable) await writable.write(bytes.buffer as ArrayBuffer);
      else chunks.push(bytes.buffer as ArrayBuffer);
    }
    if (total !== expected) throw new Error('Incomplete download');
    if (writable && directory) {
      await writable.close(); writable = undefined;
      const file = await (await directory.getFileHandle(name)).getFile();
      if (file.size !== expected) throw new Error('Incomplete temporary file');
      return { file, cleanup };
    }
    return { file: new Blob(chunks, { type: 'application/zip' }), cleanup };
  } catch (error) {
    await writable?.abort().catch(() => {});
    await cleanup();
    throw error;
  } finally { await androidCall({ type: 'driveDownloadClose' }).catch(() => {}); }
}
