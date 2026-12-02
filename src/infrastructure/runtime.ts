import { randomUUID } from 'node:crypto';

import { type ClockPort, type IdGeneratorPort } from '../application/ports/interaction';

export class SystemClock implements ClockPort {
  public nowIso(): string {
    return new Date().toISOString();
  }
}

export class UuidGenerator implements IdGeneratorPort {
  public next(): string {
    return randomUUID();
  }
}
