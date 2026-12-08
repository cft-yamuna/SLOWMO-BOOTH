import { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '../api';

type QrState =
  | { kind: 'loading' } // cloud upload still in progress
  | { kind: 'cloud'; url: string } // public Supabase link ready
  | { kind: 'failed' }; // upload failed — never show a useless localhost QR

/**
 * Output screen — final processed video (autoplay, muted, loop), a thank-you, a
 * download button, a restart button, and a QR code. The QR shows "Generating…"
 * while the background cloud upload finishes, then reveals the public link.
 */
export default function Output({
  name,
  filename,
  onRestart,
  tablet = false,
}: {
  name: string;
  filename: string;
  onRestart: () => Promise<void>;
  tablet?: boolean;
}) {
  const [videoError, setVideoError] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [qr, setQr] = useState<QrState>({ kind: 'loading' });

  const playUrl = api.videoFileUrl(filename);
  const downloadUrl = api.downloadUrl(filename);
  // Local capture starts before name entry; /tab captures with a name already
  // known. Either way, give the guest a personalized download filename.
  const downloadName = `${(name || 'slowmo').replace(/[^a-z0-9-_ ]/gi, '').trim() || 'slowmo'}-slowmo.mp4`;

  // Poll the backend for the cloud-share status. The video upload happens in the
  // background (so it doesn't delay this screen); once it's ready we swap the
  // "Generating…" placeholder for the real QR. Cloud off/failed -> local link.
  useEffect(() => {
    let active = true;
    let tries = 0;

    const poll = async () => {
      if (!active) return;
      try {
        const info = await api.fetchLatest();
        if (active && info.filename === filename) {
          if (info.shareStatus === 'ready' && info.shareUrl) {
            setQr({ kind: 'cloud', url: info.shareUrl });
            return;
          }
          if (info.shareStatus === 'off' || info.shareStatus === 'failed') {
            setQr({ kind: 'failed' }); // never fall back to a localhost QR
            return;
          }
        }
      } catch {
        /* keep polling */
      }
      // Safety net: stop waiting after ~120s.
      if (++tries > 80) {
        if (active) setQr({ kind: 'failed' });
        return;
      }
      if (active) window.setTimeout(poll, 1500);
    };
    poll();
    return () => {
      active = false;
    };
  }, [filename]);

  return (
    <div className={`flex w-full items-center justify-center p-4 sm:p-8 ${tablet ? 'min-h-full' : 'h-full'}`}>
      <div className={`animate-fade-up flex w-full max-w-6xl flex-col items-center justify-center gap-8 lg:flex-row lg:gap-12 ${tablet ? '' : 'h-full max-h-[94vh]'}`}>
        {/* Portrait video player (9:16) to match the 1080x1920 output, sized by
            screen height. Sits on the LEFT; the details + QR sit to its right. */}
        <div className={`relative aspect-[9/16] shrink-0 overflow-hidden rounded-[2rem] border border-white/10 bg-black shadow-2xl ${tablet ? 'h-[48vh] sm:h-[60vh]' : 'h-[60vh] lg:h-[82vh]'}`}>
          {videoError ? (
            <div className="flex h-full flex-col items-center justify-center p-6 text-center text-white/60">
              <span className="mb-3 text-4xl">😕</span>
              Couldn't load the video.
            </div>
          ) : (
            <video
              key={filename}
              src={playUrl}
              autoPlay
              muted
              loop
              playsInline
              controls
              onError={() => setVideoError(true)}
              className="h-full w-full object-contain"
            />
          )}
        </div>

        {/* Details + QR + actions — to the RIGHT of the video on wide screens */}
        <div className="flex flex-col items-center justify-center gap-6 text-center lg:items-start lg:text-left">
          <div>
            <h2 className="heading-serif text-4xl sm:text-5xl">
              Thank you, <span className="shimmer-text">{name}</span>!
            </h2>
            <p className="mt-3 text-lg text-white/65">Your slow-motion memory is ready.</p>
          </div>

          {/* QR — beside the video. Shows a "Generating…" placeholder until the
              background cloud upload finishes, then reveals the scannable code. */}
          <div className="flex h-[216px] w-[200px] flex-col items-center justify-center gap-2 rounded-2xl bg-white p-4">
            {qr.kind === 'loading' && (
              <>
                <div className="flex h-[168px] w-[168px] items-center justify-center">
                  <div className="h-10 w-10 animate-slow-spin rounded-full border-2 border-black/15 border-t-black/60" />
                </div>
                <span className="text-[11px] text-black/60">Generating QR code…</span>
              </>
            )}
            {qr.kind === 'cloud' && (
              <>
                <QRCodeSVG value={qr.url} size={168} includeMargin={false} />
                <span className="max-w-[176px] text-center text-[11px] text-black/60">
                  Scan to watch &amp; download on your phone
                </span>
              </>
            )}
            {qr.kind === 'failed' && (
              <div className="flex h-[168px] w-[168px] flex-col items-center justify-center gap-2 text-center">
                <span className="text-3xl">📶</span>
                <span className="px-2 text-[11px] leading-snug text-black/60">
                  Couldn't create the share link. Use Download, or try again with a stronger connection.
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-col items-center gap-3 sm:flex-row lg:items-start">
            {/* Download — a real anchor so the browser saves the file */}
            <a href={downloadUrl} download={downloadName} className="btn-primary">
              ⬇ Download Video
            </a>
            <button onClick={() => {
              setResetError(null);
              void onRestart().catch(() => setResetError('Could not reset both screens. Check the booth connection and try again.'));
            }} className="btn-ghost">
              Home
            </button>
          </div>
          {resetError && <p role="alert" className="text-sm text-red-200">{resetError}</p>}
        </div>
      </div>
    </div>
  );
}
