import { describe, expect, it } from 'vitest';
import { defaultData, newTask, newNote, newSession, newHealthDay } from '../src/lib/model';
import { planRestore } from '../src/lib/restorePlan';

describe('additive restore', () => {
  it('keeps current data, gives recovered records and attachments new ids, and reconnects sessions', () => {
    const current = defaultData('en');
    const original = JSON.stringify(current);
    const incoming = defaultData('en');
    const list = Object.keys(incoming.lists)[0];
    const attachment = { id: 'a', name: 'file.txt', type: 'text/plain', size: 4, addedAt: 1 };
    incoming.tasks.t = newTask({ id: 't', title: 'old task', listId: list, attachments: [attachment] });
    incoming.notes.n = newNote({ id: 'n', title: 'old note', attachments: [attachment] });
    incoming.sessions.s = newSession({ id: 's', taskId: 't' });
    incoming.health['2026-01-01'] = newHealthDay({ id: '2026-01-01', water: 3 });
    current.health['2026-01-01'] = newHealthDay({ id: '2026-01-01', water: 9 });
    let n = 0;
    const plan = planRestore(current, incoming, [{ id: 'a', blob: new Blob(['data']), addedAt: 1 }], 100, () => `new${++n}`);
    expect(current.health['2026-01-01'].water).toBe(9);
    expect(JSON.stringify({ ...current, health: {} })).toBe(JSON.stringify({ ...JSON.parse(original), health: {} }));
    expect(plan.healthConflicts).toBe(1);
    const task = plan.changes.find(x => x.collection === 'tasks')!.record;
    const note = plan.changes.find(x => x.collection === 'notes')!.record;
    const session = plan.changes.find(x => x.collection === 'sessions')!.record;
    expect(task.id).not.toBe('t');
    expect(session.taskId).toBe(task.id);
    expect(task.attachments[0].id).toBe(note.attachments[0].id);
    expect(plan.files[0].id).toBe(task.attachments[0].id);
    expect(plan.data.health['2026-01-01'].water).toBe(9);
  });
  it('preserves metadata for files absent from this device without associating existing files', () => {
    const incoming = defaultData('en');
    incoming.notes.n = newNote({ id: 'n', attachments: [{ id: 'missing', name: 'photo', type: 'image/png', size: 5, addedAt: 1 }] });
    let n = 0;
    const plan = planRestore(defaultData('en'), incoming, [], 100, () => `new${++n}`);
    expect(plan.missingFiles).toBe(1);
    expect(plan.changes.find(x => x.collection === 'notes')!.record.attachments[0].id).not.toBe('missing');
    expect(plan.files).toHaveLength(0);
  });
  it('prepares missing health dates and remaps settings references to restored records', () => {
    const current = defaultData('en'), incoming = defaultData('en');
    const list = Object.keys(incoming.lists)[0], counter = Object.keys(incoming.counters)[0];
    incoming.health['2026-03-01'] = newHealthDay({ id: '2026-03-01', water: 4, sleep: 7.5 });
    incoming.settings.hiddenLists = [list];
    incoming.settings.dashboard = [{ type: 'counter', counterId: counter }];
    incoming.settings.theme = 'dark';
    let n = 0;
    const plan = planRestore(current, incoming, [], 100, () => `new${++n}`);
    expect(plan.health[0]).toMatchObject({ id: '2026-03-01', water: 4, sleep: 7.5 });
    expect(current.health['2026-03-01']).toBeUndefined();
    expect(plan.settings.theme).toBe('dark');
    expect(plan.settings.hiddenLists[0]).toBe(plan.changes.find(row => row.collection === 'lists')?.record.id);
    expect(plan.settings.dashboard[0].counterId).toBe(plan.changes.find(row => row.collection === 'counters')?.record.id);
  });
});
