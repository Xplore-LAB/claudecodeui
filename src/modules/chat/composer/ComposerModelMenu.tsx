import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';

import { LLMProviderLogo } from '@/shared/ui/LLMProviderLogo';
import type { ProviderModelOption } from '@/shared/types';
import { DEFAULT_EFFORT_VALUE } from '@/shared/constants';
import { useComposerMenuAnchor } from '@/modules/chat/hooks/useComposerMenuAnchor';
import {
  ComposerMenuHeading,
  ComposerMenuItem,
  ComposerMenuSeparator,
  ComposerMenuSurface,
  ComposerModelTrigger,
} from '@/modules/chat/composer/ComposerMenuPrimitives';

type EffortOption = NonNullable<ProviderModelOption['effort']>['values'][number];

type ComposerModelMenuProps = {
  showOpenAiIcon?: boolean;
  openRequest?: number;
  effort: string;
  /** Effort values the active provider/model actually accepts; empty hides the section. */
  effortOptions: EffortOption[];
  onSelectEffort: (effort: string) => void;
  model: string;
  /** Model catalog for the active provider; empty hides the section. */
  modelOptions: ProviderModelOption[];
  onSelectModel?: (model: string) => void;
  modelsLoading: boolean;
  disabled?: boolean;
  modelListUnavailable?: boolean;
  onOpen?: () => void;
  onSelectModelWithEffort?: (model: string, effort?: string) => void;
};

/**
 * Rendered by chat's ChatComposer as the popover for choosing the active
 * provider's model and reasoning effort for the next turn.
 */
