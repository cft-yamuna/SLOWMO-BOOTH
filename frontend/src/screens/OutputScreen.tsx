import { useCallback, useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '../api';
import GalleryStrip from '../components/GalleryStrip';
import { recordingElapsed, useTick, type SessionView } from '../hooks/useSession';
import type { GalleryItem, SessionSnapshot } from '../types';

/**
 * SCREEN 3 — the output tablet by the exit.
 *
 * Two regions, always both on screen:
 *   MAIN     the just-finished video with its QR code; between takes it shows
 *            the booth's live status, or whichever past clip someone tapped.
 *   GALLERY  tonight's earlier takes, scrolling by on their own — down the side
 *            on a wide screen, along the bottom on a portrait tablet.
 *
 * The QR points at the public Supabase URL for the clip, so a guest can scan it
 * on any network. It only appears once the background upload has finished: a QR
 * pointing at a LAN address is useless on a phone, so we show the upload's state
 * instead of a code that can't work.
 */
export default function OutputScreen({ view }: { view: SessionView }) {
  const { session } = view;
  const phase = session?.phase ?? 'idle';

  const [items, setItems] = useState<GalleryItem[]>([]);
  /** A past clip someone tapped in the gallery; cleared when a new take lands. */
  const [picked, setPicked] = useState<GalleryItem | null>(null);
  const wide = useIsWide();

  const liveFilename = phase === 'ready' ? session?.filename ?? null : null;

  const loadGallery = useCallback(() => {
    api
      .fetchVideos(40, liveFilename)
      .then(setItems)
      .catch(() => {
        /* a stale gallery is fine; the next poll will catch up */
      });
  }, [liveFilename]);

  // Refresh when a take finishes (so it joins the rail) and slowly otherwise, to
  // pick up clips recorded before this screen was opened.
  useEffect(() => {
    loadGallery();
    const id = window.setInterval(loadGallery, 20_000);
    return () => window.clearInterval(id);
  }, [loadGallery]);

  // A fresh take always takes over the main area from a tapped clip.
  const takeId = session?.takeId ?? 0;
  useEffect(() => {
    if (phase === 'ready') setPicked(null);
  }, [phase, takeId]);

  const showLive = phase === 'ready' && session?.filename && !picked;

  return (
    <div className={`flex h-full w-full ${wide ? 'flex-row' : 'flex-col'}`}>
      {/* --- MAIN --- */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center p-4 sm:p-6">
        {showLive && session ? (
          <VideoHero
            key={session.filename ?? 'live'}
            filename={session.filename as string}
            name={session.guest.name}
            shareUrl={session.shareUrl}
            shareStatus={session.shareStatus}
            fresh
          />
        ) : picked ? (
          <VideoHero
            key={picked.filename}
            filename={picked.filename}
            name={picked.name}
            shareUrl={picked.shareUrl ?? null}
            shareStatus={picked.shareStatus}
            onClose={() => setPicked(null)}
          />
        ) : (
          <IdlePanel view={view} />
        )}
      </div>

      {/* --- GALLERY --- */}
      <aside
        className={`relative shrink-0 border-white/10 ${
          wide ? 'w-[clamp(200px,22vw,300px)] border-l' : 'h-[clamp(160px,26vh,260px)] border-t'
        }`}
      >
        <header
          className={`pointer-events-none absolute z-10 ${
            wide ? 'inset-x-0 top-0 px-5 pb-6 pt-4' : 'left-5 top-3'
          } ${wide ? 'bg-gradient-to-b from-[#0b0b12] via-[#0b0b12]/80 to-transparent' : ''}`}
        >
          <span className="text-[11px] uppercase tracking-[0.3em] text-white/40">
            ✦ Tonight's moments
          </span>
        </header>

        <div className={`h-full w-full ${wide ? 'px-4 pb-4 pt-12' : 'px-4 pb-4 pt-9'}`}>
          <GalleryStrip items={items} vertical={wide} onSelect={setPicked} />
        </div>
      </aside>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main area: a video + its QR
// ---------------------------------------------------------------------------

function VideoHero({
  filename,
  name,
  shareUrl,
  shareStatus,
  fresh = false,
  onClose,
}: {
  filename: string;
  name: string;
  shareUrl: string | null;
  shareStatus: GalleryItem['shareStatus'];
  /** True for the take that just finished — gets the celebratory heading. */
  fresh?: boolean;
  onClose?: () => void;
}) {
  const [videoError, setVideoError] = useState(false);

  return (
    <div className="animate-fade-up flex h-full w-full items-center justify-center gap-6 xl:gap-10">
      {/* Portrait player (9:16) to match the 1080x1920 output. */}
      <div className="relative h-full max-h-full min-h-0 shrink aspect-[9/16] overflow-hidden rounded-[1.75rem] border border-white/10 bg-black shadow-2xl">
        {videoError ? (
          <div className="flex h-full flex-col items-center justify-center p-6 text-center text-white/60">
            <span className="mb-3 text-4xl">😕</span>
            Couldn't load this video.
          </div>
        ) : (
          <video
            key={filename}
            src={api.videoFileUrl(filename)}
            autoPlay
            muted
            loop
            playsInline
            onError={() => setVideoError(true)}
            className="h-full w-full object-contain"
          />
        )}
      </div>

      {/* Details + QR beside the video. */}
      <div className="flex max-w-xs flex-col items-start justify-center gap-5">
        <div>
          {fresh && (
            <p className="mb-1 text-xs uppercase tracking-[0.3em] text-gold-light">✦ Just captured</p>
          )}
          <h2 className="heading-serif text-3xl leading-tight xl:text-4xl">
            {name ? (
              <>
                {fresh ? 'Thank you, ' : ''}
                <span className="shimmer-text">{name}</span>
                {fresh ? '!' : ''}
              </>
            ) : (
              'Your slow-motion moment'
            )}
          </h2>
          <p className="mt-2 text-white/60">
            {fresh ? 'Scan the code to take your clip home.' : 'Scan to watch this clip again.'}
          </p>
        </div>

        <ShareQr shareUrl={shareUrl} shareStatus={shareStatus} />

        {onClose && (
          <button
            onClick={onClose}
            className="rounded-full border border-white/20 bg-white/5 px-5 py-2 text-sm text-white/70 transition hover:bg-white/10 hover:text-white"
          >
            ← Back
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * The QR panel. Four states, because a code that can't be scanned usefully is
 * worse than an honest message:
 *   pending  cloud upload still running
 *   ready    public URL — a real, scannable code
 *   off      cloud sharing isn't configured on this booth
 *   failed   the upload didn't make it
 */
function ShareQr({
  shareUrl,
  shareStatus,
}: {
  shareUrl: string | null;
  shareStatus: GalleryItem['shareStatus'];
}) {
  const ready = shareStatus === 'ready' && Boolean(shareUrl);

  return (
    <div className="flex h-[232px] w-[216px] shrink-0 flex-col items-center justify-center gap-2 rounded-2xl bg-white p-4">
      {ready ? (
        <>
          <QRCodeSVG value={shareUrl as string} size={180} includeMargin={false} />
          <span className="max-w-[188px] text-center text-[11px] leading-snug text-black/60">
            Scan to watch &amp; download on your phone
          </span>
        </>
      ) : shareStatus === 'pending' ? (
        <>
          <div className="flex h-[180px] w-[180px] items-center justify-center">
            <div className="h-10 w-10 animate-slow-spin rounded-full border-2 border-black/15 border-t-black/60" />
          </div>
          <span className="text-[11px] text-black/60">Generating QR code…</span>
        </>
      ) : (
        <div className="flex h-[180px] w-[180px] flex-col items-center justify-center gap-2 text-center">
          <span className="text-3xl">{shareStatus === 'off' ? '📁' : '📶'}</span>
          <span className="px-2 text-[11px] leading-snug text-black/60">
            {shareStatus === 'off'
              ? 'Cloud sharing is off for this booth — ask the host for your clip.'
              : "Couldn't create the share link. Ask the host to send it to you."}
          </span>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main area between takes
// ---------------------------------------------------------------------------

/** What the main area shows when there's no finished video to display. */
function IdlePanel({ view }: { view: SessionView }) {
  const { session, connected, offset } = view;
  const phase = session?.phase ?? 'idle';
  const now = useTick(phase === 'recording' ? 100 : 500, true);
  const elapsed = recordingElapsed(session, offset, now);

  const live = describe(session, phase, elapsed);

  return (
    <div className="animate-fade-up flex max-w-xl flex-col items-center justify-center px-6 text-center">
      <span className="mb-5 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-4 py-1.5 text-xs uppercase tracking-[0.3em] text-gold-light">
        ✦ Cinematic Photo Booth
      </span>

      <h1 className="heading-serif text-5xl sm:text-6xl">
        <span className="shimmer-text">SlowMo Booth</span>
      </h1>

      {live ? (
        <>
          <p className="mt-8 text-2xl text-white/85">{live.headline}</p>
          {live.detail && <p className="mt-2 text-white/50">{live.detail}</p>}
          {phase === 'processing' && session && (
            <div className="mt-8 h-2 w-64 max-w-[70vw] overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-gradient-to-r from-gold to-gold-light transition-all duration-500"
                style={{ width: `${Math.max(5, Math.min(100, session.progress))}%` }}
              />
            </div>
          )}
        </>
      ) : (
        <p className="mt-8 max-w-md text-lg leading-relaxed text-white/55">
          Your finished video appears here with a QR code to take it home. Start at the
          tablet by the queue.
        </p>
      )}

      {!connected && (
        <p className="mt-8 rounded-full bg-amber-500/10 px-4 py-1.5 text-xs text-amber-200">
          Reconnecting to the booth server…
        </p>
      )}
    </div>
  );
}

function describe(
  session: SessionSnapshot | null,
  phase: SessionSnapshot['phase'],
  elapsed: number,
): { headline: string; detail?: string } | null {
  if (!session) return null;
  const who = session.guest.name;
  switch (phase) {
    case 'arming':
      return { headline: who ? `${who} is getting ready…` : 'Getting ready…' };
    case 'recording': {
      const counting = elapsed < session.countdown;
      return counting
        ? {
            headline: `Starting in ${Math.max(1, Math.ceil(session.countdown - elapsed))}…`,
            detail: session.styleName ?? undefined,
          }
        : { headline: 'Rolling!', detail: session.styleName ?? undefined };
    }
    case 'processing':
      return {
        headline: who ? `Creating ${who}'s slow-motion…` : 'Creating the slow-motion…',
        detail: session.message,
      };
    case 'error':
      return { headline: 'That take needs another go', detail: session.error ?? undefined };
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------

/**
 * True on a landscape/desktop-width screen, where the gallery goes down the
 * side; false on a portrait tablet, where it goes along the bottom.
 */
function useIsWide(): boolean {
  const query = '(min-width: 1024px)';
  const [wide, setWide] = useState(() => window.matchMedia(query).matches);

  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = () => setWide(mql.matches);
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  return wide;
}
