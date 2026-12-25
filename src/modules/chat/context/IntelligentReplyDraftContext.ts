import { createContext } from 'react';

/** Connects the chat transcript's assistant forms to its active composer. */
export const IntelligentReplyDraftContext = createContext<((response: string) => boolean) | null>(null);

/** Sends a reply from the current actionable native DSH card through the normal chat pipeline. */
export const NativeDshSendContext = createContext<((response: string) => Promise<boolean>) | null>(null);

/** Carries a native card's state derived from its position in the transcript. */
export type NativeDshTurn = {
  active: boolean;
  running?: boolean;
  response?: string;
  sessionId?: string;
  messageId?: string;
};

export const NativeDshTurnContext = createContext<NativeDshTurn | null>(null);
