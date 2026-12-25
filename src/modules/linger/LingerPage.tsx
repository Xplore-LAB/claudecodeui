import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { FormEvent } from 'react';
import { ArrowLeft, BookOpen, CalendarClock, ClipboardList, Cpu, ExternalLink, Files, MessageCircle, Plus, RefreshCw, Sparkles } from 'lucide-react';
import { Link, NavLink, useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { api, readApiJson } from '@/shared/api';
import { Button, Input } from '@/shared/ui';
import { useLingerRequest } from '@/modules/linger/hooks/useLingerRequest';
import { LingerChat } from '@/modules/linger/LingerChat';
import { LingerLibrary } from '@/modules/linger/LingerLibrary';
import { LingerRoutines, LingerStatusPanel, LingerWorkItems } from '@/modules/linger/LingerTools';

const sections = [
  { key: 'chat', label: 'chat', icon: MessageCircle },
  { key: 'wiki', label: 'wiki', icon: BookOpen },
  { key: 'documents', label: 'documents', icon: Files },
  { key: 'routines', label: 'schedule', icon: CalendarClock },
  { key: 'tasks', label: 'workItems', icon: ClipboardList },
  { key: 'settings', label: 'agentsAndConnections', icon: Cpu },
] as const;

type LingerRoom = { id: string; name: string; kind: string; direct_peer?: { display_name: string } };
type Workspace =
  | { phase: 'checking' }
  | { phase: 'offline' }
  | { phase: 'empty' }
  | { phase: 'login'; localOrigin: string | null }
  | { phase: 'ready'; tenant: { id: string; name: string }; localOrigin: string | null; autoConnect: boolean }
  | { phase: 'error'; message?: string };

function originalWebOrigin(origin: string) {
  // A remote browser's localhost points to a different machine.
  return ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname) ? origin : null;
}

/** Used by App to mount the independent, authenticated Linger workspace at a top-level route. */
export function LingerPage() {
  const { t } = useTranslation('common', { keyPrefix: 'linger' });
  const { section } = useParams();
  // Distinguish CloudCLI's authenticated shell from Linger's own service and account login.
  const [workspace, setWorkspace] = useState<Workspace>({ phase: 'checking' });
  // Restart discovery on retry or after Linger changes its session, without changing the CloudCLI session.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const update = (state: Workspace) => { if (!controller.signal.aborted) setWorkspace(state); };
    update({ phase: 'checking' });
    async function discover() {
      try {
        const status = await readApiJson<{
          online: boolean; localOrigin: string; autoConnect: boolean; nativeAvailable?: boolean;
        }>(await api.linger.status(options));
        if (!status.online) return update({ phase: 'offline' });
        const localOrigin = originalWebOrigin(status.localOrigin);
        let response = await api.linger.tenants(options);
        if (response.status === 401) {
          if (!status.autoConnect) return update({ phase: 'login', localOrigin });
          await readApiJson(await api.linger.connect(options));
          response = await api.linger.tenants(options);
        }
        const reply = await readApiJson<{ items: { id: string; name: string }[] }>(response);
        const tenant = reply.items[0];
        if (!tenant) return update({ phase: 'empty' });
        if (!section && status.nativeAvailable) {
          const { url } = await readApiJson<{ url: string }>(await api.linger.openWeb(options));
          if (!controller.signal.aborted) window.location.replace(url);
          return;
        }
        update({ phase: 'ready', tenant, localOrigin, autoConnect: status.autoConnect });
      } catch (error) {
        update({ phase: 'error', message: error instanceof Error ? error.message : undefined });
      }
    }
    void discover();
    return () => controller.abort();
  }, [attempt, section]);

  const refresh = () => setAttempt(value => value + 1);
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <header className="sticky top-0 z-10 border-b border-border bg-background/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <Link to="/" aria-label={t('back')} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg hover:bg-accent">
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-teal-500/15 text-teal-700 dark:text-teal-300">
              <Sparkles className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <h1 className="text-lg font-semibold leading-5">Linger</h1>
              {workspace.phase === 'ready' && <p className="mt-1 truncate text-xs text-muted-foreground">{workspace.tenant.name}</p>}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(workspace.phase === 'ready' || workspace.phase === 'login') && workspace.localOrigin && (
              <a className="inline-flex items-center gap-1 rounded-lg px-2 py-2 text-xs hover:bg-accent" href={workspace.localOrigin} target="_blank" rel="noreferrer">
                <ExternalLink className="h-3.5 w-3.5" />{t('standalone')}
              </a>
            )}
            {workspace.phase === 'ready' && !workspace.autoConnect &&
              <Button variant="outline" size="sm" onClick={() => void api.linger.logout().then(refresh, refresh)}>{t('signOut')}</Button>}
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-[1440px] px-4 py-5 sm:px-6">
        {workspace.phase === 'ready' ? <LingerWorkspace tenant={workspace.tenant.id} localOrigin={workspace.localOrigin} />
          : workspace.phase === 'login' ? <LingerLogin onLogin={refresh} />
            : <div className="mx-auto mt-10 max-w-lg space-y-3 rounded-2xl border border-border bg-card p-6">
              {workspace.phase === 'checking' ? <p role="status" className="text-sm text-muted-foreground">{t('opening')}</p> : <>
                <h2 className="font-semibold">{t('unavailable')}</h2>
                <p role="alert" className="text-sm text-muted-foreground">
                  {workspace.phase === 'offline' ? t('unreachable')
                    : workspace.phase === 'empty' ? t('noWorkspace') : workspace.message || t('openFailed')}
                </p>
                <Button variant="outline" onClick={refresh}><RefreshCw className="mr-2 h-4 w-4" />{t('retry')}</Button>
              </>}
            </div>}
      </main>
    </div>
  );
}

