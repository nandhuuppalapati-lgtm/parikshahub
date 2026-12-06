// HTTP only: every call goes to the gateway under /api. Errors arrive as { error: { message } }
// and are thrown as ApiError so screens can show the server's message.

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export interface RequestOptions {
  method?: string;
  body?: unknown;
  token?: string;
  file?: File;
}

export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let body: BodyInit | undefined;
  if (opts.file) {
    headers['content-type'] = opts.file.type;
    body = opts.file;
  } else if (opts.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  const res = await fetch(`/api${path}`, { method: opts.method ?? 'GET', headers, body });
  const text = await res.text();
  const data = text ? safeJson(text) : {};
  if (!res.ok) throw new ApiError(res.status, data?.error?.message ?? `Request failed (${res.status})`);
  return data as T;
}

/** Fetches a protected file and opens it in a new tab. */
export async function openFile(path: string, token: string): Promise<void> {
  const res = await fetch(`/api${path}`, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new ApiError(res.status, safeJson(await res.text())?.error?.message ?? 'Download failed');
  window.open(URL.createObjectURL(await res.blob()), '_blank', 'noopener');
}

function safeJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}
