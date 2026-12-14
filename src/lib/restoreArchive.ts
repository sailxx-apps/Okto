import { unzipSync, strFromU8 } from 'fflate';
import type { Data } from './model';

const MAX_ARCHIVE = 1024 * 1024 * 1024, MAX_CONTENT = 1024 * 1024 * 1024, MAX_FILES = 10_000;
const collections = ['tasks', 'lists', 'sessions', 'counters', 'notes', 'habits', 'health', 'money'] as const;
const object = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x);
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let i = 0; i < 8; i++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); return c >>> 0; });
async function crc32(blob: Blob) { let crc = 0xffffffff; for (let offset = 0; offset < blob.size; offset += 1024 * 1024) { const bytes = new Uint8Array(await blob.slice(offset, offset + 1024 * 1024).arrayBuffer()); for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8); } return (crc ^ 0xffffffff) >>> 0; }
function invalid(): never { throw new Error('Invalid, damaged or oversized backup'); }

/** Validates the ZIP directory and checks every entry's CRC before returning anything. */
export async function readDeviceBackup(file: Blob): Promise<{ data: Data; files: { id: string; blob: Blob; addedAt: number }[] }> {
  if (file.size < 22 || file.size > MAX_ARCHIVE) invalid();
  const tailOffset = Math.max(0, file.size - 65557);
  const tail = new Uint8Array(await file.slice(tailOffset).arrayBuffer());
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50 && i + 22 + view.getUint16(i + 20, true) === tail.length) { eocd = i; break; }
  }
  if (eocd < 0 || view.getUint16(eocd + 4, true) !== 0 || view.getUint16(eocd + 6, true) !== 0) invalid();
  const count = view.getUint16(eocd + 10, true), dirSize = view.getUint32(eocd + 12, true), dirStart = view.getUint32(eocd + 16, true);
  if (count > MAX_FILES || count !== view.getUint16(eocd + 8, true) || dirSize > 16 * 1024 * 1024 || dirStart + dirSize !== tailOffset + eocd) invalid();
  const bytes = new Uint8Array(await file.slice(dirStart, dirStart + dirSize).arrayBuffer());
  const dirView = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const directory = new Map<string, { crc: number; size: number; compressed: number; offset: number; method: number; flags: number }>();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let cursor = 0, total = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > bytes.length || dirView.getUint32(cursor, true) !== 0x02014b50) invalid();
    const flags = dirView.getUint16(cursor + 8, true), method = dirView.getUint16(cursor + 10, true);
    const crc = dirView.getUint32(cursor + 16, true), compressed = dirView.getUint32(cursor + 20, true), size = dirView.getUint32(cursor + 24, true), offset = dirView.getUint32(cursor + 42, true);
    const nameLen = dirView.getUint16(cursor + 28, true), extraLen = dirView.getUint16(cursor + 30, true), commentLen = dirView.getUint16(cursor + 32, true);
    const next = cursor + 46 + nameLen + extraLen + commentLen;
    if ((flags & 1) || ![0, 8].includes(method) || next > bytes.length || size === 0xffffffff || compressed === 0xffffffff || offset === 0xffffffff) invalid();
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
    if (!(name === 'data.json' || name === 'manifest.json' || /^files\/(0|[1-9]\d*)$/.test(name)) || directory.has(name)) invalid();
    total += size;
    if (total > MAX_CONTENT) invalid();
    directory.set(name, { crc, size, compressed, offset, method, flags });
    cursor = next;
  }
  if (cursor !== bytes.length || !directory.has('data.json') || !directory.has('manifest.json')) invalid();
  if (directory.get('data.json')!.size > 20 * 1024 * 1024 || directory.get('manifest.json')!.size > 20 * 1024 * 1024) invalid();
  // Okto archives use stored entries: slice each file without loading the entire ZIP into memory.
  // Older deflated archives retain the conservative memory limit.
  const deflated = [...directory.values()].some(e => e.method !== 0);
  if (deflated && (file.size > 160 * 1024 * 1024 || total > 128 * 1024 * 1024)) invalid();
  const unzipped = deflated ? unzipSync(new Uint8Array(await file.arrayBuffer())) : null;
  const blobs = new Map<string, Blob>();
  const ranges: [number, number][] = [];
  for (const [name, expected] of directory) {
    const header = new Uint8Array(await file.slice(expected.offset, expected.offset + 30).arrayBuffer());
    if (header.length !== 30) invalid();
    const local = new DataView(header.buffer, header.byteOffset, header.byteLength);
    if (local.getUint32(0, true) !== 0x04034b50 || ((local.getUint16(6, true) ^ expected.flags) & ~8) !== 0 || local.getUint16(8, true) !== expected.method) invalid();
    const nameLength = local.getUint16(26, true), extraLength = local.getUint16(28, true);
    const localName = decoder.decode(await file.slice(expected.offset + 30, expected.offset + 30 + nameLength).arrayBuffer());
    const start = expected.offset + 30 + nameLength + extraLength;
    if (localName !== name || start + expected.compressed > dirStart) invalid();
    ranges.push([expected.offset, start + expected.compressed]);
    const content = unzipped ? unzipped[name] : null;
    if (unzipped && !content) invalid();
    const blob = content ? new Blob([content.slice().buffer as ArrayBuffer]) : file.slice(start, start + expected.compressed);
    if (blob.size !== expected.size || await crc32(blob) !== expected.crc) invalid();
    blobs.set(name, blob);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i++) if (ranges[i][0] < ranges[i - 1][1]) invalid();
  const payload = JSON.parse(strFromU8(new Uint8Array(await blobs.get('data.json')!.arrayBuffer())));
  const manifest = JSON.parse(strFromU8(new Uint8Array(await blobs.get('manifest.json')!.arrayBuffer())));
  if (!object(payload) || !object(payload.data) || !object(manifest) || manifest.format !== 'okto-device-backup-v1' || !Array.isArray(manifest.files)) invalid();
  for (const coll of collections) {
    if (!object(payload.data[coll])) invalid();
    for (const [id, rec] of Object.entries(payload.data[coll])) if (!id || id.length > 40 || !object(rec) || rec.id !== id || !Number.isSafeInteger(rec.updatedAt) || rec.updatedAt < 0 || rec.updatedAt >= Number.MAX_SAFE_INTEGER) invalid();
  }
  if (!object(payload.data.settings)) invalid();
  const ids = new Set<string>(), paths = new Set<string>();
  const files = manifest.files.map((entry: unknown) => {
    if (!object(entry) || typeof entry.id !== 'string' || !entry.id || entry.id.length > 200 || ids.has(entry.id) || typeof entry.path !== 'string' || !/^files\/(0|[1-9]\d*)$/.test(entry.path) || paths.has(entry.path) || typeof entry.type !== 'string' || typeof entry.addedAt !== 'number' || !Number.isFinite(entry.addedAt) || !Number.isSafeInteger(entry.size)) invalid();
    const content = blobs.get(entry.path);
    if (!content || content.size !== entry.size) invalid();
    ids.add(entry.id); paths.add(entry.path);
    return { id: entry.id, blob: content.slice(0, content.size, entry.type), addedAt: entry.addedAt };
  });
  if ([...directory.keys()].filter(name => name.startsWith('files/')).length !== paths.size) invalid();
  return { data: payload.data as Data, files };
}
