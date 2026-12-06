import { request } from './client';
import type { LoginResponse, OtpStart } from './types';

export const authApi = {
  registerStart: (phone: string, email: string) => request<OtpStart>('/auth/register/start', { method: 'POST', body: { phone, email } }),
  registerVerify: (phone: string, email: string, phoneOtp: string, emailOtp: string) =>
    request<LoginResponse>('/auth/register/verify', { method: 'POST', body: { phone, email, phoneOtp, emailOtp } }),
  loginStart: (phone: string) => request<OtpStart>('/auth/login/start', { method: 'POST', body: { phone } }),
  loginVerify: (phone: string, otp: string) => request<LoginResponse>('/auth/login/verify', { method: 'POST', body: { phone, otp } }),
  staffLogin: (username: string, password: string) => request<LoginResponse>('/auth/staff/login', { method: 'POST', body: { username, password } }),
};
