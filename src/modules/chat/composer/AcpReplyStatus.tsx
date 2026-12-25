import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import TerminalReplyStatus from '@/modules/chat/composer/TerminalReplyStatus';
import type { ChatMessage, TerminalActivity } from '@/shared/types';

type AcpReplyStatusProps = {
  messages: ChatMessage[];
  agentId?: string;
  running: boolean;
  isActive: boolean;
};

/** Used by ChatInterface to show an ACP turn in the same progress row as a terminal-backed turn. */
export default function AcpReplyStatus({ messages, running, isActive, agentId }: AcpReplyStatusProps) {
  const { t } = useTranslation('chat');
  const { activity, missingReply } = useMemo(() => {
    let prompt: ChatMessage | undefined;
    let lastRow: ChatMessage | undefined;
    let outcome: TerminalActivity['state'] | undefined;
    for (let index = messages.length - 1; index >= 0; index--) {
      const row = messages[index];
      if (row.type === 'user') {
        prompt = row;
        break;
      }
      lastRow ??= row;
      if (outcome || row.type !== 'acp-turn-status') continue;
      if (row.taskNotificationStatus === 'acp_turn_completed') outcome = 'completed';
      if (row.taskNotificationStatus === 'acp_turn_interrupted') outcome = 'interrupted';
      if (row.taskNotificationStatus === 'acp_turn_failed') outcome = 'failed';
    }

    const replied = lastRow?.type === 'assistant' && !lastRow.isToolUse
      && !lastRow.isThinking && !lastRow.isTaskNotification && Boolean(lastRow.content?.trim());
    const missingReply = !running && !outcome && Boolean(prompt) && !replied && lastRow?.type !== 'error';
    const state = !prompt ? 'unknown' : outcome ?? (running ? (lastRow ? 'running' : 'awaiting')
      : lastRow?.type === 'error' ? 'failed' : replied ? 'completed' : missingReply ? 'unconfirmed' : 'unknown');
    const timestamp = (row?: ChatMessage) => {
      if (!row) return null;
      const value = new Date(row.timestamp).getTime();
      return Number.isFinite(value) ? value : null;
    };
    return {
      activity: { state, startedAt: timestamp(prompt), updatedAt: timestamp(lastRow), submittedAt: null } satisfies TerminalActivity,
      missingReply,
    };
  }, [messages, running]);

  return <TerminalReplyStatus activity={activity} sending={false} isActive={isActive}
    provider="acp" agentId={agentId} statusLabel={missingReply ? t('terminalChat.noFinalReply') : undefined} />;
}
