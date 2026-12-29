import { useTranslation } from 'react-i18next';

/** ProtectedRoute announces the auth check under the persistent launch screen. */
export default function AuthLoadingScreen() {
  const { t } = useTranslation('auth');
  return (
    <div data-launch-pending className="grid min-h-screen place-items-center bg-background text-sm text-muted-foreground" role="status">
      {t('misc.loadingState')}
    </div>
  );
}
