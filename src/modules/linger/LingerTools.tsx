import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { FormEvent } from 'react';
import { CalendarClock, ClipboardList, Cpu, Plug, Radio, UsersRound } from 'lucide-react';

import { api, readApiJson } from '@/shared/api';
import { Button, Input } from '@/shared/ui';
import { useLingerRequest } from '@/modules/linger/hooks/useLingerRequest';

type Routine = { id: string; name: string; instruction: string; enabled: boolean; next_run_at?: string };
type WorkItem = { id: string; title: string; state?: string; description?: string };
type Computer = {
  computer_id: string;
  display_name: string;
  status: string;
  runtimes: { type: string; status: string; models: { id?: string; label?: string; name?: string }[] }[];
};
type Agent = { actor: { id: string; display_name: string }; description: string; runtime: { model: string } };
type ConnectorCatalog = { provider_configured: boolean; apps: { key: string; display_name: string; availability: string }[] };

/** Used by LingerPage to list Room routines and schedule one-time reminders. */
export function LingerRoutines({ room }: { room: string }) {
  const { t, i18n } = useTranslation('common', { keyPrefix: 'linger' });
  const load = useCallback((signal: AbortSignal) => api.linger.routines(room, { signal }), [room]);
  const rows = useLingerRequest<{ items: Routine[] }>(load, 8000);
  return (
    <section className="space-y-4 rounded-2xl border border-border bg-card p-5">
      <h2 className="flex items-center gap-2 font-semibold"><CalendarClock className="h-5 w-5" />{t('conversationSchedule')}</h2>
      <ResourceForm fields={[
        { name: 'name', label: t('reminderName') },
        { name: 'instruction', label: t('reminderText') },
        { name: 'time', label: t('reminderTime'), type: 'datetime-local' },
      ]} submitLabel={t('createReminder')} submit={async form => {
        const time = new Date(String(form.get('time')));
        if (!Number.isFinite(time.getTime()) || time.getTime() <= Date.now()) throw new Error(t('futureTime'));
        await readApiJson(await api.linger.createReminder(room, String(form.get('name')).trim(),
          String(form.get('instruction')).trim(), time.toISOString(), Intl.DateTimeFormat().resolvedOptions().timeZone));
        rows.refresh();
      }} />
      {rows.error && <p role="alert" className="text-sm text-destructive">{rows.error}</p>}
      {rows.data?.items.length === 0 && <p className="text-sm text-muted-foreground">{t('emptyReminders')}</p>}
      <ul className="divide-y divide-border">
        {rows.data?.items.map(row => (
          <li key={row.id} className="py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium">{row.name}</span>
              <span className="text-xs text-muted-foreground">{row.enabled ? t('enabled') : t('inactiveOrFinished')}</span>
            </div>
            <p className="mt-1 break-words text-sm text-muted-foreground">{row.instruction}</p>
            {row.next_run_at && <time className="text-xs text-muted-foreground" dateTime={row.next_run_at}>{new Date(row.next_run_at).toLocaleString(i18n.resolvedLanguage)}</time>}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Used by LingerPage to list and create real Linger work items. */
export function LingerWorkItems({ tenant }: { tenant: string }) {
  const { t } = useTranslation('common', { keyPrefix: 'linger' });
  const load = useCallback((signal: AbortSignal) => api.linger.workItems(tenant, { signal }), [tenant]);
  const rows = useLingerRequest<{ items: WorkItem[] }>(load);
  return (
    <section className="space-y-4 rounded-2xl border border-border bg-card p-5">
      <h2 className="flex items-center gap-2 font-semibold"><ClipboardList className="h-5 w-5" />{t('workItems')}</h2>
      <ResourceForm fields={[{ name: 'title', label: t('workItemTitle') }]} submitLabel={t('addWorkItem')} submit={async form => {
        const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
        await readApiJson(await api.linger.createWorkItem(tenant, String(form.get('title')).trim(), key));
        rows.refresh();
      }} />
      {rows.error && <p role="alert" className="text-sm text-destructive">{rows.error}</p>}
      {rows.data?.items.length === 0 && <p className="text-sm text-muted-foreground">{t('emptyWorkItems')}</p>}
      <ul className="divide-y divide-border">
        {rows.data?.items.map(row => (
          <li key={row.id} className="py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium">{row.title}</span>
              {row.state && <span className="text-xs text-muted-foreground">{row.state}</span>}
            </div>
            {row.description && <p className="mt-1 break-words text-sm text-muted-foreground">{row.description}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Used by LingerPage to surface the runtime and the prerequisites of connected services. */
export function LingerStatusPanel({ tenant }: { tenant: string }) {
  const { t } = useTranslation('common', { keyPrefix: 'linger' });
  const loadComputers = useCallback((signal: AbortSignal) => api.linger.computers(tenant, { signal }), [tenant]);
  const loadAgents = useCallback((signal: AbortSignal) => api.linger.agents(tenant, { signal }), [tenant]);
  const loadConnectors = useCallback((signal: AbortSignal) => api.linger.connectors({ signal }), []);
  const loadVoice = useCallback((signal: AbortSignal) => api.linger.voicePolicy(tenant, { signal }), [tenant]);
  const computers = useLingerRequest<{ items: Computer[] }>(loadComputers, 10000);
  const agents = useLingerRequest<{ items: Agent[] }>(loadAgents);
  const connectors = useLingerRequest<ConnectorCatalog>(loadConnectors);
  const voice = useLingerRequest<{ live_enabled: boolean; soniox_key?: { source: string }; xai_key?: { source: string } }>(loadVoice);

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <section className="space-y-3 rounded-2xl border border-border bg-card p-5">
        <h2 className="flex items-center gap-2 font-semibold"><Cpu className="h-5 w-5" />{t('computersAndModels')}</h2>
        {computers.error && <p role="alert" className="text-sm text-destructive">{computers.error}</p>}
        {computers.data?.items.length === 0 && <p className="text-sm text-muted-foreground">{t('emptyComputers')}</p>}
        {computers.data?.items.map(computer => (
          <div key={computer.computer_id} className="rounded-xl border border-border p-3">
            <div className="flex justify-between gap-2">
              <span className="text-sm font-medium">{computer.display_name}</span>
              <span className="text-xs text-muted-foreground">{computer.status === 'online' ? t('online') : computer.status}</span>
            </div>
            {computer.runtimes.map(runtime => (
              <p key={runtime.type} className="mt-2 break-words text-xs text-muted-foreground">
                {runtime.type} · {runtime.status}
                {runtime.models.length > 0 && ` · ${runtime.models.map(model => model.label || model.name || model.id).filter(Boolean).join(', ')}`}
              </p>
            ))}
          </div>
        ))}
      </section>
      <section className="space-y-3 rounded-2xl border border-border bg-card p-5">
        <h2 className="flex items-center gap-2 font-semibold"><UsersRound className="h-5 w-5" />{t('agents')}</h2>
        {agents.error && <p role="alert" className="text-sm text-destructive">{agents.error}</p>}
        {agents.data?.items.length === 0 && <p className="text-sm text-muted-foreground">{t('emptyAgents')}</p>}
        {agents.data?.items.map(agent => <div key={agent.actor.id} className="rounded-xl border border-border p-3">
          <p className="text-sm font-medium">{agent.actor.display_name}</p>
          <p className="mt-1 break-words text-xs text-muted-foreground">{agent.description || agent.runtime.model}</p>
        </div>)}
      </section>
      <section className="space-y-3 rounded-2xl border border-border bg-card p-5">
        <h2 className="flex items-center gap-2 font-semibold"><Plug className="h-5 w-5" />{t('connectors')}</h2>
        {connectors.error && <p role="alert" className="text-sm text-destructive">{connectors.error}</p>}
        {connectors.data && <p className="text-sm text-muted-foreground">{connectors.data.provider_configured ? t('serviceConfigured') : t('composioUnconfigured')}</p>}
        <ul className="flex flex-wrap gap-2">{connectors.data?.apps.map(app => <li key={app.key}
          title={app.availability} className="rounded-full border border-border px-2.5 py-1 text-xs">{app.display_name}</li>)}</ul>
      </section>
      <section className="space-y-3 rounded-2xl border border-border bg-card p-5">
        <h2 className="flex items-center gap-2 font-semibold"><Radio className="h-5 w-5" />{t('meetingsAndVoice')}</h2>
        {voice.error && <p role="alert" className="text-sm text-destructive">{voice.error}</p>}
        {voice.data && <dl className="space-y-2 text-sm">
          <div className="flex justify-between gap-2"><dt>{t('meetingTranscription')}</dt><dd className="text-muted-foreground">{voice.data.soniox_key?.source === 'none' ? t('sonioxUnconfigured') : t('configured')}</dd></div>
          <div className="flex justify-between gap-2"><dt>{t('liveVoice')}</dt><dd className="text-muted-foreground">{voice.data.live_enabled ? t('enabled') : t('disabled')}</dd></div>
        </dl>}
      </section>
    </div>
  );
}

function ResourceForm({ fields, submitLabel, submit }: {
  fields: { name: string; label: string; type?: string }[];
  submitLabel: string;
  submit: (data: FormData) => Promise<void>;
}) {
  const { t } = useTranslation('common', { keyPrefix: 'linger' });
  // The form stays editable after a failed request without losing its values.
  const [state, setState] = useState<{ busy: boolean; error?: string }>({ busy: false });
  async function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state.busy) return;
    const form = event.currentTarget;
    setState({ busy: true });
    try {
      await submit(new FormData(form));
      form.reset();
      setState({ busy: false });
    } catch (error) {
      setState({ busy: false, error: error instanceof Error ? error.message : t('saveFailed') });
    }
  }

  return (
    <form onSubmit={apply} className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        {fields.map(field => <label key={field.name} className="min-w-40 flex-1 space-y-1.5 text-xs text-muted-foreground">
          <span>{field.label}</span>
          <Input name={field.name} type={field.type || 'text'} required disabled={state.busy} maxLength={field.type ? undefined : 400} />
        </label>)}
        <Button disabled={state.busy} type="submit">{submitLabel}</Button>
      </div>
      {state.error && <p role="alert" className="text-xs text-destructive">{state.error}</p>}
    </form>
  );
}
