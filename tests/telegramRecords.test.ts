import { describe, expect, it } from 'vitest';
import { newTask, newNote } from '../src/lib/model';
import { createRecord, changeRecord } from '../telegram/tgcloud/lib/records.js';

describe('Telegram record operations', () => {
  it('creates records compatible with Okto normalizers', () => {
    for (const [collection, normalize] of [['tasks', newTask], ['notes', newNote]] as const) {
      const record = createRecord(collection, 'test-id', 'Title', 1000);
      expect(normalize(record)).toEqual(record);
    }
  });
  it('preserves task fields, advances the timestamp and uses tombstones', () => {
    const task = { ...createRecord('tasks', 'id', 'Task', 1000), note: 'keep', attachments: [{ id: 'a' }] };
    const renamed = changeRecord('tasks', task, 'rename', 'Updated', 999);
    expect(renamed).toMatchObject({ title: 'Updated', note: 'keep', attachments: [{ id: 'a' }], updatedAt: 1001 });
    const done = changeRecord('tasks', renamed, 'toggle', null, 1002);
    expect(done).toMatchObject({ done: true, doneAt: 1002 });
    expect(changeRecord('tasks', done, 'delete', null, 1003)).toMatchObject({ deleted: true, title: 'Updated' });
  });
  it('rejects invalid input and unsafe repeating-task completion', () => {
    expect(() => createRecord('notes', 'id', ' '.repeat(2), 1)).toThrow('invalid_text');
    const task = { ...createRecord('tasks', 'id', 'Task', 1), repeat: { freq: 'day' } };
    expect(() => changeRecord('tasks', task, 'toggle', null, 2)).toThrow('unsupported_task');
    expect(() => changeRecord('tasks', { ...task, deleted: true }, 'rename', 'x', 2)).toThrow('invalid_record');
  });
});
