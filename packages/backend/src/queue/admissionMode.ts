import { config } from '../config';

export type QueueAdmissionMode = 'off' | 'shadow' | 'enforce';

/** What a queue's capacity does (`QUEUE_ADMISSION_MODE`, `queue/capacity`). */
export function queueAdmissionMode(): QueueAdmissionMode {
  return config.queues.admissionMode;
}
