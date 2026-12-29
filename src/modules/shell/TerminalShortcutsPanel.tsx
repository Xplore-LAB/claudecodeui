import { type MutableRefObject, useCallback, useLayoutEffect, useRef, useState } from 'react';
import {
  Clipboard,
  ArrowDownToLine,
  ArrowUp,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Terminal } from '@xterm/xterm';

import { sendSocketMessage } from '@/modules/shell/utils/socket';

type Shortcut =
  | { type: 'key'; id: string; label: string; sequence: string }
  | { type: 'modifier'; id: string; label: string; modifier: 'ctrl' | 'alt' }
  | { type: 'arrow'; id: string; sequence: string; icon: 'up' | 'down' | 'left' | 'right' };

const MOBILE_KEYS: Shortcut[] = [
  { type: 'key', id: 'esc', label: 'Esc', sequence: '\x1b' },
  { type: 'key', id: 'tab', label: 'Tab', sequence: '\t' },
  { type: 'key', id: 'shift-tab', label: '\u21e7Tab', sequence: '\x1b[Z' },
  { type: 'modifier', id: 'ctrl', label: 'CTRL', modifier: 'ctrl' },
  { type: 'modifier', id: 'alt', label: 'ALT', modifier: 'alt' },
  { type: 'arrow', id: 'arrow-up', sequence: '\x1b[A', icon: 'up' },
  { type: 'arrow', id: 'arrow-down', sequence: '\x1b[B', icon: 'down' },
  { type: 'arrow', id: 'arrow-left', sequence: '\x1b[D', icon: 'left' },
  { type: 'arrow', id: 'arrow-right', sequence: '\x1b[C', icon: 'right' },
  { type: 'key', id: 'ctrl-c', label: 'Ctrl+C', sequence: '\x03' },
];

const ARROW_ICONS = {
  up: ArrowUp,
  down: ArrowDown,
  left: ArrowLeft,
  right: ArrowRight,
} as const;

type TerminalShortcutsPanelProps = {
  wsRef: MutableRefObject<WebSocket | null>;
  terminalRef: MutableRefObject<Terminal | null>;
  isConnected: boolean;
  inputModifierRef: MutableRefObject<((data: string) => string) | null>;
};

const preventFocusSteal = (e: React.PointerEvent) => e.preventDefault();

const KEY_BTN =
  'min-h-10 min-w-10 shrink-0 rounded-md border border-border bg-muted px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors select-none active:bg-blue-600 active:text-white active:border-blue-600 disabled:cursor-not-allowed disabled:opacity-40';
const KEY_BTN_ACTIVE =
  'min-h-10 min-w-10 shrink-0 rounded-md border border-blue-500 bg-blue-600 px-2.5 py-1.5 text-xs font-medium text-white transition-colors select-none disabled:cursor-not-allowed disabled:opacity-40';
const ICON_BTN =
  'min-h-10 min-w-10 shrink-0 rounded-md border border-border bg-muted p-1.5 text-foreground transition-colors select-none active:bg-blue-600 active:text-white active:border-blue-600 disabled:cursor-not-allowed disabled:opacity-40';

/** Rendered by Shell's full and minimal views to send keys a mobile keyboard cannot produce, such as Esc, Tab, Ctrl and the arrows. */
export default function TerminalShortcutsPanel(props: TerminalShortcutsPanelProps) {
  // A new connection starts with no pending shortcut or clipboard operation.
  return <ShortcutKeys key={props.isConnected ? 'connected' : 'idle'} {...props} />;
}

