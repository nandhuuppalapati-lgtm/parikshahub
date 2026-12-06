import { request } from 'node:http';

// Fault injection: kill and start containers through the Docker Engine API on the mounted socket
// (only the "tools" container gets /var/run/docker.sock, and only for test runs).

const SOCKET = process.env.DOCKER_SOCKET ?? '/var/run/docker.sock';
const PROJECT = process.env.COMPOSE_PROJECT ?? 'parikshahub';

function docker(method: string, path: string): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: SOCKET, method, path }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        let body: any = data;
        try { body = JSON.parse(data); } catch { /* empty body */ }
        resolve({ status: res.statusCode ?? 0, body });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

/** Containers of one compose service (all its replicas), running or not. */
async function containersOf(service: string): Promise<{ Id: string; State: string }[]> {
  const filters = encodeURIComponent(JSON.stringify({
    label: [`com.docker.compose.project=${PROJECT}`, `com.docker.compose.service=${service}`],
  }));
  const res = await docker('GET', `/containers/json?all=true&filters=${filters}`);
  return res.body as { Id: string; State: string }[];
}

/**
 * Take the service down and keep it down: an operator-style stop (immediate, t=0), which the restart
 * policy respects. Use this to prove something works WITHOUT the service.
 */
export async function stopService(service: string): Promise<number> {
  const list = (await containersOf(service)).filter((c) => c.State === 'running');
  await Promise.all(list.map((c) => docker('POST', `/containers/${c.Id}/stop?t=0`)));
  return list.length;
}

/**
 * SIGKILL every replica of the service: no graceful shutdown, like a crash. The restart policy then
 * brings it back by itself, as it would after a real crash.
 */
export async function killService(service: string): Promise<number> {
  const list = (await containersOf(service)).filter((c) => c.State === 'running');
  await Promise.all(list.map((c) => docker('POST', `/containers/${c.Id}/kill?signal=SIGKILL`)));
  return list.length;
}

/**
 * A crash and the orchestrator bringing the service back: SIGKILL, a short outage, start again.
 * (Docker does not apply the restart policy to a container killed through its API, so the runner
 * plays the orchestrator.) Returns how many containers were killed.
 */
export async function crashAndRecover(service: string, downMs = 2000): Promise<number> {
  const killed = await killService(service);
  await new Promise((r) => setTimeout(r, downMs));
  await startService(service);
  return killed;
}

export async function startService(service: string): Promise<void> {
  const list = await containersOf(service);
  await Promise.all(list.filter((c) => c.State !== 'running').map((c) => docker('POST', `/containers/${c.Id}/start`)));
}

export async function runningCount(service: string): Promise<number> {
  return (await containersOf(service)).filter((c) => c.State === 'running').length;
}
