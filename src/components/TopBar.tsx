import { useState } from 'react';
import { Menu, X } from 'lucide-react';
import type { Screen } from '../types/game';

interface TopBarProps {
  screen: Screen;
  hasActiveSession: boolean;
  hasResults: boolean;
  onNavigate: (target: Screen) => void;
  onStartNew: () => void;
  isStarting: boolean;
}

export function TopBar({
  screen,
  hasActiveSession,
  hasResults,
  onNavigate,
  onStartNew,
  isStarting,
}: TopBarProps) {
  const [mobileOpen, setMobileOpen] = useState(false);

  const inCase = hasActiveSession && screen !== 'landing';

  const navItems: Array<{ label: string; target?: Screen; href?: string; active: boolean }> = inCase
    ? [
        { label: 'Workspace', target: 'workspace', active: screen === 'workspace' || screen === 'intro' },
        { label: 'Witnesses', target: 'interrogation', active: screen === 'interrogation' },
        { label: 'Evidence', target: 'evidence', active: screen === 'evidence' },
        { label: 'Accusation', target: hasResults ? 'results' : 'accusation', active: screen === 'accusation' || screen === 'results' },
      ]
    : [
        { label: 'Briefing', href: '#overview', active: false },
        { label: 'How to Play', href: '#how-to-play', active: false },
        { label: 'Case 0427', href: '#featured-case', active: false },
        { label: 'Rules', href: '#scoring-rules', active: false },
      ];

  const handleAction = () => {
    setMobileOpen(false);
    if (inCase && hasResults && screen !== 'results') {
      onNavigate('results');
    } else {
      onStartNew();
    }
  };

  const actionLabel = inCase
    ? hasResults && screen !== 'results'
      ? 'View Results'
      : 'New Investigation'
    : isStarting
      ? 'Opening File…'
      : 'Start Investigation';

  return (
    <header className="sticky top-0 z-40 border-b archival-rule bg-[#0e0d0c]/92 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-8 px-4 sm:px-6 lg:px-8">
        {/* Zone 1: Single text element wordmark */}
        <button
          type="button"
          onClick={() => {
            setMobileOpen(false);
            onNavigate(hasActiveSession ? 'workspace' : 'landing');
          }}
          className="font-serif text-xl font-semibold tracking-wide text-[#f0eae0] hover:text-[#dbc28c] whitespace-nowrap shrink-0 cursor-pointer"
        >
          The Unreliable Narrator
        </button>

        {/* Zone 2: 4 concise single-line navigation links */}
        <nav className="hidden md:flex items-center gap-7 text-sm text-[#bdb2a0]" aria-label="Primary navigation">
          {navItems.map((item) =>
            item.target ? (
              <button
                key={item.label}
                type="button"
                onClick={() => onNavigate(item.target!)}
                className={`relative py-1 whitespace-nowrap shrink-0 cursor-pointer hover:text-[#f0eae0] ${
                  item.active
                    ? 'text-[#dbc28c] after:absolute after:inset-x-0 after:-bottom-[19px] after:h-[1px] after:bg-[#c6a564]'
                    : ''
                }`}
              >
                {item.label}
              </button>
            ) : (
              <a
                key={item.label}
                href={item.href}
                className="py-1 whitespace-nowrap shrink-0 hover:text-[#f0eae0]"
              >
                {item.label}
              </a>
            ),
          )}
        </nav>

        {/* Zone 3: Single primary action */}
        <div className="hidden md:flex items-center shrink-0">
          <button
            type="button"
            onClick={handleAction}
            disabled={isStarting}
            className="rounded-sm bg-[#6e1d27] px-4 py-2 text-sm font-medium text-[#f5efe6] hover:bg-[#8a2835] disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {actionLabel}
          </button>
        </div>

        {/* Mobile menu button */}
        <button
          type="button"
          onClick={() => setMobileOpen((prev) => !prev)}
          aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
          className="md:hidden inline-flex h-10 w-10 items-center justify-center rounded-sm border archival-rule text-[#f0eae0] cursor-pointer"
        >
          {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>
      </div>

      {/* Mobile slide-down nav */}
      {mobileOpen && (
        <div className="md:hidden border-t archival-rule bg-[#151311] px-4 py-4">
          <nav className="flex flex-col gap-1" aria-label="Mobile navigation">
            {navItems.map((item) =>
              item.target ? (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    onNavigate(item.target!);
                  }}
                  className={`py-2.5 text-left text-sm cursor-pointer ${
                    item.active ? 'text-[#dbc28c] font-medium' : 'text-[#bdb2a0]'
                  }`}
                >
                  {item.label}
                </button>
              ) : (
                <a
                  key={item.label}
                  href={item.href}
                  onClick={() => setMobileOpen(false)}
                  className="py-2.5 text-sm text-[#bdb2a0] hover:text-[#f0eae0]"
                >
                  {item.label}
                </a>
              ),
            )}
            <button
              type="button"
              onClick={handleAction}
              disabled={isStarting}
              className="mt-3 w-full rounded-sm bg-[#6e1d27] px-4 py-3 text-sm font-medium text-[#f5efe6] hover:bg-[#8a2835] disabled:opacity-60 cursor-pointer"
            >
              {actionLabel}
            </button>
          </nav>
        </div>
      )}
    </header>
  );
}
