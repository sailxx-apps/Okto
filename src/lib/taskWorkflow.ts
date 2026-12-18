import type { Task } from './model';
import { isDoneOn } from './recurrence';

export const TASK_STATUSES = [
  { id: 'todo', label: 'statusTodo', icon: 'circle', color: 'var(--muted)' },
  { id: 'progress', label: 'statusProgress', icon: 'clock', color: '#478ee2' },
  { id: 'postponed', label: 'statusPostponed', icon: 'pause', color: '#c88b32' },
  { id: 'done', label: 'statusDone', icon: 'check', color: '#2fa769' },
] as const;

export type TaskStatus = typeof TASK_STATUSES[number]['id'];

export function taskStatus(task: Task, date: string | null = task.date): TaskStatus {
  if (isDoneOn(task, date ?? '')) return 'done';
  return task.workflowStatus === 'progress' || task.workflowStatus === 'postponed' ? task.workflowStatus : 'todo';
}

export function statusOption(status: TaskStatus) {
  return TASK_STATUSES.find(option => option.id === status) ?? TASK_STATUSES[0];
}

/** Repeating tasks retain series workflow state and date-specific completion. */
export function taskStatusPatch(task: Task, date: string | null, status: TaskStatus, now: number): Partial<Task> {
  if (task.repeat) {
    if (!date) return {};
    return status === 'done'
      ? { doneDates: [...new Set([...task.doneDates, date])] }
      : { workflowStatus: status, doneDates: task.doneDates.filter(day => day !== date) };
  }
  return {
    workflowStatus: status === 'done' ? 'todo' : status,
    done: status === 'done',
    doneAt: status === 'done' ? (task.done ? task.doneAt ?? now : now) : null,
  };
}
