import type { LLMProvider } from '@/shared/types';
import { Bot } from 'lucide-react';
import ClaudeLogo from '@/shared/ui/ClaudeLogo';
import CodexLogo from '@/shared/ui/CodexLogo';
import CursorLogo from '@/shared/ui/CursorLogo';
import OpenCodeLogo from '@/shared/ui/OpenCodeLogo';

type LLMProviderLogoProps = {
  provider?: LLMProvider | string | null;
  agentId?: string | null;
  className?: string;
};

/** Used by the chat, onboarding, project-workspace, settings and sidebar modules to show which coding agent a session or project belongs to. */
export function LLMProviderLogo({
  provider = 'claude',
  agentId,
  className = 'w-5 h-5',
}: LLMProviderLogoProps) {
  // Full-color icon from Google Antigravity's press assets.
  if (agentId === 'agy') {
    return <img src={`${import.meta.env.BASE_URL}icons/antigravity.png`} alt="Antigravity" className={className} />;
  }

  if (provider === 'cursor') {
    return <CursorLogo className={className} />;
  }

  if (provider === 'codex') {
    return <CodexLogo className={className} />;
  }

  if (provider === 'opencode') {
    return <OpenCodeLogo className={className} />;
  }

  if (provider === 'acp') return <Bot className={className} aria-hidden />;

  return <ClaudeLogo className={className} />;
}