function LingerLogin({ onLogin }: { onLogin: () => void }) {
  const { t } = useTranslation('common', { keyPrefix: 'linger' });
  // Show the independent login in progress and keep any rejection local to the module.
  const [state, setState] = useState<{ busy: boolean; error?: string }>({ busy: false });

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state.busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setState({ busy: true });
    try {
      await readApiJson(await api.linger.login(String(data.get('email')).trim(), String(data.get('password'))));
      form.reset();
      onLogin();
    } catch (error) {
      setState({ busy: false, error: error instanceof Error ? error.message : t('signInFailed') });
    }
  }

  return (
    <form onSubmit={login} className="mx-auto mt-10 max-w-md space-y-4 rounded-2xl border border-border bg-card p-6">
      <div>
        <h2 className="text-lg font-semibold">{t('connectAccount')}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{t('loginHint')}</p>
      </div>
      <label className="block space-y-1.5 text-sm"><span>{t('email')}</span><Input name="email" type="email" autoComplete="username" required disabled={state.busy} /></label>
      <label className="block space-y-1.5 text-sm"><span>{t('password')}</span><Input name="password" type="password" autoComplete="current-password" required disabled={state.busy} /></label>
      {state.error && <p role="alert" className="text-sm text-destructive">{state.error}</p>}
      <Button type="submit" className="w-full" disabled={state.busy}>{state.busy ? t('connecting') : t('connect')}</Button>
    </form>
  );
}

