import { unzipSync, strFromU8 } from 'fflate';
import type { Data } from './model';

const MAX_ARCHIVE = 160 * 1024 * 1024, MAX_CONTENT = 128 * 1024 * 1024, MAX_FILES = 10_000;
const collections = ['tasks', 'lists', 'sessions', 'counters', 'notes', 'habits', 'health', 'money'] as const;
const object = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x);
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let i = 0; i < 8; i++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); return c >>> 0; });
function crc32(bytes: Uint8Array) { let crc = 0xffffffff; for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8); return (crc ^ 0xffffffff) >>> 0; }
function invalid(): never { throw new Error('Invalid, damaged or oversized backup'); }

/** Validates the ZIP directory and checks every entry's CRC before returning anything. */
export async function readDeviceBackup(file: Blob): Promise<{ data: Data; files: { id: string; blob: Blob; addedAt: number }[] }> {
  if (file.size < 22 || file.size > MAX_ARCHIVE) invalid();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50 && i + 22 + view.getUint16(i + 20, true) === bytes.length) { eocd = i; break; }
  }
  if (eocd < 0 || view.getUint16(eocd + 4, true) !== 0 || view.getUint16(eocd + 6, true) !== 0) invalid();
  const count = view.getUint16(eocd + 10, true), dirSize = view.getUint32(eocd + 12, true), dirStart = view.getUint32(eocd + 16, true);
  if (count > MAX_FILES || count !== view.getUint16(eocd + 8, true) || dirStart + dirSize !== eocd) invalid();
  const directory = new Map<string, { crc: number; size: number }>();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let cursor = dirStart, total = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > eocd || view.getUint32(cursor, true) !== 0x02014b50) invalid();
    const flags = view.getUint16(cursor + 8, true), method = view.getUint16(cursor + 10, true);
    const crc = view.getUint32(cursor + 16, true), size = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true), extraLen = view.getUint16(cursor + 30, true), commentLen = view.getUint16(cursor + 32, true);
    const next = cursor + 46 + nameLen + extraLen + commentLen;
    if ((flags & 1) || ![0, 8].includes(method) || next > eocd || size === 0xffffffff) invalid();
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
    if (!(name === 'data.json' || name === 'manifest.json' || /^files\/(0|[1-9]\d*)$/.test(name)) || directory.has(name)) invalid();
    total += size;
    if (total > MAX_CONTENT) invalid();
    directory.set(name, { crc, size });
    cursor = next;
  }
  if (cursor !== eocd || !directory.has('data.json') || !directory.has('manifest.json')) invalid();
  const unzipped = unzipSync(bytes);
  for (const [name, expected] of directory) {
    const content = unzipped[name];
    if (!content || content.length !== expected.size || crc32(content) !== expected.crc) invalid();
  }
  const payload = JSON.parse(strFromU8(unzipped['data.json']));
  const manifest = JSON.parse(strFromU8(unzipped['manifest.json']));
  if (!object(payload) || !object(payload.data) || !object(manifest) || manifest.format !== 'okto-device-backup-v1' || !Array.isArray(manifest.files)) invalid();
  for (const coll of collections) {
    if (!object(payload.data[coll])) invalid();
    for (const [id, rec] of Object.entries(payload.data[coll])) if (!id || id.length > 40 || !object(rec) || rec.id !== id || !Number.isSafeInteger(rec.updatedAt) || rec.updatedAt < 0 || rec.updatedAt >= Number.MAX_SAFE_INTEGER) invalid();
  }
  if (!object(payload.data.settings)) invalid();
  const ids = new Set<string>(), paths = new Set<string>();
  const files = manifest.files.map((entry: unknown) => {
    if (!object(entry) || typeof entry.id !== 'string' || !entry.id || entry.id.length > 200 || ids.has(entry.id) || typeof entry.path !== 'string' || !/^files\/(0|[1-9]\d*)$/.test(entry.path) || paths.has(entry.path) || typeof entry.type !== 'string' || typeof entry.addedAt !== 'number' || !Number.isFinite(entry.addedAt) || !Number.isSafeInteger(entry.size)) invalid();
    const content = unzipped[entry.path];
    if (!content || content.length !== entry.size) invalid();
    ids.add(entry.id); paths.add(entry.path);
    return { id: entry.id, blob: new Blob([content.slice().buffer as ArrayBuffer], { type: entry.type }), addedAt: entry.addedAt };
  });
  if ([...directory.keys()].filter(name => name.startsWith('files/')).length !== paths.size) invalid();
  return { data: payload.data as Data, files };
}