function ShortcutKeys({
  wsRef,
  terminalRef,
  isConnected,
  inputModifierRef,
}: TerminalShortcutsPanelProps) {
  const { t } = useTranslation('settings');
  // Reflect the pending modifiers until the next key or disconnect.
  const [ctrlActive, setCtrlActive] = useState(false);
  // Alt can be combined with Ctrl for modified cursor keys.
  const [altActive, setAltActive] = useState(false);

  // Clipboard permission failures need visible feedback on mobile WebViews.
  const [pasteError, setPasteError] = useState(false);
  const pendingPaste = useRef<WebSocket | null>(null);

  useLayoutEffect(() => () => { pendingPaste.current = null; }, []);

  useLayoutEffect(() => {
    if (!isConnected || (!ctrlActive && !altActive)) return;
    inputModifierRef.current = data => {
      // Consume synchronously: xterm can emit two input frames before React renders.
      inputModifierRef.current = null;
      setCtrlActive(false);
      setAltActive(false);
      const arrow = /^\x1b(?:\[|O)([ABCD])$/.exec(data);
      if (arrow) {
        const modifier = 1 + (ctrlActive ? 4 : 0) + (altActive ? 2 : 0);
        return `\x1b[1;${modifier}${arrow[1]}`;
      }
      // Do not rewrite multi-character IME, paste, or terminal protocol frames.
      if (data.length !== 1) return data;
      let key = data;
      if (ctrlActive) {
        if (/^[a-zA-Z@-\x5f ]$/.test(key)) key = String.fromCharCode(key.charCodeAt(0) & 31);
        else if (key === '?') key = '\x7f';
      }
      return altActive ? '\x1b' + key : key;
    };
    return () => { inputModifierRef.current = null; };
  }, [ctrlActive, altActive, isConnected, inputModifierRef]);

  const handleKeyPress = (sequence: string) => {
    const data = inputModifierRef.current?.(sequence) ?? sequence;
    sendSocketMessage(wsRef.current, { type: 'input', data });
  };

  const scrollToBottom = useCallback(() => {
    terminalRef.current?.scrollToBottom();
  }, [terminalRef]);

  const pasteFromClipboard = async () => {
    const socket = wsRef.current;
    if (!socket || pendingPaste.current) return;
    pendingPaste.current = socket;
    setPasteError(false);
    setAltActive(false);
    setCtrlActive(false);
    try {
      const text = await navigator.clipboard.readText();
      if (pendingPaste.current !== socket || socket !== wsRef.current) return;
      if (text && socket.readyState === WebSocket.OPEN) sendSocketMessage(socket, { type: 'input', data: text });
      else setPasteError(true);
    } catch {
      if (pendingPaste.current === socket) setPasteError(true);
    } finally {
      if (pendingPaste.current === socket) pendingPaste.current = null;
    }
  };

  return (
    <div className="relative z-20 min-w-0 shrink-0 px-2 pb-safe-area-inset-bottom md:hidden">
      {pasteError && (
        <button type="button" className="absolute inset-x-2 bottom-full rounded-lg border bg-popover p-2 text-xs"
          onClick={() => setPasteError(false)}>
          <span role="alert">{t('terminalShortcuts.pasteFailed')}</span>
        </button>
      )}
      <div className="pointer-events-auto flex items-center gap-1 overflow-x-auto rounded-lg border border-border bg-card/95 px-1.5 py-1.5 shadow-lg backdrop-blur-sm [-webkit-overflow-scrolling:touch] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <button
          type="button"
          onPointerDown={preventFocusSteal}
          onClick={() => {
            void pasteFromClipboard();
          }}
          disabled={!isConnected}
          className={ICON_BTN}
          title={t('terminalShortcuts.paste', { defaultValue: 'Paste' })}
          aria-label={t('terminalShortcuts.paste', { defaultValue: 'Paste' })}
        >
          <Clipboard className="h-4 w-4" />
        </button>

        {MOBILE_KEYS.map((key) => {
          if (key.type === 'modifier') {
            const isActive = key.modifier === 'ctrl' ? ctrlActive : altActive;
            const toggle =
              key.modifier === 'ctrl'
                ? () => setCtrlActive((v) => !v)
                : () => setAltActive((v) => !v);
            return (
              <button
                type="button"
                key={key.id}
                onPointerDown={preventFocusSteal}
                onClick={toggle}
                aria-pressed={isActive}
                disabled={!isConnected}
                className={isActive ? KEY_BTN_ACTIVE : KEY_BTN}
              >
                {key.label}
              </button>
            );
          }

          if (key.type === 'arrow') {
            const Icon = ARROW_ICONS[key.icon];
            return (
              <button
                type="button"
                key={key.id}
                onPointerDown={preventFocusSteal}
                onClick={() => handleKeyPress(key.sequence)}
                aria-label={t(`terminalShortcuts.arrow${key.icon[0].toUpperCase()}${key.icon.slice(1)}`)}
                disabled={!isConnected}
                className={ICON_BTN}
              >
                <Icon className="h-4 w-4" />
              </button>
            );
          }

          return (
            <button
              type="button"
              key={key.id}
              onPointerDown={preventFocusSteal}
              onClick={() => handleKeyPress(key.sequence)}
              disabled={!isConnected}
              className={KEY_BTN}
            >
              {key.label}
            </button>
          );
        })}

        <button
          type="button"
          onPointerDown={preventFocusSteal}
          onClick={scrollToBottom}
          disabled={!isConnected}
          className={ICON_BTN}
          title={t('terminalShortcuts.scrollDown')}
          aria-label={t('terminalShortcuts.scrollDown')}
        >
          <ArrowDownToLine className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
