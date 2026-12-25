import { useEffect, useRef, useState } from 'react';
import { Loader2, UserRoundCog } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { PromptInputButton } from '@/modules/chat/composer/PromptInput';
import { api, ApiRequestError, readApiJson } from '@/shared/api';
import type { CodexQuotaWindow } from '@/shared/types';
import { formatQuotaDuration } from '@/shared/utils';
import { Button } from '@/shared/ui';
import { ComposerDialog } from '@/modules/chat/composer/ComposerDialog';

type Account = { slot: string; email: string | null; plan?: string | null; active: boolean };

function ServerQuota() {
  const { t, i18n } = useTranslation('sidebar');
  const { t: chat } = useTranslation('chat');
  // Null means the server quota request is still in progress.
  const [windows, setWindows] = useState<CodexQuotaWindow[] | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function refresh() {
      try {
        const response = await api.providers.codexQuota(signal);
        const { data } = await readApiJson<{ data: { windows: CodexQuotaWindow[] } }>(response);
        if (!signal.aborted) setWindows(data.windows ?? []);
      } catch {
        if (!signal.aborted) setWindows([]);
      }
    }
    void refresh();
    return () => controller.abort();
  }, []);
  const percent = new Intl.NumberFormat(i18n.language, { style: 'percent' });
  return (
    <section className="space-y-2 rounded-xl bg-muted/60 px-3 py-2 text-xs">
      <div className="font-medium">{chat('terminalAccount.serverAccount')} · {t('codexQuota.title')}</div>
      {windows === null ? chat('terminalAccount.loading') : !windows.length && t('codexQuota.unavailable')}
      {windows?.map(({ durationMinutes, remainingPercent }, index) => (
        <div key={index} className="flex items-center gap-3">
          <span>{formatQuotaDuration(durationMinutes, t)}</span>
          <div aria-hidden className="h-1.5 flex-1 overflow-hidden rounded-full bg-border">
            <div className="h-full rounded-full bg-primary" style={{ width: Math.min(100, Math.max(0, remainingPercent)) + '%' }} />
          </div>
          <span className="tabular-nums">{t('codexQuota.remaining', { percent: percent.format(remainingPercent / 100) })}</span>
        </div>
      ))}
    </section>
  );
}

