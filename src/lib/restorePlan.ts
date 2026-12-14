import { newHealthDay, normSettings, type Attachment, type Data, type HealthDay, type Settings } from './model';
import { isKey } from './date';

type LocalFile = { id: string; blob: Blob; addedAt: number };
type Collection = 'lists' | 'tasks' | 'notes' | 'sessions' | 'counters' | 'habits' | 'money' | 'health';
type RecordRow = { id: string; updatedAt: number; deleted: boolean; [key: string]: any };
export type RestorePlan = { data: Data; changes: { collection: Collection; record: RecordRow }[]; files: LocalFile[]; health: HealthDay[]; settings: Settings; healthConflicts: number; missingFiles: number };

function randomId() { const bytes = crypto.getRandomValues(new Uint8Array(16)); return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(''); }

/** Prepare additions only; no existing record or attachment is changed. */
export function planRestore(current: Data, incoming: Data, localFiles: LocalFile[], now = Date.now(), generateId = randomId): RestorePlan {
  const data = structuredClone(current);
  const changes: RestorePlan['changes'] = [];
  const maps = new Map<string, Map<string, string>>();
  const reserved = new Set<string>(Object.values(current).flatMap(value => value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value) : []));
  const fresh = () => { for (let i = 0; i < 100; i++) { const id = generateId(); if (id && id.length <= 40 && !reserved.has(id)) { reserved.add(id); return id; } } throw new Error('Cannot create a unique identifier'); };
  const collections: Collection[] = ['lists', 'tasks', 'notes', 'sessions', 'counters', 'habits', 'money'];
  for (const collection of collections) {
    const mapping = new Map<string, string>();
    for (const row of Object.values(incoming[collection]) as RecordRow[]) if (!row.deleted) mapping.set(row.id, fresh());
    maps.set(collection, mapping);
  }
  const attachmentMap = new Map<string, string>();
  const available = new Map(localFiles.map(f => [f.id, f]));
  const files: LocalFile[] = [];
  let missingFiles = 0;
  const attachments = (value: unknown): Attachment[] => {
    if (!Array.isArray(value)) throw new Error('Invalid attachment list');
    return value.map(raw => {
      if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id || typeof raw.name !== 'string' || typeof raw.type !== 'string' || !Number.isSafeInteger(raw.size) || raw.size < 0) throw new Error('Invalid attachment');
      const sourceFile = available.get(raw.id);
      if (sourceFile && sourceFile.blob.size !== raw.size) throw new Error('Attachment size mismatch');
      let id = attachmentMap.get(raw.id);
      if (!id) {
        id = fresh(); attachmentMap.set(raw.id, id);
        if (sourceFile) files.push({ ...sourceFile, id, addedAt: now });
        else missingFiles++;
      }
      return { ...raw, id } as Attachment;
    });
  };
  const fallbackList = Object.values(current.lists).find(row => !row.deleted)?.id;
  if (!fallbackList) throw new Error('Current data has no active list');
  for (const collection of collections) {
    const mapping = maps.get(collection)!;
    for (const raw of Object.values(incoming[collection]) as RecordRow[]) {
      if (raw.deleted) continue;
      const rec = structuredClone(raw);
      rec.id = mapping.get(raw.id)!;
      rec.updatedAt = Math.max(now, raw.updatedAt + 1);
      if (collection === 'tasks') { rec.listId = maps.get('lists')!.get(raw.listId) ?? fallbackList; rec.attachments = attachments(raw.attachments); }
      if (collection === 'notes') rec.attachments = attachments(raw.attachments);
      if (collection === 'sessions' && raw.taskId) rec.taskId = maps.get('tasks')!.get(raw.taskId) ?? null;
      (data[collection] as Record<string, RecordRow>)[rec.id] = rec;
      changes.push({ collection, record: rec });
    }
  }
  let healthConflicts = 0;
  const health: HealthDay[] = [];
  for (const raw of Object.values(incoming.health) as RecordRow[]) {
    if (raw.deleted) continue;
    if (!isKey(raw.id)) throw new Error('Invalid health date');
    if (current.health[raw.id]) healthConflicts++;
    else health.push(newHealthDay({ ...raw, updatedAt: Math.max(now, raw.updatedAt + 1) }));
  }
  const settings = normSettings(incoming.settings, current.settings.lang);
  settings.hiddenLists = settings.hiddenLists.map(id => maps.get('lists')!.get(id)).filter((id): id is string => !!id);
  settings.dashboard = settings.dashboard.map(block => block.type === 'counter' && block.counterId ? { ...block, counterId: maps.get('counters')!.get(block.counterId) ?? block.counterId } : block);
  return { data, changes, files, health, settings, healthConflicts, missingFiles };
}
