import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Check,
  ChevronUp,
  Copy,
  ExternalLink,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';

import { PopupDetails } from '@/shared/ui';
import type { CodexQuotaWindow } from '@/shared/types';
import { formatQuotaDuration } from '@/shared/utils';
import { api, ApiRequestError, readApiJson } from '@/shared/api';

type CodexQuota = {
  windows: CodexQuotaWindow[];
  resetCards?: { availableCount: number; expirations: (number | null)[] };
};

type CodexAccountSummary = {
  slot: string;
  email: string | null;
  plan: string | null;
  accountId: string | null;
  authMode: 'chatgpt' | 'api_key' | 'unknown';
  active: boolean;
};

type CodexAccountsState = {
  activeSlot: string | null;
  activeEmail: string | null;
  accounts: CodexAccountSummary[];
};

type CodexDeviceLoginStatus = {
  loginId: string;
  status: 'starting' | 'pending' | 'completed' | 'failed' | 'cancelled';
  verificationUrl: string | null;
  userCode: string | null;
  slot: string | null;
  email: string | null;
  error: string | null;
};

const QUOTA_REFRESH_MS = 60_000;
const DEVICE_LOGIN_POLL_MS = 2_000;

function isCloudCliAndroid(): boolean {
  return typeof navigator !== 'undefined' && /CloudCLIAndroid\//.test(navigator.userAgent);
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea copy when clipboard API rejects after an async hop.
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    return copied;
  } catch {
    return false;
  }
}

type SidebarCodexQuotaProps = {
  selectedCodexSessionId?: string | null;
};

