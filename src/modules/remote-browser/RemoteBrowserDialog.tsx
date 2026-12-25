import { cloneElement, createContext, useContext, useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEventHandler, ReactElement, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';

import { getRemoteBrowserUrl } from '@/shared/api';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/shared/ui';

const bundle = import.meta.env.VITE_DESKTOP_VIEWER;
const viewerPage = bundle ? import.meta.env.BASE_URL + bundle : undefined;
const OpenBrowserContext = createContext<(() => void) | null>(null);

/** Keep the desktop session outside chat rows that can be replaced during a refresh. */
export function RemoteBrowserProvider({ children }: { children: ReactNode }) {
  return <BrowserHost>{children}</BrowserHost>;
}

type BrowserTrigger = ReactElement<{ onClick?: MouseEventHandler<HTMLElement> }>;

export function RemoteBrowserDialog({ trigger }: { trigger: BrowserTrigger }) {
  const openBrowser = useContext(OpenBrowserContext);
  if (!openBrowser) return <BrowserHost trigger={trigger} />;
  return cloneElement(trigger, {
    onClick(event) {
      event.stopPropagation();
      trigger.props.onClick?.(event);
      openBrowser();
    },
  });
}

function BrowserHost({ trigger, children }: { trigger?: ReactElement; children?: ReactNode }) {
  const { t } = useTranslation('sidebar');
  // Keeps the iframe mounted only during an active viewer session.
  const [open, setOpen] = useState(false);
  // Holds the authorized URL once available and shows status during the ticket request.
  const [viewer, setViewer] = useState<{ url?: string; error?: boolean; generation?: number }>({});
  const requestId = useRef(0);
  const frame = useRef<HTMLIFrameElement>(null);

  // Request a single-use ticket only after the bundled viewer has finished loading.
  const authorize = useCallback((id: number, target?: Window) => {
    void getRemoteBrowserUrl().then(url => {
      if (id !== requestId.current) return;
      if (target) {
        if (target === frame.current?.contentWindow) target.location.replace(url);
      } else setViewer({ url });
    }).catch(() => { if (id === requestId.current) setViewer({ error: true }); });
  }, []);

  const connect = useCallback(() => {
    const id = ++requestId.current;
    setViewer({ url: viewerPage, generation: id });
    if (!viewerPage) authorize(id);
  }, [authorize]);

  useEffect(() => {
    if (!open || viewer.url !== viewerPage || !viewerPage) return;
    const timer = window.setTimeout(() => {
      if (!frame.current?.contentWindow?.location.hash) {
        ++requestId.current;
        setViewer({ error: true });
      }
    }, 25000);
    return () => window.clearTimeout(timer);
  }, [open, viewer.url, viewer.generation]);

  useEffect(() => {
    if (!open || !viewer.url) return;
    function reconnect(event: MessageEvent) {
      if (event.origin === window.location.origin &&
          event.source === frame.current?.contentWindow &&
          event.data === 'cloudcli:remote-browser-reconnect') {
        connect();
      }
    }
    window.addEventListener('message', reconnect);
    return () => window.removeEventListener('message', reconnect);
  }, [open, viewer.url, connect]);

  function changeOpen(next: boolean) {
    setOpen(next);
    if (next) {
      connect();
    } else {
      ++requestId.current;
      setViewer({});
    }
  }

  const openBrowser = useCallback(() => {
    setOpen(true);
    connect();
  }, [connect]);

  const label = t('actions.remoteBrowser');
  return (
    <>
      <OpenBrowserContext.Provider value={openBrowser}>{children}</OpenBrowserContext.Provider>
      <Dialog open={open} onOpenChange={changeOpen}>
        {trigger && <DialogTrigger asChild>{trigger}</DialogTrigger>}
        <DialogContent aria-label={label} wrapperClassName="z-[200]" className="flex h-[100dvh] w-screen max-w-none flex-col gap-0 rounded-none p-0 sm:max-w-none lg:h-[94dvh] lg:w-[96vw] lg:rounded-xl">
          <div className="flex items-center justify-between gap-2 px-3">
            <DialogTitle>{label}</DialogTitle>
            <button type="button" aria-label={t('common:buttons.close')} onClick={() => changeOpen(false)}
              className="flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-muted">
              <X aria-hidden="true" className="h-5 w-5" />
            </button>
          </div>
          {viewer.url
            ? <iframe key={viewer.generation} ref={frame} title={label}
                onLoad={event => {
                  const target = event.currentTarget.contentWindow;
                  if (viewerPage && target && viewer.generation === requestId.current &&
                      target.location.pathname === viewerPage && !target.location.hash) {
                    authorize(viewer.generation, target);
                  }
                }} className="min-h-0 w-full flex-1 rounded-md bg-black" src={viewer.url} />
            : <div className="m-auto px-3 text-center text-sm text-muted-foreground">
              <p role="status">
                {t(viewer.error ? 'actions.remoteBrowserUnavailable' : 'actions.remoteBrowserConnecting')}
              </p>
              {viewer.error && <button type="button" className="mt-2 underline" onClick={connect}>
                {t('common:buttons.retry')}
              </button>}
            </div>}
        </DialogContent>
      </Dialog>
    </>
  );
}
