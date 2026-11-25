import { useState } from 'react';
import { ROLE_LABELS, roleUrl } from '../roles';
import type { Role } from '../types';

const ORDER: Role[] = ['entry', 'camera', 'output'];

/**
 * Shown the first time a device opens the booth without a role in its URL.
 *
 * Pick once and it's remembered, so a tablet relaunched from its home screen
 * comes back as the same screen. Each card also shows the direct link, which is
 * what you'd actually type on the other two devices during setup.
 */
export default function RolePicker({ onPick }: { onPick: (role: Role) => void }) {
  const [copied, setCopied] = useState<Role | null>(null);

  async function copy(role: Role) {
    try {
      await navigator.clipboard.writeText(roleUrl(role));
      setCopied(role);
      window.setTimeout(() => setCopied(null), 2000);
    } catch {
      /* clipboard blocked (http on some browsers) — the URL is on screen anyway */
    }
  }

  return (
    <div className="h-full w-full overflow-y-auto">
      <div className="mx-auto flex min-h-full max-w-5xl flex-col justify-center px-6 py-10">
        <div className="animate-fade-up">
          <header className="text-center">
            <h1 className="heading-serif text-4xl sm:text-5xl">
              <span className="shimmer-text">SlowMo Booth</span>
            </h1>
            <p className="mt-3 text-white/60">
              The booth runs on three screens. Which one is this device?
            </p>
          </header>

          <div className="mt-10 grid gap-4 md:grid-cols-3">
            {ORDER.map((role, i) => {
              const meta = ROLE_LABELS[role];
              return (
                <div key={role} className="glass flex flex-col p-6">
                  <span className="text-3xl">{meta.icon}</span>
                  <h2 className="heading-serif mt-3 text-2xl">
                    {i + 1}. {meta.title}
                  </h2>
                  <p className="mt-0.5 text-xs uppercase tracking-[0.2em] text-gold-light/80">
                    {meta.where}
                  </p>
                  <p className="mt-3 flex-1 text-sm leading-relaxed text-white/55">{meta.blurb}</p>

                  <button
                    onClick={() => onPick(role)}
                    className="mt-5 w-full rounded-full bg-gradient-to-r from-gold-light via-gold to-gold-light px-5 py-3 font-semibold text-[#1a1206] transition-transform duration-200 hover:scale-[1.02] active:scale-[0.98]"
                  >
                    Use this screen
                  </button>

                  <button
                    onClick={() => copy(role)}
                    title={roleUrl(role)}
                    className="mt-2 w-full truncate rounded-full border border-white/15 px-4 py-2 text-xs text-white/45 transition hover:bg-white/5 hover:text-white/70"
                  >
                    {copied === role ? 'Link copied ✓' : `?role=${role} — copy link`}
                  </button>
                </div>
              );
            })}
          </div>

          <p className="mt-8 text-center text-xs leading-relaxed text-white/30">
            Open the matching link on each device — they stay in sync automatically.
            <br />
            To change a device later, open it with a different <code>?role=</code> in the URL.
          </p>
        </div>
      </div>
    </div>
  );
}
