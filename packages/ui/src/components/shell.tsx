import { ReactNode } from 'react';
import { useAuth } from '../auth/auth-context';
import { Badge, Button } from './ui';

export interface NavItem {
  label: string;
  to: string;
  visible: boolean;
}

/** Application frame: navigation filtered by permission, workplace and user menu. */
export function AppShell({
  product,
  nav,
  renderLink,
  onSwitchWorkplace,
  banner,
  children,
}: {
  product: string;
  nav: NavItem[];
  renderLink: (item: NavItem) => ReactNode;
  onSwitchWorkplace?: () => void;
  /** Shown above the page content on every screen (e.g. subscription warnings). */
  banner?: ReactNode;
  children: ReactNode;
}) {
  const { me, logout, workplaces } = useAuth();
  return (
    <div className="flex min-h-screen">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-10 focus:bg-white focus:p-2"
      >
        Skip to content
      </a>
      <aside className="hidden w-60 shrink-0 border-r border-slate-200 bg-white md:block">
        <div className="px-5 py-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-teal-700">{product}</p>
          <p className="mt-1 truncate font-semibold text-slate-900" title={me?.workplace?.name}>
            {me?.workplace?.name}
          </p>
          {me?.readOnly && (
            <div className="mt-2">
              <Badge tone="warning">Support access · read-only</Badge>
            </div>
          )}
        </div>
        <nav aria-label="Main" className="px-3">
          <ul className="space-y-0.5">
            {nav
              .filter((n) => n.visible)
              .map((n) => (
                <li key={n.to}>{renderLink(n)}</li>
              ))}
          </ul>
        </nav>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-end gap-3 border-b border-slate-200 bg-white px-6 py-3">
          <span className="text-sm text-slate-700">{me?.user.name}</span>
          {onSwitchWorkplace && workplaces.length > 1 && (
            <Button variant="secondary" onClick={onSwitchWorkplace}>
              Switch workplace
            </Button>
          )}
          <Button variant="ghost" onClick={() => void logout()}>
            Sign out
          </Button>
        </header>
        <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-6 py-8">
          {banner && <div className="mb-6">{banner}</div>}
          {children}
        </main>
      </div>
    </div>
  );
}
