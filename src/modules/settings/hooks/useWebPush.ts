import { useCallback, useEffect, useRef, useState } from 'react';

import { androidNotificationRequest, api, readApiJson, supportsAndroidNotifications } from '@/shared/api';
import { registerAppServiceWorker } from '@/shared/utils';
import type { AndroidNotificationState } from '@/shared/types';

type WebPushState = {
  permission: NotificationPermission | 'unsupported';
  isSubscribed: boolean;
  isLoading: boolean;
  error: string;
  isAndroid: boolean;
  subscribe: () => Promise<boolean>;
  unsubscribe: () => Promise<boolean>;
};

function urlBase64ToUint8Array(value: string): Uint8Array {
  const encoded = (value + '='.repeat((4 - value.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(window.atob(encoded), (character) => character.charCodeAt(0));
}

async function worker(): Promise<ServiceWorkerRegistration> {
  const registration = await registerAppServiceWorker();
  if (registration.active) return registration;
  const installing = registration.installing ?? registration.waiting;
  if (!installing) throw new Error('Notification service worker is unavailable. Refresh and try again.');
  // navigator.serviceWorker.ready could point to a different app at the domain
  // root. Wait for this installation's registration instead.
  return new Promise((resolve, reject) => {
    const finish = () => {
      if (installing.state !== 'activated' && installing.state !== 'redundant') return;
      clearTimeout(timer); installing.removeEventListener('statechange', finish);
      if (installing.state === 'activated') resolve(registration);
      else reject(new Error('Notification service worker failed to activate.'));
    };
    const timer = setTimeout(() => {
      installing.removeEventListener('statechange', finish);
      reject(new Error('Notification service worker did not become ready. Refresh and try again.'));
    }, 12_000);
    installing.addEventListener('statechange', finish); finish();
  });
}

async function androidPermission(): Promise<AndroidNotificationState> {
  const state = androidNotificationRequest('permission');
  if (!state.pending) return state;
  return new Promise((resolve, reject) => {
    const finish = (event: Event) => {
      clearTimeout(timer);
      window.removeEventListener('cloudcli:notification-permission', finish);
      resolve((event as CustomEvent<AndroidNotificationState>).detail);
    };
    const timer = setTimeout(() => {
      window.removeEventListener('cloudcli:notification-permission', finish);
      reject(new Error('Notification permission has not been confirmed.'));
    }, 60_000);
    window.addEventListener('cloudcli:notification-permission', finish);
  });
}

/** Used by Settings to enable real browser push or the native APK receiver, preserving permission and transport failures in the UI. */
export function useWebPush(): WebPushState {
  const isAndroid = supportsAndroidNotifications();
  // Reflect actual OS authorization rather than an optimistic server setting.
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(() => {
    if (isAndroid) return 'default';
    if (Boolean((window as Window & { cloudcliDesktopNotifications?: unknown }).cloudcliDesktopNotifications)
      || !('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) return 'unsupported';
    return Notification.permission;
  });
  // Device subscription/receiver state is independent of per-account event choices.
  const [isSubscribed, setIsSubscribed] = useState(false);
  // Disable repeated setup operations while the permission or network result is pending.
  const [isLoading, setIsLoading] = useState(false);
  // Expose failures so a denied or failed request never appears enabled.
  const [error, setError] = useState('');
  const operation = useRef({ pending: false, generation: 0 });

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      if (operation.current.pending) return;
      const generation = operation.current.generation;
      try {
        if (isAndroid) {
          const state = androidNotificationRequest('status');
          if (active) { setPermission(state.permission); setIsSubscribed(state.enabled); }
        } else if (permission !== 'unsupported') {
          const registration = await worker();
          const subscription = await registration.pushManager.getSubscription();
          if (active && generation === operation.current.generation) setIsSubscribed(Boolean(subscription));
        }
      } catch (cause) { if (active) setError(cause instanceof Error ? cause.message : 'Notification setup failed'); }
    };
    void refresh();
    window.addEventListener('focus', refresh);
    return () => { active = false; window.removeEventListener('focus', refresh); };
  }, [isAndroid, permission]);

  const subscribe = useCallback(async (): Promise<boolean> => {
    if (permission === 'unsupported' || operation.current.pending) return false;
    operation.current.pending = true; operation.current.generation += 1;
    setIsLoading(true); setError('');
    let createdSubscription: PushSubscription | null = null;
    try {
      if (isAndroid) {
        const state = await androidPermission();
        setPermission(state.permission);
        if (state.permission !== 'granted') return false;
        const registered = await readApiJson<{ cursor: number }>(await api.notifications.registerAndroid(state.deviceId));
        if (!Number.isSafeInteger(registered.cursor)) throw new Error('Update the server before enabling Android notifications.');
        const started = androidNotificationRequest('start', { cursor: registered.cursor });
        if (!started.enabled) throw new Error('Android notification receiver did not start.');
      } else {
        const granted = await Notification.requestPermission();
        setPermission(granted);
        if (granted !== 'granted') return false;
        const { publicKey } = await readApiJson<{ publicKey: string }>(await api.settings.push.vapidPublicKey());
        if (!publicKey) throw new Error('The server did not return a notification key.');
        const registration = await worker();
        const existing = await registration.pushManager.getSubscription();
        const subscription = existing ?? await registration.pushManager.subscribe({
          userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey).buffer as ArrayBuffer,
        });
        if (!existing) createdSubscription = subscription;
        const data = subscription.toJSON();
        await readApiJson(await api.settings.push.subscribe({ endpoint: data.endpoint, keys: data.keys }));
      }
      setIsSubscribed(true);
      return true;
    } catch (cause) {
      if (createdSubscription) await createdSubscription.unsubscribe().catch(() => {});
      setIsSubscribed(false);
      setError(cause instanceof Error ? cause.message : 'Notification setup failed'); return false;
    }
    finally { operation.current.pending = false; setIsLoading(false); }
  }, [isAndroid, permission]);

  const unsubscribe = useCallback(async (): Promise<boolean> => {
    if (operation.current.pending) return false;
    operation.current.pending = true; operation.current.generation += 1;
    setIsLoading(true); setError('');
    try {
      if (isAndroid) {
        const state = androidNotificationRequest('status');
        androidNotificationRequest('stop');
        setIsSubscribed(false);
        const response = await api.notifications.disableAndroid(state.deviceId);
        if (response.status !== 404) await readApiJson(response);
      } else {
        const registration = await worker();
        const subscription = await registration.pushManager.getSubscription();
        if (subscription) {
          await readApiJson(await api.settings.push.unsubscribe(subscription.endpoint));
          await subscription.unsubscribe();
        }
      }
      setIsSubscribed(false);
      return true;
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Notification setup failed'); return false; }
    finally { operation.current.pending = false; setIsLoading(false); }
  }, [isAndroid]);

  return { permission, isSubscribed, isLoading, error, isAndroid, subscribe, unsubscribe };
}
