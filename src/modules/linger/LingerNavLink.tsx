import { Sparkles } from 'lucide-react';
import { NavLink } from 'react-router-dom';

/** Used by the expanded and collapsed CloudCLI sidebar to enter the independent Linger workspace. */
export function LingerNavLink({ compact = false }: { compact?: boolean }) {
  return (
    <NavLink
      to="/linger"
      aria-label="Linger"
      title="Linger"
      className={({ isActive }) => `flex items-center rounded-lg text-sm transition-colors hover:bg-accent ${compact ? 'h-8 w-8 justify-center' : 'mb-2 h-10 w-full gap-3 px-2'} ${isActive ? 'bg-accent text-foreground' : 'text-foreground'}`}
    >
      <Sparkles className={compact ? 'h-4 w-4 text-teal-600 dark:text-teal-400' : 'h-5 w-5 text-teal-600 dark:text-teal-400'} strokeWidth={1.7} />
      {!compact && <span>Linger</span>}
    </NavLink>
  );
}
