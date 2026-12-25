import { useEffect } from 'react';

import { useAuth } from '@/modules/auth';
import { androidNotificationRequest, supportsAndroidNotifications } from '@/shared/api';

/** Used by App to refresh the native receiver's authenticated session and stop it immediately on logout. */
export function DeviceNotificationSync() {
  const { user, token, isLoading } = useAuth();
  useEffect(() => {
    if (isLoading || !supportsAndroidNotifications()) return;
    const sync = () => {
      try { androidNotificationRequest(user ? 'sync' : 'stop', user ? { accountId: String(user.id) } : {}); }
      catch { /* Notification settings expose permission and receiver failures. */ }
    };
    sync();
    window.addEventListener('focus', sync);
    return () => window.removeEventListener('focus', sync);
  }, [user, token, isLoading]);
  return null;
}