/** Used in the Codex composer to choose an account and reconnect this conversation. */
export default function CodexAccountSwitch({ sessionId, busy, onSwitchingChange, onConnected }: {
  sessionId: string;
  busy: boolean;
  onSwitchingChange: (switching: boolean) => void;
  onConnected?: () => void;
}) {
  const { t } = useTranslation('chat');
  // A closed picker can be reopened to fetch current account labels again.
  const [open, setOpen] = useState(false);
  // Null represents a list request in flight.
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  // Keep the confirmation visible after the terminal reconnects.
  const [message, setMessage] = useState('');
  // Identifies the account being connected and disables repeat submissions.
  const [pending, setPending] = useState<string | null>(null);
  // Tracks a slot blocked by a busy or stuck terminal so the user can force-reconnect in one click.
  const [forceRetrySlot, setForceRetrySlot] = useState<string | null>(null);
  // Lets the user unlock force-switching when the terminal status stays stuck in busy mode.
  const [forceMode, setForceMode] = useState(false);
  const pendingRef = useRef(false);
  const label = t('terminalAccount.title');

  async function show() {
    setOpen(true);
    setAccounts(null);
    setMessage('');
    setForceRetrySlot(null);
    setForceMode(false);
    try {
      const response = await api.providers.codexAccounts();
      const { data } = await readApiJson<{ data: { accounts: Account[] } }>(response);
      setAccounts(data.accounts);
    } catch {
      setAccounts([]);
      setMessage(t('terminalAccount.unavailable'));
    }
  }

  async function select(slot: string, force = false) {
    if ((!force && busy) || pendingRef.current) return;
    pendingRef.current = true;
    setPending(slot);
    setMessage('');
    setForceRetrySlot(null);
    onSwitchingChange(true);
    try {
      const response = force
        ? await api.switchTerminalAccount(sessionId, slot, { force: true })
        : await api.switchTerminalAccount(sessionId, slot);
      const { data } = await readApiJson<{ data: { accounts: Account[]; activeSlot: string } }>(response);
      if (data.activeSlot !== slot) throw new Error('Account switch was not confirmed');
      setAccounts(data.accounts);
      setForceMode(false);
      setMessage(t('terminalAccount.connected'));
      window.dispatchEvent(new Event('cloudcli:codex-account-changed'));
      onConnected?.();
    } catch (error) {
      const code = error instanceof ApiRequestError ? error.code : null;
      if (!force && (code === 'CODEX_ACCOUNT_TERMINAL_BUSY' || code === 'CODEX_ACCOUNT_RECONNECT_FAILED')) {
        setForceRetrySlot(slot);
      }
      setMessage(t(code === 'CODEX_ACCOUNT_TERMINAL_BUSY' ? 'terminalAccount.busy'
        : code === 'CODEX_ACCOUNT_RECONNECT_FAILED' ? 'terminalAccount.reconnectFailed'
        : code === 'CODEX_ACCOUNT_NATIVE_REQUIRED' ? 'terminalAccount.nativeRequired'
        : 'terminalAccount.failed'));
    } finally {
      pendingRef.current = false;
      setPending(null);
      onSwitchingChange(false);
    }
  }

  return <>
    <PromptInputButton aria-label={label} tooltip={{ content: label }} onClick={() => void show()}>
      <UserRoundCog aria-hidden />
    </PromptInputButton>
    <ComposerDialog open={open} onOpenChange={setOpen} title={label} busy={pending !== null}>
      <p className="text-sm leading-relaxed text-muted-foreground">{t('terminalAccount.description')}</p>
      {open && !pending && <ServerQuota />}
      {busy && !pending && !forceMode && (
        <div className="space-y-1.5">
          <p role="status" className="text-sm text-muted-foreground">{t('terminalAccount.busy')}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => setForceMode(true)}>
            {t('terminalAccount.unlockForce')}
          </Button>
        </div>
      )}
      {forceMode && !pending && (
        <p role="status" className="text-sm text-amber-600 dark:text-amber-400">{t('terminalAccount.forceUnlocked')}</p>
      )}
      {accounts === null && <p role="status" className="text-sm">{t('terminalAccount.loading')}</p>}
      {accounts?.length === 0 && !message && <p className="text-sm">{t('terminalAccount.empty')}</p>}
      <div className="space-y-2">
        {accounts?.map(account => (
          <Button key={account.slot} type="button" variant="outline"
            className="flex h-auto min-h-12 w-full justify-between gap-3 whitespace-normal rounded-lg px-3 py-2 text-start shadow-none"
            disabled={(busy && !forceMode) || pending !== null} onClick={() => void select(account.slot, forceMode)}>
            <span className="min-w-0 break-words">
              <span className="flex flex-wrap items-center gap-1.5">
                <span>{account.email ?? account.slot}</span>
                {account.plan && (
                  <span className="rounded bg-muted px-1 py-0.5 text-[10px] font-medium uppercase text-muted-foreground">
                    {account.plan}
                  </span>
                )}
              </span>
              {account.email && accounts.some(other => other.slot !== account.slot && other.email === account.email) && (
                <span className="block text-xs font-normal text-muted-foreground">{account.slot}</span>
              )}
            </span>
            {pending === account.slot ? <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
              : account.active ? <span className="shrink-0 rounded-md bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary">{t('terminalAccount.serverAccount')}</span> : null}
          </Button>
        ))}
      </div>
      {message && (
        <div className="space-y-2">
          <p role="status" className="text-sm">{message}</p>
          {forceRetrySlot && pending === null && (
            <Button type="button" variant="outline" size="sm" onClick={() => void select(forceRetrySlot, true)}>
              {t('terminalAccount.forceRetry')}
            </Button>
          )}
        </div>
      )}
    </ComposerDialog>
  </>;
}
