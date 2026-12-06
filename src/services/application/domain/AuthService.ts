import type { User } from '../../../generated/application/client';
import type { Role } from '../../../generated/application/enums';
import { hashPassword, verifyPassword } from '../../../shared/auth/password';
import type { Clock } from '../../../shared/clock';
import { badRequest, conflict, unauthorized } from '../../../shared/http/errors';
import { logger, maskPhone } from '../../../shared/logger';
import type { Notifier } from '../adapters/Notifier';
import type { TokenVersionStore } from '../adapters/TokenVersionStore';
import type { ApplicationRepository, UserRepository } from '../repositories';
import type { OtpService } from './OtpService';
import { assertWindowOpen, type RegistrationWindow } from './registrationWindow';

/** Returned to the gateway, which turns it into a signed token. */
export interface Identity {
  userId: string;
  role: Role;
  tokenVersion: number;
}

const identityOf = (u: User): Identity => ({ userId: u.id, role: u.role, tokenVersion: u.tokenVersion });

export class AuthService {
  constructor(
    private readonly users: UserRepository,
    private readonly applications: ApplicationRepository,
    private readonly otp: OtpService,
    private readonly notifier: Notifier,
    private readonly tokenVersions: TokenVersionStore,
    private readonly clock: Clock,
    private readonly window: RegistrationWindow,
  ) {}

  /** Step 1 of registration: one code to the phone, one to the email. */
  async registerStart(phone: string, email: string): Promise<void> {
    assertWindowOpen(this.window, this.clock);
    if (await this.users.isPhoneOrEmailTaken(phone, email)) throw conflict('Phone or email is already registered');
    await Promise.all([this.otp.send(phone, 'sms', 'REGISTER'), this.otp.send(email, 'email', 'REGISTER')]);
  }

  /**
   * Step 2: both codes are checked first, then used up together with the account creation in one
   * transaction. A wrong email code doesn't waste the correct phone code; a crash creates nothing.
   */
  async registerVerify(input: { phone: string; email: string; phoneOtp: string; emailOtp: string }): Promise<Identity> {
    assertWindowOpen(this.window, this.clock);
    const [phoneChallenge, emailChallenge] = await Promise.all([
      this.otp.check(input.phone, 'REGISTER', input.phoneOtp),
      this.otp.check(input.email, 'REGISTER', input.emailOtp),
    ]);
    try {
      const user = await this.applications.transaction(async (tx) => {
        await this.otp.consume(tx, phoneChallenge);
        await this.otp.consume(tx, emailChallenge);
        return this.users.createCandidate(tx, input.phone, input.email);
      });
      logger.info('candidate registered', { userId: user.id, phone: maskPhone(input.phone) });
      return identityOf(user);
    } catch (err: any) {
      if (err?.code === 'P2002') throw conflict('Phone or email is already registered'); // lost a race
      throw err;
    }
  }

  /** Answers the same whether or not the phone is registered, so numbers can't be probed. */
  async loginStart(phone: string): Promise<void> {
    const user = await this.users.findByPhone(phone);
    if (user?.role === 'candidate') await this.otp.send(phone, 'sms', 'LOGIN');
  }

  async loginVerify(phone: string, code: string): Promise<Identity> {
    const user = await this.users.findByPhone(phone);
    if (!user) throw badRequest('Code expired or not requested, ask for a new one');
    const challenge = await this.otp.check(phone, 'LOGIN', code);
    await this.applications.transaction((tx) => this.otp.consume(tx, challenge));
    return identityOf(user);
  }

  /** Same error for unknown user and wrong password, so usernames can't be probed. */
  async staffLogin(username: string, password: string): Promise<Identity> {
    const user = await this.users.findByUsername(username);
    if (!user?.passwordHash || !(await verifyPassword(password, user.passwordHash))) throw unauthorized('Wrong username or password');
    return identityOf(user);
  }

  async changePhoneStart(userId: string, newPhone: string): Promise<void> {
    const owner = await this.users.findByPhone(newPhone);
    if (owner) throw conflict(owner.id === userId ? 'This is already your phone number' : 'Phone is already registered');
    await this.otp.send(newPhone, 'sms', 'CHANGE_PHONE');
  }

  /**
   * Proves the new number, then switches it and revokes every existing login.
   * The new token version is published to Redis BEFORE the database commit: if the commit then
   * fails, the user only has to log in again; the reverse order could leave old tokens working.
   */
  async changePhoneVerify(userId: string, newPhone: string, code: string): Promise<void> {
    const user = await this.users.findById(userId);
    if (!user?.phone) throw unauthorized();
    const challenge = await this.otp.check(newPhone, 'CHANGE_PHONE', code);
    await this.tokenVersions.set(userId, user.tokenVersion + 1);
    try {
      await this.applications.transaction(async (tx) => {
        await this.otp.consume(tx, challenge);
        await this.users.changePhone(tx, userId, newPhone);
      });
    } catch (err: any) {
      if (err?.code === 'P2002') throw conflict('Phone is already registered');
      throw err;
    }
    // Tell the old number and the email, in case this wasn't the candidate.
    await Promise.all([
      this.notifier.send('sms', user.phone, 'Your ParikshaHub phone number was changed. If this was not you, contact the helpdesk.'),
      user.email ? this.notifier.send('email', user.email, 'Your ParikshaHub phone number was changed.') : undefined,
    ]);
  }

  /** Demo accounts for each staff role (idempotent). */
  async ensureDemoStaff(password: string): Promise<void> {
    const hash = await hashPassword(password);
    await Promise.all([
      this.users.upsertStaff('admin', 'admin', hash),
      this.users.upsertStaff('hub1', 'hub', hash),
      this.users.upsertStaff('dept1', 'department', hash),
      this.users.upsertStaff('centre1', 'centre', hash),
    ]);
  }
}