/** Used by SidebarFooter to show the host Codex account's quota windows, reset cards, and account switcher. */
export default function SidebarCodexQuota({ selectedCodexSessionId = null }: SidebarCodexQuotaProps = {}) {
  const { t, i18n } = useTranslation('sidebar');
  // Keep the last response visible during a refresh. An empty result indicates unavailable quota.
  const [quota, setQuota] = useState<CodexQuota | null>(null);
  // Tracks saved local Codex account slots and which slot is currently active for quick switching.
  const [accountsState, setAccountsState] = useState<CodexAccountsState | null>(null);
  // Prevents concurrent account switch requests and drives the button loading state.
  const [isSwitching, setIsSwitching] = useState(false);
  // Tracks manual quota refresh requests so the retry icon spins while re-fetching.
  const [isRefreshingQuota, setIsRefreshingQuota] = useState(false);
  // Prevents duplicate device-login starts while waiting for codex CLI to emit the one-time code.
  const [isStartingLogin, setIsStartingLogin] = useState(false);
  // Holds the active device-code login prompt so the user can authorize a new account from any browser.
  const [deviceLogin, setDeviceLogin] = useState<CodexDeviceLoginStatus | null>(null);
  // Briefly confirms the device code was copied to the clipboard.
  const [copiedCode, setCopiedCode] = useState(false);
  // Tracks whether the current device-login code was auto-copied before jumping to the browser.
  const [autoCopiedCode, setAutoCopiedCode] = useState(false);
  // Displays transient success feedback after saving or switching an account.
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  // Displays actionable error feedback when switching, deleting, or starting login fails.
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Tracks a slot whose live Codex terminal reconnect was blocked so the user can force-restart it in one click.
  const [switchRetry, setSwitchRetry] = useState<{ slot: string; force: boolean } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const quotaInFlightRef = useRef(false);

  const fetchQuota = useCallback(async (force = false) => {
    const signal = abortRef.current?.signal;
    if (!signal || signal.aborted) return;
    if (!force && (document.hidden || quotaInFlightRef.current)) return;
    quotaInFlightRef.current = true;
    try {
      const response = await api.providers.codexQuota(signal);
      const { data } = await readApiJson<{ data: CodexQuota }>(response);
      if (!signal.aborted) setQuota(data);
    } catch {
      if (!signal.aborted) setQuota({ windows: [] });
    } finally {
      quotaInFlightRef.current = false;
    }
  }, []);

  const fetchAccounts = useCallback(async () => {
    const signal = abortRef.current?.signal;
    if (!signal || signal.aborted) return;
    try {
      const response = await api.providers.codexAccounts(signal);
      const { data } = await readApiJson<{ data: CodexAccountsState }>(response);
      if (!signal.aborted) setAccountsState(data);
    } catch {
      // Keep existing account list or omit switcher controls when the endpoint is unavailable.
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    abortRef.current = controller;

    const refreshAll = () => {
      void fetchQuota(false);
      if (!document.hidden) {
        void fetchAccounts();
      }
    };

    const handleAccountChanged = () => {
      void fetchAccounts();
      void fetchQuota(true);
    };

    void fetchQuota(false);
    void fetchAccounts();
    const interval = window.setInterval(refreshAll, QUOTA_REFRESH_MS);
    document.addEventListener('visibilitychange', refreshAll);
    window.addEventListener('focus', refreshAll);
    window.addEventListener('cloudcli:codex-account-changed', handleAccountChanged);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refreshAll);
      window.removeEventListener('focus', refreshAll);
      window.removeEventListener('cloudcli:codex-account-changed', handleAccountChanged);
    };
  }, [fetchAccounts, fetchQuota]);

  useEffect(() => {
    if (!deviceLogin || (deviceLogin.status !== 'pending' && deviceLogin.status !== 'starting')) {
      return;
    }

    const pollController = new AbortController();
    const poll = async () => {
      try {
        const response = await api.providers.codexAccountLoginStatus(deviceLogin.loginId, pollController.signal);
        const { data } = await readApiJson<{ data: CodexDeviceLoginStatus }>(response);
        if (pollController.signal.aborted) return;
        if (data.status === 'completed') {
          setDeviceLogin(null);
          setErrorMessage(null);
          setNoticeMessage(t('codexQuota.deviceLoginSaved', { slot: data.slot ?? '' }));
          await fetchAccounts();
          await fetchQuota(true);
        } else if (data.status === 'failed' || data.status === 'cancelled') {
          setDeviceLogin(null);
          if (data.status === 'failed') {
            setErrorMessage(data.error || t('codexQuota.deviceLoginFailed'));
          }
        } else {
          setDeviceLogin(data);
        }
      } catch {
        // Ignore transient poll errors while waiting for browser authorization.
      }
    };

    const handleReturnPoll = () => {
      if (!document.hidden) {
        void poll();
      }
    };

    const timer = window.setInterval(() => { void poll(); }, DEVICE_LOGIN_POLL_MS);
    document.addEventListener('visibilitychange', handleReturnPoll);
    window.addEventListener('focus', handleReturnPoll);
    return () => {
      pollController.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleReturnPoll);
      window.removeEventListener('focus', handleReturnPoll);
    };
  }, [deviceLogin, fetchAccounts, fetchQuota, t]);

  const handleSwitch = async (slot?: string, force = false) => {
    if (isSwitching) return;
    setIsSwitching(true);
    setErrorMessage(null);
    setNoticeMessage(null);
    setSwitchRetry(null);
    try {
      const reconnect = Boolean(slot && selectedCodexSessionId);
      const response = slot && selectedCodexSessionId
        ? (force
          ? await api.switchTerminalAccount(selectedCodexSessionId, slot, { force: true })
          : await api.switchTerminalAccount(selectedCodexSessionId, slot))
        : await api.providers.switchCodexAccount(slot);
      const { data } = await readApiJson<{ data: CodexAccountsState }>(response);
      if (slot && data.activeSlot !== slot) throw new Error(t('codexQuota.switchFailed'));
      setAccountsState(data);

      if (reconnect) {
        window.dispatchEvent(new Event('cloudcli:codex-terminal-reconnected'));
      }
      await fetchQuota(true);
    } catch (error) {
      const code = error instanceof ApiRequestError ? error.code : null;
      if (code === 'CODEX_ACCOUNT_NATIVE_REQUIRED') {
        setErrorMessage(t('codexQuota.switchNativeRequired'));
      } else if (slot && selectedCodexSessionId && code === 'CODEX_ACCOUNT_RECONNECT_FAILED') {
        setSwitchRetry({ slot, force: false });
        setErrorMessage(t('codexQuota.switchReconnectFailed'));
        await Promise.all([fetchAccounts(), fetchQuota(true)]);
      } else if (slot && selectedCodexSessionId && !force && code === 'CODEX_ACCOUNT_TERMINAL_BUSY') {
        setSwitchRetry({ slot, force: true });
        setErrorMessage(t('codexQuota.switchTerminalBusy'));
      } else {
        setErrorMessage(error instanceof Error ? error.message : t('codexQuota.switchFailed'));
      }
    } finally {
      setIsSwitching(false);
    }
  };

  const handleStartDeviceLogin = async () => {
    if (isStartingLogin) return;
    setIsStartingLogin(true);
    setErrorMessage(null);
    setNoticeMessage(null);
    setCopiedCode(false);
    setAutoCopiedCode(false);

    // Pre-open a tab synchronously on Web to satisfy browser popup blockers; skip on Android
    // WebView where single-window mode would replace the active CloudCLI frame with about:blank.
    const androidApp = isCloudCliAndroid();
    let popup: Window | null = null;
    if (!androidApp) {
      try {
        popup = window.open('', '_blank');
      } catch {
        popup = null;
      }
    }

    try {
      const response = await api.providers.startCodexAccountLogin();
      const { data } = await readApiJson<{ data: CodexDeviceLoginStatus }>(response);
      setDeviceLogin(data);

      if (data.userCode) {
        const copied = await copyTextToClipboard(data.userCode);
        if (copied) {
          setCopiedCode(true);
          setAutoCopiedCode(true);
        }
      }

      if (data.verificationUrl) {
        if (androidApp) {
          // Android WebView intercepts external https URLs via ACTION_VIEW while keeping the app intact.
          window.open(data.verificationUrl, '_blank', 'noopener,noreferrer');
        } else if (popup && !popup.closed) {
          popup.opener = null;
          popup.location.replace(data.verificationUrl);
        } else {
          window.open(data.verificationUrl, '_blank', 'noopener,noreferrer');
        }
      } else if (popup && !popup.closed) {
        popup.close();
      }
    } catch (error) {
      if (popup && !popup.closed) {
        popup.close();
      }
      setErrorMessage(error instanceof Error ? error.message : t('codexQuota.deviceLoginFailed'));
    } finally {
      setIsStartingLogin(false);
    }
  };

  const handleCancelDeviceLogin = async () => {
    if (!deviceLogin) return;
    const loginId = deviceLogin.loginId;
    setDeviceLogin(null);
    setAutoCopiedCode(false);
    try {
      await api.providers.cancelCodexAccountLogin(loginId);
    } catch {
      // Ignore cancel errors if the login already finished.
    }
  };

  const handleCopyCode = async () => {
    if (!deviceLogin?.userCode) return;
    const copied = await copyTextToClipboard(deviceLogin.userCode);
    if (copied) {
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2_000);
    }
  };

  const handleDeleteAccount = async (slot: string) => {
    setErrorMessage(null);
    setNoticeMessage(null);
    try {
      const response = await api.providers.deleteCodexAccount(slot);
      const { data } = await readApiJson<{ data: CodexAccountsState }>(response);
      setAccountsState(data);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : t('codexQuota.deleteFailed'));
    }
  };

  const handleManualRefresh = async () => {
    if (isRefreshingQuota) return;
    setIsRefreshingQuota(true);
    try {
      await Promise.all([fetchQuota(true), fetchAccounts()]);
    } finally {
      setIsRefreshingQuota(false);
    }
  };

  const accounts = accountsState?.accounts ?? [];
  const activeSlot = accountsState?.activeSlot ?? null;

  const [apiBalance, setApiBalance] = useState<{ status: string; balance: { amount: number; currency: string; checkedAt: string } | null } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    async function refreshBalance() {
      try {
        const response = await api.openAiBalance(controller.signal);
        if (response.ok) {
          const snapshot = await response.json();
          if (!controller.signal.aborted) setApiBalance(snapshot);
        }
      } catch {
        if (!controller.signal.aborted) setApiBalance(previous => previous && { ...previous, status: 'unavailable' });
      }
    }
    void refreshBalance();
    const interval = window.setInterval(refreshBalance, 300_000);
    return () => {
      controller.abort();
      window.clearInterval(interval);
    };
  }, []);

  if (quota === null && accountsState === null && apiBalance === null) return null;
  const windows = quota?.windows ?? [];
  const resetCards = quota?.resetCards;
  const hasQuotaData = windows.length > 0 || Boolean(resetCards);

  const locale = i18n.resolvedLanguage || i18n.language;
  const percent = new Intl.NumberFormat(locale, { style: 'percent' });
  const dateTime = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

  const expiryTime = new Intl.DateTimeFormat(locale, {
    year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  });
  const orderedWindows = [...windows].sort(
    (a, b) => (a.durationMinutes ?? Number.POSITIVE_INFINITY) - (b.durationMinutes ?? Number.POSITIVE_INFINITY),
  );

  return (
    <PopupDetails className="group relative mb-1 text-xs">
      <summary className="flex min-h-9 cursor-pointer list-none flex-col justify-center gap-1 rounded-lg px-2 py-1.5 hover:bg-accent [&::-webkit-details-marker]:hidden">
        <div className="flex w-full items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate font-medium text-foreground">
            {t('codexQuota.title')}
            {activeSlot && (
              <span className="ml-1.5 inline-flex items-center rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                {activeSlot}
              </span>
            )}
          </span>
          {!hasQuotaData && quota !== null && (
            <span className="shrink-0 text-muted-foreground">{t('codexQuota.unavailableShort')}</span>
          )}
          <ChevronUp aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground group-open:rotate-180" />
        </div>
        {hasQuotaData && (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] tabular-nums text-muted-foreground">
            {orderedWindows.map((window, index) => (
              <span key={index} className="whitespace-nowrap">
                {formatQuotaDuration(window.durationMinutes, t)} · {t('codexQuota.remaining', { percent: percent.format(window.remainingPercent / 100) })}
              </span>
            ))}
            {resetCards && (
              <span className="whitespace-nowrap">
                {t('codexQuota.resetCardsCompact', { count: resetCards.availableCount })}
              </span>
            )}
          </div>
        )}
        {apiBalance && (
          <div className="text-[11px] tabular-nums text-muted-foreground" title={apiBalance.balance ? new Date(apiBalance.balance.checkedAt).toLocaleString() : undefined}>
            {t('codexQuota.apiBalance')} · {apiBalance.balance
              ? new Intl.NumberFormat(undefined, { style: 'currency', currency: apiBalance.balance.currency }).format(apiBalance.balance.amount)
              : t('codexQuota.unavailableShort')}
            {apiBalance.balance && apiBalance.status !== 'available' && ` · ${t('codexQuota.staleBalance')}`}
          </div>
        )}
      </summary>
      <div className="absolute inset-x-0 bottom-full z-40 mb-1 max-h-[50dvh] space-y-2.5 overflow-y-auto overscroll-contain rounded-xl border border-border bg-popover p-3 shadow-lg">
        {hasQuotaData ? (
          <>
            <ul className="space-y-1 text-muted-foreground">
              {orderedWindows.map(({ durationMinutes, remainingPercent, resetsAt }, index) => {
                const reset = resetsAt === null ? null : new Date(resetsAt * 1000);
                return (
                  <li key={index} className="flex flex-wrap items-baseline justify-between gap-x-2 tabular-nums">
                    <span className="whitespace-nowrap">
                      {formatQuotaDuration(durationMinutes, t)} · {t('codexQuota.remaining', { percent: percent.format(remainingPercent / 100) })}
                    </span>
                    {reset && (
                      <time className="whitespace-nowrap" dateTime={reset.toISOString()}>
                        {t('codexQuota.resetsAt', { time: dateTime.format(reset) })}
                      </time>
                    )}
                  </li>
                );
              })}
            </ul>
            {resetCards && (
              <div className="space-y-1 text-muted-foreground">
                <div className="font-medium text-foreground">{t('codexQuota.resetCards', { count: resetCards.availableCount })}</div>
                {resetCards.expirations.map((expiresAt, index) => {
                  const expiry = expiresAt === null ? null : new Date(expiresAt * 1000);
                  return (
                    <div key={index} className="tabular-nums">
                      {expiry
                        ? <time dateTime={expiry.toISOString()}>{t('codexQuota.cardExpiresAt', { time: expiryTime.format(expiry) })}</time>
                        : t('codexQuota.cardNeverExpires')}
                    </div>
                  );
                })}
                {resetCards.availableCount > resetCards.expirations.length && <div>{t('codexQuota.cardExpiryUnavailable')}</div>}
              </div>
            )}
          </>
        ) : (
          <div className="flex items-center justify-between gap-2 text-muted-foreground">
            <p>{t('codexQuota.unavailable')}</p>
            <button
              type="button"
              disabled={isRefreshingQuota}
              onClick={() => { void handleManualRefresh(); }}
              className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-foreground hover:bg-accent disabled:opacity-50"
            >
              <RefreshCw aria-hidden="true" className={isRefreshingQuota ? 'h-3 w-3 animate-spin' : 'h-3 w-3'} />
              {t('codexQuota.refreshQuota')}
            </button>
          </div>
        )}

        {accountsState !== null && (
          <div className="space-y-2 border-t border-border/60 pt-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-foreground">{t('codexQuota.accountsTitle')}</span>
              <button
                type="button"
                disabled={isStartingLogin || Boolean(deviceLogin)}
                onClick={() => { void handleStartDeviceLogin(); }}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-accent disabled:opacity-50"
              >
                {isStartingLogin ? (
                  <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
                ) : (
                  <Plus aria-hidden="true" className="h-3 w-3" />
                )}
                {t('codexQuota.addAccount')}
              </button>
            </div>

            {accounts.length > 0 && (
              <ul className="space-y-1">
                {accounts.map((account) => (
                  <li key={account.slot} className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={isSwitching || account.active}
                      onClick={() => { void handleSwitch(account.slot); }}
                      className={`flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                        account.active
                          ? 'bg-accent/70 text-foreground'
                          : 'text-muted-foreground hover:bg-accent hover:text-foreground'
                      }`}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate font-medium text-foreground">{account.slot}</span>
                          {account.plan && (
                            <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] uppercase text-muted-foreground">
                              {account.plan}
                            </span>
                          )}
                          {account.active && (
                            <span className="shrink-0 text-[10px] font-medium text-primary">
                              {t('codexQuota.currentAccount')}
                            </span>
                          )}
                        </span>
                        {account.email && (
                          <span className="block truncate text-[11px] text-muted-foreground">{account.email}</span>
                        )}
                      </span>
                      {account.active && <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-primary" />}
                    </button>
                    {!account.active && (
                      <button
                        type="button"
                        aria-label={t('codexQuota.removeAccount', { slot: account.slot })}
                        onClick={() => { void handleDeleteAccount(account.slot); }}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      >
                        <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}

            {accounts.length <= 1 && !deviceLogin && (
              <p className="text-[11px] text-muted-foreground">{t('codexQuota.onlyOneAccountHint')}</p>
            )}

            {deviceLogin && (
              <div className="space-y-2 rounded-lg border border-border bg-muted/40 p-2.5">
                <div className="font-medium text-foreground">{t('codexQuota.deviceLoginTitle')}</div>
                <p className="text-[11px] text-muted-foreground">
                  {autoCopiedCode ? t('codexQuota.deviceLoginAutoCopiedHint') : t('codexQuota.deviceLoginHint')}
                </p>
                {deviceLogin.userCode && (
                  <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-1.5">
                    <code className="select-all font-mono text-sm font-semibold tracking-wider text-foreground">
                      {deviceLogin.userCode}
                    </code>
                    <button
                      type="button"
                      onClick={() => { void handleCopyCode(); }}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                    >
                      {copiedCode ? <Check aria-hidden="true" className="h-3 w-3 text-primary" /> : <Copy aria-hidden="true" className="h-3 w-3" />}
                      {copiedCode ? t('codexQuota.deviceLoginCopied') : t('codexQuota.deviceLoginCopy')}
                    </button>
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {deviceLogin.verificationUrl && (
                    <a
                      href={deviceLogin.verificationUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-md bg-primary px-2 py-1 text-[11px] font-medium text-primary-foreground hover:opacity-90"
                    >
                      <ExternalLink aria-hidden="true" className="h-3 w-3" />
                      {t('codexQuota.deviceLoginOpen')}
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => { void handleCancelDeviceLogin(); }}
                    className="rounded-md px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    {t('codexQuota.deviceLoginCancel')}
                  </button>
                </div>
                <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
                  <span>{t('codexQuota.deviceLoginWaiting')}</span>
                </div>
              </div>
            )}

            {noticeMessage && <p className="text-[11px] text-primary">{noticeMessage}</p>}
            {errorMessage && (
              <div className="space-y-1.5">
                <p className="text-[11px] text-destructive">{errorMessage}</p>
                {switchRetry && !isSwitching && (
                  <button
                    type="button"
                    onClick={() => { void handleSwitch(switchRetry.slot, switchRetry.force); }}
                    className="rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium text-foreground hover:bg-accent"
                  >
                    {t(switchRetry.force ? 'codexQuota.forceSwitchRetry' : 'codexQuota.reconnectSwitchRetry')}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </PopupDetails>
  );
}
