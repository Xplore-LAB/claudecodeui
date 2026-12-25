import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { WebSocket } from 'ws';

const billingUrl = 'https://platform.openai.com/settings/organization/billing/overview';
const profile = join(process.cwd(), '.tmp/replacement-resume-check/chrome-agy');
type Balance = { amount: number; currency: string; checkedAt: string };
let cached: Balance | undefined;
let active: Promise<Balance | undefined> | undefined;

async function captureBalance(): Promise<Balance | undefined> {
  const port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return;
  const origin = '127.0.0.1:' + port;
  const response = await fetch('http://' + origin + '/json/list', { signal: AbortSignal.timeout(2000) });
  if (!response.ok) return;
  const tabs = await response.json() as { type: string; url: string; webSocketDebuggerUrl: string }[];
  const tab = tabs.find(entry => entry.type === 'page' && entry.url === billingUrl);
  if (!tab) return;
  const target = new URL(tab.webSocketDebuggerUrl);
  if (target.protocol !== 'ws:' || target.host !== origin || !target.pathname.startsWith('/devtools/page/')) return;

  return new Promise(resolve => {
    const socket = new WebSocket(target, { maxPayload: 1024 * 1024 });
    let creditRequest: string | undefined;
    const timer = setTimeout(() => finish(), 9000);

    function finish(balance?: Balance) {
      clearTimeout(timer);
      resolve(balance);
      socket.close();
    }

    socket.on('error', () => finish());
    socket.on('close', () => { clearTimeout(timer); resolve(undefined); });
    socket.once('open', () => socket.send(JSON.stringify({ id: 1, method: 'Network.enable' })));
    socket.on('message', data => {
      try {
        const message = JSON.parse(data.toString());
        if (message.id === 1) {
          socket.send(JSON.stringify({ id: 2, method: 'Page.reload', params: { ignoreCache: true } }));
        }
        if (message.method === 'Network.responseReceived') {
          const response = message.params.response;
          if (response.status === 200 && response.url === 'https://api.openai.com/v1/dashboard/billing/credit_grants') {
            creditRequest = message.params.requestId;
          }
        }
        if (message.method === 'Network.loadingFinished' && creditRequest === message.params.requestId) {
          socket.send(JSON.stringify({ id: 3, method: 'Network.getResponseBody', params: { requestId: creditRequest } }));
        }
        if (message.id === 3 && typeof message.result?.body === 'string') {
          const payload = JSON.parse(message.result.body);
          const amount = payload.total_available;
          if (typeof amount === 'number' && Number.isFinite(amount)) {
            finish({ amount, currency: 'USD', checkedAt: new Date().toISOString() });
          }
        }
      } catch {
        finish();
      }
    });
  });
}

/** Used by the owner-only remote-browser route to publish a short-lived balance snapshot. */
export async function getOpenAiBalance() {
  if (cached && Date.now() - Date.parse(cached.checkedAt) < 300_000) {
    return { status: 'available', balance: cached };
  }
  active ??= captureBalance().catch(() => undefined).finally(() => { active = undefined; });
  const result = await active;
  if (result) cached = result;
  return { status: result ? 'available' : 'unavailable', balance: cached ?? null };
}
