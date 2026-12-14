import { Zip, ZipPassThrough, strToU8 } from 'fflate';
import { allFiles } from './files';
import { androidCall, isBundledAndroid } from './android';

type LocalFile = { id: string; blob: Blob; addedAt: number };
type Sink = { write: (chunk: Uint8Array) => Promise<void> };

/** Streams ZIP data in small pieces, including every local file, without reading credentials. */
export async function writeBackup(snapshot: unknown, files: LocalFile[], sink: Sink, createdAt = new Date().toISOString()) {
  let pending = Promise.resolve();
  let error: Error | null = null;
  const zip = new Zip((err, chunk) => {
    if (err) { error = err; return; }
    if (chunk.length) pending = pending.then(() => sink.write(chunk));
  });
  const flush = async () => { await pending; if (error) throw error; };
  const put = async (name: string, value: Uint8Array) => {
    const entry = new ZipPassThrough(name);
    entry.mtime = new Date(1980, 0, 1);
    zip.add(entry);
    entry.push(value, true);
    await flush();
  };
  await put('data.json', strToU8(JSON.stringify(snapshot)));
  await put('manifest.json', strToU8(JSON.stringify({ format: 'okto-device-backup-v1', createdAt, files: files.map((f, index) => ({ id: f.id, addedAt: f.addedAt, type: f.blob.type, size: f.blob.size, path: `files/${index}` })) })));
  for (let index = 0; index < files.length; index++) {
    const entry = new ZipPassThrough(`files/${index}`);
    entry.mtime = new Date(1980, 0, 1);
    zip.add(entry);
    const blob = files[index].blob;
    if (!blob.size) { entry.push(new Uint8Array(), true); await flush(); continue; }
    for (let offset = 0; offset < blob.size; offset += 128 * 1024) {
      const end = Math.min(offset + 128 * 1024, blob.size);
      entry.push(new Uint8Array(await blob.slice(offset, end).arrayBuffer()), end === blob.size);
      await flush();
    }
  }
  zip.end();
  await flush();
}

async function base64(chunk: Uint8Array): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([chunk.slice().buffer as ArrayBuffer]));
  });
}

/** Prepare a native, atomically replaced snapshot for the Drive worker. */
export async function saveAutomaticSnapshot(snapshot: unknown) {
  const files = (await allFiles()).sort((a, b) => a.id.localeCompare(b.id));
  // Large Drive copies need file-backed storage for restoration on this WebView.
  if (files.reduce((sum, file) => sum + file.blob.size, 0) > 128 * 1024 * 1024 && !navigator.storage?.getDirectory) throw new Error('Large backup storage is unavailable');
  await androidCall({ type: 'snapshotStart' });
  try {
    await writeBackup(snapshot, files, { write: async chunk => {
      for (let offset = 0; offset < chunk.length; offset += 128 * 1024) await androidCall({ type: 'snapshotChunk', data: await base64(chunk.subarray(offset, offset + 128 * 1024)) });
    } }, '1980-01-01T00:00:00.000Z');
    await androidCall({ type: 'snapshotFinish' });
  } catch (error) { await androidCall({ type: 'snapshotAbort' }).catch(() => {}); throw error; }
}

/** Returns false when the user cancels the document picker. */
export async function saveDeviceBackup(snapshot: unknown): Promise<boolean> {
  const files = await allFiles();
  const name = `okto-backup-${Date.now()}.zip`;
  if (isBundledAndroid) {
    if (!await androidCall<boolean>({ type: 'saveStart', name, mime: 'application/zip' })) return false;
    try {
      await writeBackup(snapshot, files, { write: async chunk => {
        for (let offset = 0; offset < chunk.length; offset += 128 * 1024) await androidCall({ type: 'saveChunk', data: await base64(chunk.subarray(offset, offset + 128 * 1024)) });
      } });
    } finally { await androidCall({ type: 'saveFinish' }); }
    return true;
  }
  const chunks: BlobPart[] = [];
  await writeBackup(snapshot, files, { write: async chunk => { chunks.push(chunk.slice().buffer as ArrayBuffer); } });
  const url = URL.createObjectURL(new Blob(chunks, { type: 'application/zip' }));
  const link = document.createElement('a');
  link.href = url; link.download = name; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return true;
}
