<script lang="ts">
  import Icon from '../components/Icon.svelte';
  import Account from '../components/Account.svelte';
  import Sheet from '../components/Sheet.svelte';
  import NoteEditor from '../components/NoteEditor.svelte';
  import TaskStatusPicker from '../components/TaskStatusPicker.svelte';
  import { taskStatus, statusOption, TASK_STATUSES, type TaskStatus } from '../lib/taskWorkflow';
  import { store } from '../lib/store.svelte';
  import { sync } from '../lib/sync.svelte';
  import { instancesInRange, isDoneOn, occursOn, occurrences } from '../lib/recurrence';
  import { addDays } from '../lib/date';
  import { overdue } from '../lib/stats';
  import { newTask, PRIORITY_COLORS, type Task } from '../lib/model';
  import { localDateTimeValue, scheduledTrayReminders, trayReminderBridge } from '../lib/trayReminders';
  let accountOpen = $state(false);
  let tab = $state<'tasks' | 'habits' | 'notes'>('tasks');
  let taskFilter = $state<'all' | TaskStatus>('all');

  let title = $state('');
  let opened = $state<string | null>(null);
  let addingDetails = $state(false);
  type Schedule = { priority: Task['priority']; date: string; start: string; deadline: string };
  const emptySchedule = (date = ''): Schedule => ({ priority: 0, date, start: '', deadline: '' });
  let next = $state(emptySchedule());
  let edit = $state<{ id: string; title: string; schedule: Schedule } | null>(null);
  const tasks = $derived(store.tasks.filter((t) => t.kind === 'task'));
  const active = $derived(tasks.filter(t => t.workflowStatus !== 'postponed'));
  const allToday = $derived(instancesInRange(active, store.today, store.today));
  const items = $derived([
    ...overdue(active, store.today).map((t) => ({ task: t, date: t.date!, late: true })),
    ...allToday.filter(i => !isDoneOn(i.task, i.date))
      .sort((a, b) => (a.task.start ?? '').localeCompare(b.task.start ?? ''))
      .map((i) => ({ ...i, late: false })),
  ]);
  const upcoming = $derived(active.flatMap(task => {
    if (task.repeat) {
      const next = occurrences(task, addDays(store.today, 1), addDays(store.today, 400)).find(date => !isDoneOn(task, date));
      return next && !items.some(i => i.task.id === task.id) ? [{ task, date: next, late: false }] : [];
    }
    return !task.done && task.date && task.date > store.today ? [{ task, date: task.date, late: false }] : [];
  }).sort((a, b) => a.date.localeCompare(b.date) || (a.task.start ?? '').localeCompare(b.task.start ?? '')));
  const undated = $derived(active.filter(t => !t.date && !t.done).map(task => ({ task, date: '', late: false })));
  const postponed = $derived(tasks.filter(t => t.workflowStatus === 'postponed' && !t.done).flatMap(task => {
    const date = task.repeat ? occurrences(task, store.today, addDays(store.today, 400)).find(d => !isDoneOn(task, d)) : task.date ?? '';
    return date === undefined ? [] : [{ task, date, late: false }];
  }));
  const completed = $derived(tasks.flatMap(task => task.repeat
    ? task.doneDates.map(date => ({ task, date, late: false }))
    : task.done ? [{ task, date: task.date ?? '', late: false }] : [])
    .sort((a, b) => (b.task.repeat ? Date.parse(b.date) : b.task.doneAt ?? 0) - (a.task.repeat ? Date.parse(a.date) : a.task.doneAt ?? 0)).slice(0, 200));
  const visible = $derived(taskFilter === 'done' ? completed : taskFilter === 'postponed' ? postponed
    : [...items, ...upcoming, ...undated].filter(i => taskFilter === 'all' || taskStatus(i.task, i.date || null) === taskFilter));
  const dayLabel = $derived(new Date(`${store.today}T12:00`).toLocaleDateString(store.lang, { weekday: 'short', day: 'numeric', month: 'short' }));

  $effect(() => {
    const bridge = trayReminderBridge();
    if (!bridge) return;
    const items = scheduledTrayReminders(store.tasks, store.today, store.lang, {
      reminder: store.t('reminderTitle'), deadline: store.t('deadlineReached'),
    });
    bridge.postMessage({ type: 'okto-tray-reminders', items });
  });

  function values(schedule: Schedule, task?: Task): Partial<Task> {
    const start = schedule.start || null;
    return {
      priority: schedule.priority,
      date: schedule.date || (task ? null : store.today),
      start,
      reminder: start ? task?.reminder ?? 0 : null,
      deadlineAt: schedule.deadline ? new Date(schedule.deadline).getTime() : undefined,
    };
  }

  function add(e: SubmitEvent) {
    e.preventDefault();
    const text = title.trim();
    if (!text) return;
    store.saveTask(newTask({ title: text, listId: store.lists[0]?.id ?? '', ...values(next) }));
    title = '';
    addingDetails = false;
    next = emptySchedule();
  }

  function editSchedule(task: Task) {
    edit = { id: task.id, title: task.title, schedule: {
      priority: task.priority, date: task.date ?? '', start: task.start ?? '', deadline: localDateTimeValue(task.deadlineAt),
    } };
  }

  function saveSchedule(e: SubmitEvent, task: Task) {
    e.preventDefault();
    if (!edit || edit.id !== task.id || !edit.title.trim()) return;
    store.saveTask({ ...task, title: edit.title.trim(), ...values(edit.schedule, task) });
    edit = null;
  }