function LingerWorkspace({ tenant, localOrigin }: { tenant: string; localOrigin: string | null }) {
  const { t } = useTranslation('common', { keyPrefix: 'linger' });
  const { section } = useParams();
  const route = sections.find(item => item.key === section)?.key ?? 'chat';
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const loadRooms = useCallback((signal: AbortSignal) => api.linger.rooms(tenant, { signal }), [tenant]);
  const loadAnotherMe = useCallback((signal: AbortSignal) => api.linger.anotherMe(tenant, { signal }), [tenant]);
  const rooms = useLingerRequest<{ items: LingerRoom[] }>(loadRooms);
  const anotherMe = useLingerRequest<{ room_id?: string }>(loadAnotherMe);
  const roomId = params.get('room') || anotherMe.data?.room_id || rooms.data?.items[0]?.id;
  const room = rooms.data?.items.find(item => item.id === roomId);
  const anotherMeId = anotherMe.data?.room_id;
  const roomContext = roomId ? `?room=${encodeURIComponent(roomId)}` : '';

  const selectRoom = (id: string) => setParams({ room: id });
  const openDocument = (id: string) => navigate(`/linger/documents?doc=${encodeURIComponent(id)}${roomId ? `&room=${encodeURIComponent(roomId)}` : ''}`);

  return (
    <>
      <nav aria-label={t('sections')} className="mb-5 flex gap-1 overflow-x-auto rounded-xl border border-border bg-card p-1.5">
        {sections.map(({ key, label, icon: Icon }) => <NavLink key={key} end to={`/linger/${key}${roomContext}`}
          className={`flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium hover:bg-accent ${route === key ? 'bg-accent text-foreground' : 'text-muted-foreground'}`}>
          <Icon className="h-4 w-4" />{t(label)}
        </NavLink>)}
      </nav>
      {(rooms.error || anotherMe.error) && <p role="alert" className="mb-3 text-sm text-destructive">{rooms.error || anotherMe.error}</p>}
      {route === 'chat' && <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(200px,260px)_1fr]">
        <aside className="space-y-2 rounded-2xl border border-border bg-card p-3">
          <div className="flex items-center justify-between gap-2 px-2">
            <h2 className="text-sm font-semibold">{t('conversations')}</h2>
            <Button aria-label={t('refreshConversations')} variant="ghost" size="icon" className="h-8 w-8" onClick={rooms.refresh}><RefreshCw className="h-4 w-4" /></Button>
          </div>
          <NewRoom onCreate={async name => {
            const item = await readApiJson<LingerRoom>(await api.linger.createRoom(tenant, name));
            selectRoom(item.id);
            rooms.refresh();
          }} />
          <div className="max-h-[40vh] space-y-1 overflow-y-auto lg:max-h-[60vh]">
            {anotherMeId && <RoomButton active={anotherMeId === roomId} title={t('anotherMe')} select={() => selectRoom(anotherMeId)} />}
            {rooms.data?.items.filter(item => item.id !== anotherMeId && item.kind !== 'thread').map(item => (
              <RoomButton key={item.id} active={item.id === roomId} title={item.direct_peer?.display_name || item.name} select={() => selectRoom(item.id)} />
            ))}
          </div>
        </aside>
        {roomId ? <LingerChat key={roomId} room={roomId} onOpenDocument={openDocument} /> : <p className="p-4 text-sm text-muted-foreground">{t('lookingForConversations')}</p>}
      </div>}
      {(route === 'wiki' || route === 'documents') && <LingerLibrary key={route} tenant={tenant} wiki={route === 'wiki'}
        selectedId={params.get('doc')} select={id => setParams(previous => {
          const next = new URLSearchParams(previous);
          next.set('doc', id);
          return next;
        })} localOrigin={localOrigin} />}
      {route === 'routines' && (roomId
        ? <div className="space-y-3"><label className="flex flex-wrap items-center gap-2 text-sm">
          <span>{t('currentConversation')}</span>
          <select value={roomId} onChange={event => selectRoom(event.target.value)} className="rounded-lg border border-input bg-background px-3 py-2">
            {anotherMeId && <option value={anotherMeId}>{t('anotherMe')}</option>}
            {rooms.data?.items.filter(item => item.id !== anotherMeId && item.kind !== 'thread').map(item => <option key={item.id} value={item.id}>{item.direct_peer?.display_name || item.name}</option>)}
            {!room && roomId !== anotherMeId && <option value={roomId}>{t('currentRoom')}</option>}
          </select>
        </label><LingerRoutines key={roomId} room={roomId} /></div>
        : <p className="text-sm text-muted-foreground">{t('createConversationFirst')}</p>)}
      {route === 'tasks' && <LingerWorkItems tenant={tenant} />}
      {route === 'settings' && <LingerStatusPanel tenant={tenant} />}
    </>
  );
}

function RoomButton({ active, title, select }: { active: boolean; title: string; select: () => void }) {
  return <button type="button" aria-current={active ? 'true' : undefined} onClick={select}
    className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-accent ${active ? 'bg-accent font-medium' : ''}`}>
    <MessageCircle className="h-4 w-4 shrink-0 text-muted-foreground" /><span className="truncate">{title}</span>
  </button>;
}

function NewRoom({ onCreate }: { onCreate: (name: string) => Promise<void> }) {
  const { t } = useTranslation('common', { keyPrefix: 'linger' });
  // Keep a failed create attempt and the entered name in place for a retry.
  const [state, setState] = useState<{ busy: boolean; error?: string }>({ busy: false });
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const name = String(new FormData(form).get('name')).trim();
    if (!name || state.busy) return;
    setState({ busy: true });
    try {
      await onCreate(name);
      form.reset();
      setState({ busy: false });
    } catch (error) {
      setState({ busy: false, error: error instanceof Error ? error.message : t('createConversationFailed') });
    }
  }
  return <form onSubmit={create} className="space-y-1">
    <div className="flex items-center gap-1">
      <Input name="name" aria-label={t('newConversation')} placeholder={t('newConversation')} maxLength={110} required disabled={state.busy} className="h-8 min-w-0 text-xs" />
      <Button size="icon" variant="outline" type="submit" aria-label={t('createConversation')} disabled={state.busy} className="h-8 w-8 shrink-0"><Plus className="h-4 w-4" /></Button>
    </div>
    {state.error && <p role="alert" className="text-xs text-destructive">{state.error}</p>}
  </form>;
}
