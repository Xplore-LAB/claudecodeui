import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { usePaletteOps } from '@/modules/command-palette';
import { DshGoPluginPanelEntry } from '@/modules/plugins/DshGoPluginPanelEntry';
import { copyTextToClipboard } from '@/shared/utils';

type Effect =
  | { type: 'copy' | 'insert' | 'link' | 'command'; value: string }
  | { type: 'panel'; value: string };

export function readDshGoActionEffects(outcome: Record<string, unknown>): Effect[] {
  const effects: Effect[] = [];
  if (typeof outcome.copyText === 'string') effects.push({ type: 'copy', value: outcome.copyText });
  if (typeof outcome.insertText === 'string') effects.push({ type: 'insert', value: outcome.insertText });
  if (typeof outcome.linkUrl === 'string') {
    try {
      const url = new URL(outcome.linkUrl);
      if (url.protocol === 'https:' && !url.username && !url.password) effects.push({ type: 'link', value: url.href });
    } catch {
      // Invalid destinations have no effect.
    }
  }
  if (typeof outcome.commandName === 'string' && ['help', 'models', 'cost', 'status'].includes(outcome.commandName)) {
    effects.push({ type: 'command', value: outcome.commandName });
  }
  if (typeof outcome.openPanelId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(outcome.openPanelId)) {
    effects.push({ type: 'panel', value: outcome.openPanelId });
  }
  return effects;
}

export type DshGoEffectOffer = {
  pkg: string;
  path: string;
  effects: Effect[];
};

export function DshGoActionEffects({ offer, sessionId, onNotice }: {
  offer: DshGoEffectOffer; sessionId?: string; onNotice: (text: string) => void;
}) {
  const { t } = useTranslation('settings');
  const { insertComposerText, runReadOnlyChatCommand } = usePaletteOps();
  const [pending, setPending] = useState(offer.effects);
  const error = t('pluginSettings.dshGoActionFailed', { defaultValue: '插件操作未能完成。' });
  if (!pending.length || offer.path !== window.location.pathname) return null;

  const labels = {
    copy: t('pluginSettings.dshGoCopy', { defaultValue: '确认复制' }),
    insert: t('pluginSettings.dshGoDraftAdd', { defaultValue: '添加到草稿' }),
    link: t('pluginSettings.dshGoOpenLink', { defaultValue: '确认打开链接' }),
    command: t('pluginSettings.dshGoCommandRun', { defaultValue: '确认运行命令' }),
    panel: t('pluginSettings.dshGoOpenPanel', { defaultValue: '打开插件面板' }),
  };

  async function confirm(effect: Effect) {
    setPending(items => items.filter(item => item !== effect));
    if (offer.path !== window.location.pathname) return;
    try {
      if (effect.type === 'copy') {
        onNotice(await copyTextToClipboard(effect.value)
          ? t('pluginSettings.dshGoCopied', { defaultValue: '已复制到剪贴板。' }) : error);
      } else if (effect.type === 'insert') {
        onNotice(insertComposerText(effect.value)
          ? t('pluginSettings.dshGoDraftAdded', { defaultValue: '已添加到聊天草稿。' }) : error);
      } else if (effect.type === 'command') {
        if (!await runReadOnlyChatCommand(effect.value)) onNotice(error);
      } else if (effect.type === 'link') {
        window.open(effect.value, '_blank', 'noopener,noreferrer');
      }
    } catch {
      onNotice(error);
    }
  }

  return <div className="flex min-w-0 flex-wrap items-center gap-2">
    {pending.map(effect => <div className="flex min-w-0 items-center gap-2" key={effect.type}>
      {(effect.type === 'link' || effect.type === 'insert' || effect.type === 'command') &&
        <span className="max-w-64 truncate" title={effect.value}>{effect.type === 'command' ? '/' : ''}{effect.value}</span>}
      {effect.type === 'panel'
        ? <DshGoPluginPanelEntry label={labels.panel} sessionId={sessionId}
            initialPanel={{ pkg: offer.pkg, id: effect.value, title: effect.value }} />
        : <button type="button" className="underline" onClick={() => void confirm(effect)}>{labels[effect.type]}</button>}
    </div>)}
    <button type="button" className="underline" onClick={() => setPending([])}>
      {t('pluginSettings.dshGoCopyCancel', { defaultValue: '取消' })}
    </button>
  </div>;
}