</script>

{#snippet fields(schedule: Schedule)}
  <div class="t-fields">
    <label><span>{store.t('date')}</span><input type="date" bind:value={schedule.date} /></label>
    <label><span>{store.t('time')}</span><input type="time" bind:value={schedule.start} /></label>
    <label><span>{store.t('priority')}</span>
      <select bind:value={schedule.priority}>
        {#each store.t('prio') as label, index}<option value={index}>{label}</option>{/each}
      </select>
    </label>
    <label><span>{store.t('deadline')}</span><input type="datetime-local" bind:value={schedule.deadline} /></label>
  </div>
{/snippet}

<div class="tray">
  <header>
    <span class="t-day">{dayLabel}</span>
  </header>

  <div class="t-tabs" role="group" aria-label="Okto">
    <button type="button" aria-pressed={tab === 'tasks'} onclick={() => (tab = 'tasks')}>{store.t('navTasks')}</button>
    <button type="button" aria-pressed={tab === 'habits'} onclick={() => (tab = 'habits')}>{store.t('navHabits')}</button>
    <button type="button" aria-pressed={tab === 'notes'} onclick={() => (tab = 'notes')}>{store.t('notes')}</button>
  </div>

  <div class="t-list">
    {#if tab === 'tasks'}
    <form class="t-add" onsubmit={add}>
      <div class="t-compose">
        <input class="t-input" aria-label={store.t('newTask')} bind:value={title} placeholder={store.t('newTask')} maxlength={200} autocomplete="off" spellcheck="false" />
        <button type="button" class="t-options" aria-label={store.t('settings')} aria-expanded={addingDetails} onclick={() => { if (!next.date) next.date = store.today; addingDetails = !addingDetails; }}>
          <Icon name="settings" size={18} />
        </button>
        <button type="submit" class="t-primary" aria-label={store.t('newTask')} disabled={!title.trim()}><Icon name="plus" size={16} /></button>
      </div>
      {#if addingDetails}{@render fields(next)}{/if}
    </form>

    {#if sync.authReady && !sync.user && sync.state !== 'off'}
      <button type="button" class="t-account" onclick={() => (accountOpen = true)}>{store.t('account')}</button>
    {/if}

    <div class="t-filters" role="group" aria-label={store.t('taskStatus')}>
      <button type="button" aria-pressed={taskFilter === 'all'} onclick={() => (taskFilter = 'all')}>{store.t('fAll')}</button>
      {#each TASK_STATUSES as option (option.id)}
        <button type="button" aria-pressed={taskFilter === option.id} onclick={() => (taskFilter = option.id)}>{store.t(option.label)}</button>
      {/each}
    </div>
    {#if !visible.length}<p class="t-empty">{store.t('emptyList')}</p>{/if}
    {#each visible as i (i.task.id + i.date)}
      {@const done = isDoneOn(i.task, i.date)}
      {@const state = statusOption(taskStatus(i.task, i.date || null))}
      {@const key = i.task.id + i.date}
      {@const open = opened === key}
      {#if taskFilter === 'all' && i === upcoming[0]}<h2 class="t-upcoming">{store.t('upcomingTasks')}</h2>{/if}
      <div class="t-row t-task-row" class:done class:open>
        <button type="button" class="t-check" style:--p={done ? state.color : PRIORITY_COLORS[i.task.priority]} aria-pressed={done} aria-label={i.task.title} onclick={() => store.toggleDone(i.task, i.date)}>
          <svg class="t-ring" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10.75" /></svg>
          {#if done}<Icon name="check" size={14} />{/if}
        </button>
        <button type="button" class="t-body" aria-expanded={open} onclick={() => { opened = open ? null : key; edit = null; }}>
          <span class="t-ttl">{i.task.title}</span>
          <span class="t-status" style:--status-color={state.color}><Icon name={state.icon} size={14} />{store.t(state.label)}</span>
          {#if open}
            {#if i.task.note}<span class="t-note">{i.task.note}</span>{/if}
            {#if i.task.priority}<span class="t-note">{store.t('prio')[i.task.priority]}</span>{/if}
            {#if i.task.deadlineAt !== undefined}
              <span class="t-note">{store.t('deadline')} · {new Date(i.task.deadlineAt).toLocaleString(store.lang, { dateStyle: 'short', timeStyle: 'short' })}</span>
            {/if}
            {#each i.task.subtasks as s (s.id)}<span class="t-sub" class:sdone={s.done}><b>{s.done ? '✓' : ''}</b>{s.title}</span>{/each}
          {/if}
        </button>
        {#if i.late}
          <span class="t-tag late">{store.t('overdue')}</span>
        {:else if i.date > store.today}
          <span class="t-tag">{new Date(`${i.date}T12:00`).toLocaleDateString(store.lang, { month: 'short', day: 'numeric' })}{i.task.start ? ` · ${i.task.start}` : ''}</span>
        {:else if !i.date}
          <span class="t-tag">{store.t('noDate')}</span>
        {:else if i.task.start}
          <span class="t-tag">{i.task.start}</span>
        {/if}
        {#if open}
          <div class="t-edit t-workflow"><TaskStatusPicker compact value={state.id} onchange={(status) => store.setTaskStatus(i.task, i.date || null, status)} /></div>
          {#if edit?.id === i.task.id}
            <form class="t-edit" onsubmit={(e) => saveSchedule(e, i.task)}>
              <input class="t-edit-title" aria-label={store.t('title')} bind:value={edit.title} maxlength="200" required />
              {@render fields(edit.schedule)}
              <button class="t-action" type="submit">{store.t('save')}</button>
              <button class="t-action" type="button" onclick={() => { edit = null; }}>{store.t('close')}</button>
            </form>
          {:else}
            <button class="t-edit t-action" type="button" onclick={() => editSchedule(i.task)}>{store.t('edit')}</button>
            {#if !i.task.repeat}<button class="t-edit t-action" type="button" onclick={() => store.deleteTask(i.task)}>{store.t('delete')}</button>{/if}
          {/if}
        {/if}
      </div>
    {/each}
    {:else if tab === 'habits'}
      {#if !store.habits.length}<p class="t-empty">{store.t('habitsEmpty')}</p>{/if}
      {#each store.habits as habit (habit.id)}
        {@const due = occursOn(habit, store.today)}
        {@const done = isDoneOn(habit, store.today)}
        <div class="t-row t-habit-row" class:done>
          <button type="button" class="t-check" style:--p="#2fa769" aria-pressed={done} aria-label={habit.title} disabled={!due} onclick={() => store.toggleDone(habit, store.today)}>
            <svg class="t-ring" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10.75" /></svg>
            {#if done}<Icon name="check" size={14} />{/if}
          </button>
          <div class="t-body">
            <span class="t-ttl">{habit.title}</span>
            {#if habit.start}<span class="t-note">{habit.start}</span>{/if}
          </div>
          {#if !due}<span class="t-tag">{store.t('noDate')}</span>{/if}
        </div>
      {/each}
    {:else}
      <button class="t-account" type="button" onclick={() => store.openNewNote()}>{store.t('newNote')}</button>
      {#if !store.notes.length}<p class="t-empty">{store.t('notesEmpty')}</p>{/if}
      {#each store.notes as note (note.id)}
        <button class="t-note-row" type="button" onclick={() => store.openNote(note)}>
          <span class="t-ttl">{note.title.trim() || note.body.trim().split('\n', 1)[0] || store.t('noteTitlePh')}</span>
          {#if note.body}<span class="t-note">{note.body}</span>{/if}
        </button>
      {/each}
    {/if}
  </div>
</div>

{#if accountOpen}
  <Sheet title={store.t('account')} onclose={() => (accountOpen = false)}><Account trayMigration={Boolean(trayReminderBridge())} /></Sheet>
{/if}
{#if store.noteEditor}<NoteEditor />{/if}

<style>
  :global(html), :global(body) { min-width: 0; background: transparent !important; }
  .tray {
    --ink: #fff; --muted: rgb(255 255 255 / 56%); --line: rgb(255 255 255 / 9%); --well: rgb(255 255 255 / 7%); --well-edge: rgb(255 255 255 / 10%);
    --bg: #202020; --on-key: #141414; --gutter: 18px;
    display: flex; flex-direction: column; height: 100vh; box-sizing: border-box; overflow: hidden;
    background: rgb(32 32 32 / 92%); color: var(--ink); font-family: var(--sans);
  }
  @media (prefers-color-scheme: light) {
    .tray { --ink: #1a1a1a; --muted: rgb(0 0 0 / 56%); --line: rgb(0 0 0 / 9%); --well: rgb(0 0 0 / 5%); --well-edge: rgb(0 0 0 / 9%); --bg: #f3f3f3; --on-key: #fff; background: rgb(243 243 243 / 92%); }
  }

  header { display: flex; align-items: baseline; padding: 12px var(--gutter) 6px; font-family: var(--mono); font-size: 12px; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); }
  .t-day { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .t-add { margin: 0 var(--gutter) 6px; }
  .t-compose { display: flex; align-items: center; gap: 6px; height: 36px; padding: 0 4px 0 12px; border-radius: 10px; background: var(--well); box-shadow: inset 0 0 0 1px var(--well-edge); }
  .t-compose:focus-within { box-shadow: inset 0 0 0 1px var(--muted); }
  .t-input { flex: 1; min-width: 0; height: 100%; padding: 0; border: 0; background: none; color: var(--ink); font: inherit; font-size: 14px; outline: none; }
  .t-input::placeholder { color: var(--muted); }
  .t-options, .t-primary { display: grid; place-items: center; width: 28px; height: 28px; flex: 0 0 auto; border-radius: 8px; }
  .t-primary { background: var(--ink); color: var(--on-key); }
  .t-primary:disabled { opacity: .25; }
  .t-options:hover, .t-options[aria-expanded="true"] { background: var(--well); }
  .t-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; padding: 10px 0; }
  .t-fields label { display: grid; gap: 4px; min-width: 0; color: var(--muted); font-size: 12px; }
  .t-fields label:last-child { grid-column: 1 / -1; }
  .t-fields input, .t-fields select { box-sizing: border-box; width: 100%; min-width: 0; height: 34px; padding: 0 7px; border: 1px solid var(--well-edge); border-radius: 8px; background: var(--bg); color: var(--ink); font: inherit; font-size: 13px; color-scheme: light dark; }
  .t-edit { grid-column: 2 / -1; justify-self: stretch; }
  .t-action { justify-self: start; min-height: 28px; padding: 0 8px; margin-top: 4px; border-radius: 7px; background: var(--well); font-size: 13px; }
  .t-filters { display: flex; gap: 3px; margin: 6px var(--gutter) 8px; }
  .t-filters button { display: flex; flex: 1 1 auto; min-width: 0; align-items: center; justify-content: center; min-height: 28px; padding: 4px; border-radius: 7px; color: var(--muted); border: 1px solid var(--line); font-size: 10px; line-height: 1.2; text-align: center; }
  .t-filters button[aria-pressed='true'] { background: var(--well); color: var(--ink); border-color: var(--muted); font-weight: 600; }
  .t-status { display: inline-flex; gap: 4px; align-items: center; font-size: 12px; color: var(--muted); }
  .t-status :global(svg) { color: var(--status-color); }
  .t-workflow { margin-top: 9px; }
  .t-check:disabled { opacity: .35; cursor: default; }
  .t-upcoming { margin: 12px var(--gutter) 0; color: var(--muted); font-size: 13px; font-weight: 600; }
  .t-tabs { display: flex; gap: 3px; margin: 0 var(--gutter) 6px; padding: 3px; border-radius: 9px; background: var(--well); }
  .t-tabs button { flex: 1; min-width: 0; min-height: 32px; padding: 4px; border-radius: 7px; color: var(--muted); font-size: 14px; }
  .t-tabs button[aria-pressed='true'] { background: var(--bg); color: var(--ink); font-weight: 600; }
  .t-note-row { display: grid; gap: 4px; width: 100%; padding: 11px var(--gutter); text-align: left; border-bottom: 1px solid var(--line); }
  .t-note-row:hover { background: var(--well); }
  .t-note-row .t-note { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .t-edit-title { width: 100%; box-sizing: border-box; padding: 8px; border: 1px solid var(--well-edge); border-radius: 8px; background: var(--bg); color: var(--ink); }

  .t-account { display: grid; place-items: center; width: calc(100% - 2 * var(--gutter)); margin: 4px var(--gutter) 0; height: 36px; border-radius: 10px; box-shadow: inset 0 0 0 1px var(--well-edge); font-size: 14px; font-weight: 600; color: inherit; text-decoration: none; }

  .t-list { flex: 1; min-height: 0; overflow-y: auto; padding: 4px 0 12px; scrollbar-width: none; }
  .t-row { position: relative; display: grid; grid-template-columns: 20px minmax(0, 1fr) auto; column-gap: 9px; align-items: start; padding: 7px var(--gutter); }
  .t-task-row { padding-block: 9px; }
  .t-row + .t-row::before { content: ''; position: absolute; top: 0; left: calc(var(--gutter) + 29px); right: var(--gutter); height: 1px; background: var(--line); }
  .t-row:hover { background: var(--well); }

  .t-check { position: relative; width: 20px; height: 20px; display: grid; place-items: center; border: 0; background: transparent; color: var(--bg); }
  .t-ring { position: absolute; inset: 0; width: 100%; height: 100%; fill: transparent; stroke: var(--p, var(--muted)); stroke-width: 1.5; }
  .done .t-ring { fill: var(--p, var(--muted)); }
  .t-check :global(svg:not(.t-ring)) { position: relative; }
  .t-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; padding: 0; text-align: left; }
  .t-ttl { font-size: 14px; font-weight: 500; line-height: 19px; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .t-task-row .t-ttl, .t-habit-row .t-ttl { font-size: 15px; line-height: 20px; }
  .open .t-ttl { display: block; line-clamp: unset; }
  .done .t-ttl { color: var(--muted); text-decoration: line-through; text-decoration-thickness: 1px; }
  .t-note, .t-sub { color: var(--muted); font-size: 14px; line-height: 20px; white-space: pre-wrap; overflow-wrap: anywhere; }
  .t-sub { display: grid; grid-template-columns: 14px 1fr; gap: 8px; }
  .t-sub b { font-weight: 600; font-size: 12px; }
  .sdone { text-decoration: line-through; }

  .t-tag { height: 22px; display: inline-flex; align-items: center; font: 500 12px var(--mono); letter-spacing: .04em; color: var(--muted); }
  .t-tag.late { color: var(--red); font-family: var(--sans); font-weight: 600; font-size: 12px; letter-spacing: 0; }

  .t-empty { margin: 36px var(--gutter); text-align: center; color: var(--muted); font-size: 15px; }
</style>