function ComposerModelMenu({
  showOpenAiIcon,
  openRequest,
  effort,
  effortOptions,
  onSelectEffort,
  model,
  modelOptions,
  onSelectModel,
  modelsLoading,
  disabled,
  modelListUnavailable,
  onOpen,
  onSelectModelWithEffort,
}: ComposerModelMenuProps) {
  const { t } = useTranslation('chat');
  const [isOpen, setIsOpen] = useState(false);
  const [isModelSectionOpen, setIsModelSectionOpen] = useState(false);
  // Hold the model choice until the user picks a reasoning effort for the same request.
  const [pendingModel, setPendingModel] = useState<string | null>(null);
  const close = useCallback(() => {
    setIsOpen(false);
    setIsModelSectionOpen(false);
    setPendingModel(null);
  }, []);
  const { triggerRef, menuRef, anchor, updateAnchor } = useComposerMenuAnchor(isOpen, close);
  useEffect(() => {
    const trigger = triggerRef.current;
    if (openRequest && trigger?.getAttribute('aria-expanded') === 'false') trigger.click();
  }, [openRequest, triggerRef]);

  const terminalPicker = Boolean(onSelectModelWithEffort);

  const defaultEffortLabel = t('composer.effortDefault', { defaultValue: 'Default' });
  const resolvedEffortOptions = useMemo<EffortOption[]>(
    () => (effortOptions.length > 0 ? [{ value: DEFAULT_EFFORT_VALUE }, ...effortOptions] : []),
    [effortOptions],
  );
  const effortLabel = effort === DEFAULT_EFFORT_VALUE
    ? defaultEffortLabel : t(`composer.efforts.${effort}`, { defaultValue: effort });

  const selectedModelOption = useMemo(
    () => modelOptions.find((option) => option.value === model) ?? null,
    [model, modelOptions],
  );
  const modelLabel = selectedModelOption?.label || model || t('composer.model', { defaultValue: 'Model' });
  const pendingOption = modelOptions.find((option) => option.value === pendingModel);
  const chooseModel = (option: ProviderModelOption) => {
    if (onSelectModelWithEffort && option.effort?.values.length) {
      setPendingModel(option.value);
      return;
    }
    if (onSelectModelWithEffort) onSelectModelWithEffort(option.value);
    else onSelectModel?.(option.value);
    close();
  };

  const hasEffortSection = resolvedEffortOptions.length > 0;
  const hasModelSection = Boolean(model) || terminalPicker || modelOptions.length > 0 || modelsLoading;
  if (!hasEffortSection && !hasModelSection) {
    return null;
  }

  const triggerLabel = hasModelSection ? modelLabel : effortLabel;
  const ariaLabel = t('composer.modelMenu', {
    defaultValue: 'Select model and reasoning effort',
  });
  const triggerAriaLabel = terminalPicker ? t('terminalPicker.model') : ariaLabel;
  const showEffortLabel = Boolean(effort) && (terminalPicker || hasEffortSection);

  return (
    <>
      <ComposerModelTrigger
        ref={triggerRef}
        disabled={disabled}
        onClick={() => {
          if (isOpen) {
            close();
            return;
          }
          updateAnchor();
          onOpen?.();
          setIsOpen(true);
        }}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-label={triggerAriaLabel}
        title={showEffortLabel && hasModelSection ? `${triggerLabel} · ${effortLabel}` : triggerLabel}
      >
        {showOpenAiIcon && <LLMProviderLogo provider="codex" className="size-3.5 shrink-0" />}
        <span className="truncate">{triggerLabel}</span>
        {hasModelSection && showEffortLabel && (
          <span className="shrink-0 capitalize text-muted-foreground">· {effortLabel}</span>
        )}
      </ComposerModelTrigger>

      {isOpen && anchor && createPortal(
        <ComposerMenuSurface key={pendingModel ?? 'models'} anchor={anchor} menuRef={menuRef} ariaLabel={triggerAriaLabel}>
          {pendingOption?.effort && (
            <>
              <ComposerMenuItem role="menuitem" label={pendingOption.label} isSelected={false}
                icon={<ChevronLeft className="size-3.5" aria-hidden />}
                onSelect={() => setPendingModel(null)} />
              <ComposerMenuHeading>{t('composer.reasoning', { defaultValue: 'Reasoning' })}</ComposerMenuHeading>
              {pendingOption.effort.values.map((option) => (
                <ComposerMenuItem key={option.value}
                  label={t(`composer.efforts.${option.value}`, { defaultValue: option.value })}
                  description={option.value === pendingOption.effort?.default ? defaultEffortLabel : undefined}
                  isSelected={pendingOption.value === model && option.value === effort}
                  onSelect={() => {
                    onSelectModelWithEffort?.(pendingOption.value, option.value);
                    close();
                  }} />
              ))}
            </>
          )}
          {!pendingOption && hasEffortSection && (
            <>
              <ComposerMenuHeading>
                {t('composer.reasoning', { defaultValue: 'Reasoning' })}
              </ComposerMenuHeading>
              {resolvedEffortOptions.map((option) => (
                <ComposerMenuItem
                  key={option.value}
                  label={option.value === DEFAULT_EFFORT_VALUE
                    ? defaultEffortLabel : t(`composer.efforts.${option.value}`, { defaultValue: option.value })}
                  description={option.description}
                  isSelected={option.value === effort}
                  onSelect={() => {
                    onSelectEffort(option.value);
                    close();
                  }}
                  className="capitalize"
                />
              ))}
            </>
          )}

          {!pendingOption && hasModelSection && (
            <>
              {hasEffortSection && <ComposerMenuSeparator />}
              {!terminalPicker && hasEffortSection && <ComposerMenuItem
                role="menuitem"
                label={modelLabel}
                isSelected={false}
                onSelect={() => setIsModelSectionOpen((current) => !current)}
                trailing={
                  isModelSectionOpen
                    ? <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                    : <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
                }
                className="text-muted-foreground"
              />}

              {(terminalPicker || !hasEffortSection || isModelSectionOpen) && (
                <>
                  <ComposerMenuHeading>
                    {t('composer.model', { defaultValue: 'Model' })}
                  </ComposerMenuHeading>
                  {modelOptions.length === 0 && modelsLoading && (
                    <p className="px-2.5 py-1.5 text-sm text-muted-foreground">
                      {t('composer.loadingModels', { defaultValue: 'Loading models…' })}
                    </p>
                  )}
                  {terminalPicker && !modelsLoading && modelOptions.length === 0 && (
                    <p className="px-2.5 py-1.5 text-sm text-muted-foreground">
                      {t(modelListUnavailable ? 'terminalPicker.catalogUnavailable' : 'terminalPicker.catalogEmpty')}
                    </p>
                  )}
                  {modelOptions.map((option) => (
                    <ComposerMenuItem
                      key={option.value}
                      label={option.label || option.value}
                      isSelected={option.value === model}
                      onSelect={() => chooseModel(option)}
                    />
                  ))}
                </>
              )}
            </>
          )}
        </ComposerMenuSurface>,
        document.body,
      )}
    </>
  );
}

/** Memoized: the composer re-renders on every keystroke and none of this menu's props change while typing. */
export default memo(ComposerModelMenu);
