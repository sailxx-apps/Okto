import { androidCall, isBundledAndroid } from './android';
import { saveAutomaticSnapshot } from './backup';
import { store } from './store.svelte';

export type DriveStatus = { account: string; lastSuccess: number; lastFailure: number; needsAuthorization: boolean };
export type DriveCopy = { id: string; name: string; createdAt: string; size: number };
let enabled = false, running = false, dirty = false;
let timer: ReturnType<typeof setTimeout> | undefined;

async function snapshot() {
  if (!enabled || running || !dirty) return;
  running = true; dirty = false;
  let failed = false;
  try {
    const data = JSON.parse(JSON.stringify({ data: store.data, device: store.device }));
    await saveAutomaticSnapshot(data);
  } catch { failed = true; dirty = true; await androidCall({ type: 'driveSnapshotFailed' }).catch(() => {}); }
  finally { running = false; if (dirty && enabled) timer = setTimeout(snapshot, failed ? 60_000 : 5000); }
}
function changed() { if (!enabled) return; dirty = true; clearTimeout(timer); timer = setTimeout(snapshot, 5000); }
export async function driveStatus(): Promise<DriveStatus> { return androidCall({ type: 'driveStatus' }); }
export async function connectDrive(): Promise<DriveStatus | null> {
  const status = await androidCall<DriveStatus | null>({ type: 'driveConnect' });
  enabled = Boolean(status?.account); if (enabled) changed();
  return status;
}
export async function disableDrive() { await androidCall({ type: 'driveDisable' }); enabled = false; clearTimeout(timer); }
export async function listDriveCopies(): Promise<DriveCopy[]> { return androidCall({ type: 'driveList' }); }
export async function downloadDriveCopy(id: string): Promise<Blob> {
  const expected = await androidCall<number>({ type: 'driveDownloadStart', id });
  if (!Number.isSafeInteger(expected) || expected < 22 || expected > 160 * 1024 * 1024) { await androidCall({ type: 'driveDownloadClose' }); throw new Error('Backup too large'); }
  const chunks: BlobPart[] = [];
  let total = 0;
  try {
    while (true) {
      const encoded = await androidCall<string>({ type: 'driveDownloadChunk' });
      if (!encoded) break;
      const binary = atob(encoded), bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      total += bytes.length;
      if (total > expected) throw new Error('Invalid download');
      chunks.push(bytes.buffer as ArrayBuffer);
    }
    if (total !== expected) throw new Error('Incomplete download');
    return new Blob(chunks, { type: 'application/zip' });
  } finally { await androidCall({ type: 'driveDownloadClose' }); }
}
export function startAutomaticBackup() {
  if (!isBundledAndroid) return () => {};
  const stop = store.onBackupDirty(changed);
  const pause = () => { if (enabled) { dirty = true; clearTimeout(timer); void snapshot(); } };
  window.addEventListener('okto-android-pause', pause);
  void driveStatus().then(status => { enabled = Boolean(status.account); if (enabled) changed(); }).catch(() => {});
  return () => { stop(); window.removeEventListener('okto-android-pause', pause); clearTimeout(timer); };
}
