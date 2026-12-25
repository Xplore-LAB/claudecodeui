import { useCallback, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyRound, Loader2, Lock, User } from 'lucide-react';

import { useAuth } from '@/modules/auth/context/AuthContext';
import AuthErrorAlert from '@/modules/auth/AuthErrorAlert';
import AuthInputField from '@/modules/auth/AuthInputField';
import AuthScreenLayout from '@/modules/auth/AuthScreenLayout';

type LoginFormState = {
  username: string;
  password: string;
  accessKey: string;
};

const initialState: LoginFormState = {
  username: '',
  password: '',
  accessKey: '',
};

/**
 * Login form component.
 * Rendered by the auth module's ProtectedRoute when no user session exists.
 * Handles credential input with browser autofill support (`autocomplete`
 * attributes) so that password managers can offer to fill saved credentials.
 */
export default function LoginForm() {
  const { t } = useTranslation('auth');
  const { error: sessionError, login, loginWithAccessKey, accessKeyEnabled } = useAuth();

  // Retain the credentials being edited until the server accepts the login.
  const [formState, setFormState] = useState<LoginFormState>(initialState);
  // Keep field-validation and server errors visible beside the form.
  const [errorMessage, setErrorMessage] = useState('');
  // Prevent duplicate submissions while authentication is in flight.
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Configured installations start with key login and allow the account form.
  const [useAccountLogin, setUseAccountLogin] = useState(false);
  const useAccessKey = accessKeyEnabled && !useAccountLogin;

  const updateField = useCallback((field: keyof LoginFormState, value: string) => {
    setFormState((previous) => ({ ...previous, [field]: value }));
  }, []);

  const handleSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      setErrorMessage('');

      // Keep form validation local so each auth screen owns its own UI feedback.
      if (useAccessKey ? !formState.accessKey : !formState.username.trim() || !formState.password) {
        setErrorMessage(t(useAccessKey ? 'keyLogin.errors.requiredKey' : 'login.errors.requiredFields'));
        return;
      }

      setIsSubmitting(true);
      const result = useAccessKey
        ? await loginWithAccessKey(formState.accessKey)
        : await login(formState.username.trim(), formState.password);
      if (!result.success) {
        setErrorMessage(result.error);
      }
      setIsSubmitting(false);
    },
    [formState, login, loginWithAccessKey, t, useAccessKey],
  );

  return (
    <AuthScreenLayout
      title={t(useAccessKey ? 'keyLogin.title' : 'login.title')}
      description={t(useAccessKey ? 'keyLogin.description' : 'login.description')}
      footerText={t(useAccessKey ? 'keyLogin.footerText' : 'login.footerText')}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {useAccessKey ? (
          <AuthInputField
            id="access-key"
            label={t('keyLogin.label')}
            value={formState.accessKey}
            onChange={(value) => updateField('accessKey', value)}
            placeholder={t('keyLogin.placeholder')}
            isDisabled={isSubmitting}
            type="password"
            autoComplete="current-password"
            icon={KeyRound}
          />
        ) : (
          <>
            <AuthInputField
              id="username"
              label={t('login.username')}
              value={formState.username}
              onChange={(value) => updateField('username', value)}
              placeholder={t('login.placeholders.username')}
              isDisabled={isSubmitting}
              autoComplete="username"
              icon={User}
            />

            <AuthInputField
              id="password"
              label={t('login.password')}
              value={formState.password}
              onChange={(value) => updateField('password', value)}
              placeholder={t('login.placeholders.password')}
              isDisabled={isSubmitting}
              type="password"
              autoComplete="current-password"
              icon={Lock}
            />
          </>
        )}

        <AuthErrorAlert errorMessage={errorMessage || sessionError || ''} />

        <button
          type="submit"
          disabled={isSubmitting}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 font-medium text-primary-foreground shadow-lg shadow-primary/25 transition-all duration-200 hover:shadow-primary/30 hover:brightness-110 focus:outline-none focus:ring-2 focus:ring-primary/40 focus:ring-offset-2 focus:ring-offset-card active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              {t('login.loading')}
            </>
          ) : (
            t(useAccessKey ? 'keyLogin.submit' : 'login.submit')
          )}
        </button>
        {accessKeyEnabled && (
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => {
              setUseAccountLogin((previous) => !previous);
              setErrorMessage('');
              setFormState(initialState);
            }}
            className="w-full rounded-lg py-2 text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-60"
          >
            {t(useAccessKey ? 'keyLogin.useAccount' : 'keyLogin.useKey')}
          </button>
        )}
      </form>
    </AuthScreenLayout>
  );
}
