import type { Notification } from './types';

/** Real push and email delivery is outside this bolt; the engine only talks to this interface. */
export interface Notifier {
  send(notification: Notification): Promise<void>;
}

/** Test and demo stand-in that records what would have been sent. */
export class RecordingNotifier implements Notifier {
  readonly sent: Notification[] = [];

  async send(notification: Notification): Promise<void> {
    this.sent.push(notification);
  }
}
