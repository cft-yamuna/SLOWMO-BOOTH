import { useCallback, useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '../api';
import GalleryStrip from '../components/GalleryStrip';
import type { SessionView } from '../hooks/useSession';
import type { GalleryItem } from '../types';

/** How long a tapped past clip plays before the latest one comes back. */
const PICKED_SECONDS = 60;

/**
 * SCREEN 3 — the output tablet by the exit.
 *
 * Two regions, always both on screen:
 *   MAIN     the latest finished video with its QR code. It stays there, looping,
 *            until a newer one is ready — no progress, no booth status.
 *   GALLERY  earlier takes, scrolling by on their own — down the side on a wide
 *            screen, along the bottom on a portrait tablet. Tapping one plays it
 *            in the main area for a while.
 *
 * The QR points at the public Supabase URL for the clip, so a guest can scan it
 * on any network. It fades in once the background upload has finished: a QR
 * pointing at a LAN address is useless on a phone.
 */
export default function OutputScreen({ view }: { view: SessionView }) {
  const latest = view.session?.latest ?? null;
  const latestFilename = latest?.filename ?? null;

  const [items, setItems] = useState<GalleryItem[]>([]);
  /** A past clip someone tapped in the gallery. */
  const [picked, setPicked] = useState<GalleryItem | null>(null);
  const wide = useIsWide();

  const loadGallery = useCallback(() => {
    api
      .fetchVideos(40, latestFilename)
      .then(setItems)
      .catch(() => {
        /* a stale gallery is fine; the next poll will catch up */
      });
  }, [latestFilename]);

  // Refresh when a new clip lands (the previous one joins the rail) and slowly
  // otherwise, to pick up share links that resolved later.
  useEffect(() => {
    loadGallery();
    const id = window.setInterval(loadGallery, 20_000);
    return () => window.clearInterval(id);
  }, [loadGallery]);

  // A new clip always takes over from a tapped one…
  useEffect(() => setPicked(null), [latestFilename]);

  // …and a tapped one steps aside by itself.
  useEffect(() => {
    if (!picked) return;
    const id = window.setTimeout(() => setPicked(null), PICKED_SECONDS * 1000);
    return () => window.clearTimeout(id);
  }, [picked]);

  const shown = picked ?? latest;

  return (
    <div className={`flex h-full w-full ${wide ? 'flex-row' : 'flex-col'}`}>
      {/* --- MAIN --- */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center p-4 sm:p-6">
        {shown ? (
          <VideoHero
            key={shown.filename}
            item={shown}
            fresh={!picked}
            onClose={picked ? () => setPicked(null) : undefined}
          />
        ) : (
          view.session && <Welcome />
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
  item,
  fresh,
  onClose,
}: {
  item: GalleryItem;
  /** True for the latest clip, false for a past one tapped in the gallery. */
  fresh: boolean;
  onClose?: () => void;
}) {
  const { filename, name, shareUrl, shareStatus } = item;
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
            <p className="mb-1 text-xs uppercase tracking-[0.3em] text-gold-light">✦ Latest moment</p>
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
          {shareStatus === 'ready' && (
            <p className="mt-2 text-white/60">
              {fresh ? 'Scan the code to take your clip home.' : 'Scan to watch this clip again.'}
            </p>
          )}
        </div>

        <ShareQr shareUrl={shareUrl ?? null} shareStatus={shareStatus} />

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
 *   pending  cloud upload still running: the space is kept, the code fades in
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
    <div
      className={`flex h-[232px] w-[216px] shrink-0 flex-col items-center justify-center gap-2 rounded-2xl bg-white p-4 transition-opacity duration-700 ${
        shareStatus === 'pending' ? 'opacity-0' : 'opacity-100'
      }`}
    >
      {ready ? (
        <>
          <QRCodeSVG value={shareUrl as string} size={180} includeMargin={false} />
          <span className="max-w-[188px] text-center text-[11px] leading-snug text-black/60">
            Scan to watch &amp; download on your phone
          </span>
        </>
      ) : shareStatus === 'pending' ? null : (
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
// Before the very first clip
// ---------------------------------------------------------------------------

function Welcome() {
  return (
    <div className="animate-fade-up flex max-w-xl flex-col items-center justify-center px-6 text-center">
      <span className="mb-5 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-4 py-1.5 text-xs uppercase tracking-[0.3em] text-gold-light">
        ✦ Cinematic Photo Booth
      </span>
      <h1 className="heading-serif text-5xl sm:text-6xl">
        <span className="shimmer-text">SlowMo Booth</span>
      </h1>
      <p className="mt-8 max-w-md text-lg leading-relaxed text-white/55">
        Your finished video appears here with a QR code to take it home. Start at the tablet
        by the queue.
      </p>
    </div>
  );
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
