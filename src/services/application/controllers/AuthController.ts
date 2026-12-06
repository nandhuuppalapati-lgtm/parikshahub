import type { Request, Response } from 'express';
import { notFound } from '../../../shared/http/errors';
import type { OtpTestSink } from '../adapters/Notifier';
import type { AuthService } from '../domain/AuthService';
import {
  loginStartSchema, loginVerifySchema, registerStartSchema, registerVerifySchema, staffLoginSchema, testOtpQuerySchema,
} from '../validators';

/** Login and registration steps. Successful logins answer { identity }; the gateway signs the token. */
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly testSink?: OtpTestSink) {}

  registerStart = async (req: Request, res: Response) => {
    const { phone, email } = registerStartSchema.parse(req.body);
    await this.auth.registerStart(phone, email);
    res.status(202).json({ sent: true, ...(await this.demoCodes({ phone, email }, 'REGISTER')) });
  };

  /**
   * Demo environments only (the test sink exists only with test controls on): SMS and email are
   * simulated, so the codes are returned to let anyone try the portal. Never present in production.
   */
  private async demoCodes(destinations: Record<string, string>, purpose: string) {
    if (!this.testSink) return {};
    const entries = await Promise.all(Object.entries(destinations).map(async ([k, d]) => [k, await this.testSink!.read(d, purpose)]));
    return { demoCodes: Object.fromEntries(entries) };
  }

  registerVerify = async (req: Request, res: Response) => {
    res.status(201).json({ identity: await this.auth.registerVerify(registerVerifySchema.parse(req.body)) });
  };

  loginStart = async (req: Request, res: Response) => {
    const { phone } = loginStartSchema.parse(req.body);
    await this.auth.loginStart(phone);
    res.status(202).json({ sent: true, ...(await this.demoCodes({ phone }, 'LOGIN')) });
  };

  loginVerify = async (req: Request, res: Response) => {
    const { phone, otp } = loginVerifySchema.parse(req.body);
    res.json({ identity: await this.auth.loginVerify(phone, otp) });
  };

  staffLogin = async (req: Request, res: Response) => {
    const { username, password } = staffLoginSchema.parse(req.body);
    res.json({ identity: await this.auth.staffLogin(username, password) });
  };

  /** Test-only (route exists only with test controls on): lets the scenario runner read an OTP. */
  testOtp = async (req: Request, res: Response) => {
    const { destination, purpose } = testOtpQuerySchema.parse(req.query);
    const code = await this.testSink?.read(destination, purpose);
    if (!code) throw notFound('No code');
    res.json({ code });
  };
}
