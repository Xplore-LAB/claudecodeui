import { Search, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

/** Search control shared by the workspace tool picker, plugin settings and paper library. */
export function ToolSearch({ value, onChange, label, onEnter }: {
  value: string; onChange: (query: string) => void; label: string; onEnter?: () => void;
}) {
  const { t } = useTranslation();
  return <div className="flex min-h-11 min-w-0 items-center gap-2 rounded-xl border border-transparent bg-muted/75 pl-3 focus-within:border-ring focus-within:bg-background">
    <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    <input type="search" value={value} aria-label={label} placeholder={label} enterKeyHint="search"
      onChange={event => onChange(event.target.value)}
      onKeyDown={event => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing && onEnter) {
          event.preventDefault();
          onEnter();
        }
      }}
      className="h-10 min-w-0 flex-1 bg-transparent pr-1 text-base outline-none md:text-sm [&::-webkit-search-cancel-button]:hidden" />
    {value && <button type="button" aria-label={t('toolbox.clear')} className="grid size-10 shrink-0 place-items-center rounded-full text-muted-foreground hover:text-foreground"
      onClick={event => {
        event.currentTarget.parentElement?.querySelector('input')?.focus();
        onChange('');
      }}><X size={16} /></button>}
  </div>;
}
