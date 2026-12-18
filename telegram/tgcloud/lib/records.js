import { occursOn } from '../../../src/lib/recurrence.ts';

// Pure record operations shared by the Telegram handlers. The transport must
// authorize the user and use conditional writes to prevent lost updates.
const kinds = new Set(['tasks', 'notes']);
const text = (value, limit) => {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new Error('invalid_text');
  return value.trim();
};
const stamp = (record, now) => Math.max(now, Number(record.updatedAt || 0) + 1);

export function createRecord(collection, id, value, now = Date.now()) {
  if (!kinds.has(collection) || typeof id !== 'string' || !id || !Number.isSafeInteger(now)) throw new Error('invalid_record');
  const title = text(value, 200);
  const common = { id, title, createdAt: now, updatedAt: now, deleted: false };
  if (collection === 'notes') return { ...common, body: '', color: null, pinned: false, attachments: [] };
  return { ...common, note: '', listId: '', priority: 0, color: null, kind: 'task', link: '', date: null, start: null,
    duration: 30, subtasks: [], attachments: [], repeat: null, reminder: null, done: false, workflowStatus: 'todo', doneAt: null,
    doneDates: [], skipDates: [], focusMinutes: 0 };
}

export function changeRecord(collection, record, action, value, now = Date.now()) {
  if (!kinds.has(collection) || !record || record.deleted || !Number.isSafeInteger(now)) throw new Error('invalid_record');
  const updatedAt = stamp(record, now);
  if (action === 'rename') return { ...record, title: text(value, 200), updatedAt };
  if (action === 'body' && collection === 'notes') {
    if (typeof value !== 'string' || value.length > 20000) throw new Error('invalid_text');
    return { ...record, body: value, updatedAt };
  }
  if (action === 'delete') return { ...record, deleted: true, updatedAt };
  if (action === 'category' && collection === 'tasks') {
    if (!record.repeat || !['task', 'habit'].includes(value) || ![undefined, null, 'task', 'habit'].includes(record.kind)) throw new Error('unsupported_task');
    return { ...record, kind: value, updatedAt };
  }
  if (action === 'description' && collection === 'tasks') {
    if (typeof value !== 'string' || value.length > 4000) throw new Error('invalid_text');
    return { ...record, note: value, updatedAt };
  }
  if (action === 'priority' && collection === 'tasks') {
    if (![0, 1, 2, 3].includes(value)) throw new Error('invalid_action');
    return { ...record, priority: value, updatedAt };
  }
  if ((action === 'toggle' || action === 'status') && collection === 'tasks') {
    // Repeating tasks use date-specific completion, so an ordinary toggle is unsafe.
    if (record.repeat || ![undefined, null, 'task'].includes(record.kind)) throw new Error('unsupported_task');
    const status = action === 'toggle' ? (record.done ? 'todo' : 'done') : value;
    if (!['todo', 'progress', 'postponed', 'done'].includes(status)) throw new Error('invalid_action');
    const done = status === 'done';
    return { ...record, workflowStatus: done ? 'todo' : status, done,
      doneAt: done ? (record.done ? record.doneAt ?? now : now) : null, updatedAt };
  }
  if (action === 'occurrenceStatus' && collection === 'tasks') {
    const { date, status } = value ?? {};
    if (!record.repeat || ![undefined, null, 'task', 'habit'].includes(record.kind)
      || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)
      || !occursOn(record, date) || !['todo', 'progress', 'postponed', 'done'].includes(status)
      || (record.kind === 'habit' && !['todo', 'done'].includes(status))) throw new Error('unsupported_task');
    const doneDates = new Set(record.doneDates ?? []);
    if (status === 'done') doneDates.add(date);
    else doneDates.delete(date);
    return { ...record, doneDates: [...doneDates].sort(),
      workflowStatus: record.kind === 'habit' || status === 'done' ? record.workflowStatus ?? 'todo' : status, updatedAt };
  }
  throw new Error('invalid_action');
}
