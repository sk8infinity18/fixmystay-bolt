import {
  ACK_REMINDER_OFFSETS,
  AUTO_CLOSE_MS,
  CHIEF_WARDEN_FOLLOWUP_MS,
  CHIEF_WARDEN_UNACKED_OFFSET,
  DEADLINE_MS,
  REOPEN_DEADLINE_MS,
} from './config';
import type { ActionType, Ms, Recipient, ScheduledAction, TicketStatus } from './types';

/** The acknowledgement track: the only actions an outage may push later. */
export const ACK_TRACK: readonly ActionType[] = [
  'REMINDER_1',
  'REMINDER_2',
  'REMINDER_3',
  'CHIEF_WARDEN_UNACKED',
];

export function isAckTrack(type: ActionType): boolean {
  return ACK_TRACK.includes(type);
}

export function actionId(ticketId: string, cycle: number, type: ActionType): string {
  return `${ticketId}:c${cycle}:${type}`;
}

function make(ticketId: string, cycle: number, type: ActionType, dueAt: Ms, createdAt: Ms): ScheduledAction {
  return {
    id: actionId(ticketId, cycle, type),
    ticketId,
    cycle,
    type,
    dueAt,
    status: 'PENDING',
    claimedAt: null,
    doneAt: null,
    shiftedTotalMs: 0,
    createdAt,
  };
}

/** Reminders at +2h, +2h30, +3h, then the chief warden email at +3h30. */
export function ackChain(ticketId: string, cycle: number, from: Ms): ScheduledAction[] {
  const reminderTypes = ['REMINDER_1', 'REMINDER_2', 'REMINDER_3'] as const;
  const chain = reminderTypes.map((type, i) =>
    make(ticketId, cycle, type, from + ACK_REMINDER_OFFSETS[i]!, from),
  );
  chain.push(make(ticketId, cycle, 'CHIEF_WARDEN_UNACKED', from + CHIEF_WARDEN_UNACKED_OFFSET, from));
  return chain;
}

export function filingActions(ticketId: string, cycle: number, filedAt: Ms): ScheduledAction[] {
  return [...ackChain(ticketId, cycle, filedAt), make(ticketId, cycle, 'DEADLINE_ALERT', filedAt + DEADLINE_MS, filedAt)];
}

export function reopenActions(ticketId: string, cycle: number, reopenedAt: Ms): ScheduledAction[] {
  return [
    ...ackChain(ticketId, cycle, reopenedAt),
    make(ticketId, cycle, 'DEADLINE_ALERT', reopenedAt + REOPEN_DEADLINE_MS, reopenedAt),
  ];
}

export function autoCloseAction(ticketId: string, cycle: number, fixedAt: Ms): ScheduledAction {
  return make(ticketId, cycle, 'AUTO_CLOSE', fixedAt + AUTO_CLOSE_MS, fixedAt);
}

/** Created when the deadline alert fires: due 24 hours after it actually fired. */
export function overdueFollowUp(alert: ScheduledAction, firedAt: Ms): ScheduledAction {
  return make(alert.ticketId, alert.cycle, 'CHIEF_WARDEN_OVERDUE', firedAt + CHIEF_WARDEN_FOLLOWUP_MS, firedAt);
}

/** Checked at the moment an action is due. This is what makes cancelling timers unnecessary. */
export function isRelevant(type: ActionType, status: TicketStatus): boolean {
  switch (type) {
    case 'REMINDER_1':
    case 'REMINDER_2':
    case 'REMINDER_3':
    case 'CHIEF_WARDEN_UNACKED':
      return status === 'OPEN';
    case 'DEADLINE_ALERT':
    case 'CHIEF_WARDEN_OVERDUE':
      return status === 'OPEN' || status === 'IN_PROGRESS';
    case 'AUTO_CLOSE':
      return status === 'FIXED';
  }
}

export function recipientFor(type: ActionType): Recipient | null {
  switch (type) {
    case 'REMINDER_1':
    case 'REMINDER_2':
    case 'REMINDER_3':
    case 'DEADLINE_ALERT':
      return 'CARETAKERS';
    case 'CHIEF_WARDEN_UNACKED':
    case 'CHIEF_WARDEN_OVERDUE':
      return 'CHIEF_WARDEN';
    case 'AUTO_CLOSE':
      return null;
  }
}
