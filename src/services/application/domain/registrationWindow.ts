import type { Clock } from '../../../shared/clock';
import { badRequest } from '../../../shared/http/errors';

export interface RegistrationWindow {
  opensAt: Date;
  closesAt: Date;
}

/** Registration and form edits are only allowed while the window is open (by the injectable clock). */
export function assertWindowOpen(window: RegistrationWindow, clock: Clock): void {
  const now = clock.now();
  if (now < window.opensAt || now > window.closesAt) throw badRequest('Registration is closed');
}
