import { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { api, type VideoShareInfo } from '../api';

export default function Output({
  name,
  filename,
  onRestart,
  tablet = false,
  emailFallback = false,
}: {
  name: string;
  filename: string;
  onRestart: () => Promise<void>;
  tablet?: boolean;
  emailFallback?: boolean;
}) {
  const [videoError, setVideoError] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [share, setShare] = useState<VideoShareInfo>({ shareStatus: 'pending' });
  const [shareError, setShareError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [shareAttempt, setShareAttempt] = useState(0);
  const [waiting, setWaiting] = useState(0);
  useEffect(() => {
    const began = Date.now();
    setWaiting(0);
    const timer = window.setInterval(() => setWaiting(Date.now() - began), 1000);
    return () => window.clearInterval(timer);
  }, [filename]);
  const emailLater = emailFallback && waiting >= 30_000 && share.shareStatus !== 'ready' && share.shareStatus !== 'off';

  const playUrl = api.videoFileUrl(filename);
  const downloadUrl = api.downloadUrl(filename);
  // Local capture starts before name entry; /tab captures with a name already
  // known. Either way, give the guest a personalized download filename.
  const downloadName = `${(name || 'slowmo').replace(/[^a-z0-9-_ ]/gi, '').trim() || 'slowmo'}-slowmo.mp4`;

  useEffect(() => {
    let active = true;
    let request: AbortController | undefined;
    let timer: number | undefined;
    setShare({ shareStatus: 'pending' });

    const poll = async () => {
      const controller = new AbortController();
      request = controller;
      const deadline = window.setTimeout(() => controller.abort(), 8_000);
      try {
        const info = await api.fetchVideoShare(filename, controller.signal);
        if (!active) return;
        setShare(info);
        if (info.shareStatus === 'ready' || info.shareStatus === 'off') return;
      } catch {
        // A temporary local connection error can clear while Storage uploads.
      } finally {
        window.clearTimeout(deadline);
      }
      if (active) timer = window.setTimeout(poll, 1500);
    };

    void poll();
    return () => {
      active = false;
      request?.abort();
      window.clearTimeout(timer);
    };
  }, [filename, shareAttempt]);

  async function retryShare() {
    setShareError(null);
    setRetrying(true);
    try {
      const info = await api.retryVideoShare(filename);
      setShare(info);
      if (info.shareStatus === 'pending') setShareAttempt((attempt) => attempt + 1);
    } catch {
      setShareError('Could not reach the booth. Try again or use Download Video.');
    } finally {
      setRetrying(false);
    }
  }

  return (
    <div className={`flex w-full items-center justify-center p-4 sm:p-8 ${tablet ? 'min-h-full' : 'h-full'}`}>
      <div className={`animate-fade-up flex w-full max-w-6xl flex-col items-center justify-center gap-8 lg:flex-row lg:gap-12 ${tablet ? '' : 'h-full max-h-[94vh]'}`}>
        {/* Portrait video player (9:16) to match the 1080x1920 output, sized by
            screen height. Sits on the LEFT; the details + QR sit to its right. */}
        <div className={`relative aspect-[9/16] shrink-0 overflow-hidden rounded-[2rem] border bg-black shadow-2xl ${tablet ? 'border-blue-100 h-[48vh] sm:h-[60vh]' : 'border-white/10 h-[60vh] lg:h-[82vh]'}`}>
          {videoError ? (
            <div className={`flex h-full flex-col items-center justify-center p-6 text-center ${tablet ? 'text-slate-500' : 'text-white/60'}`}>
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
            <p className={`mt-3 text-lg ${tablet ? 'text-slate-600' : 'text-white/65'}`}>Your slow-motion memory is ready.</p>
          </div>

          <div className={`flex h-[216px] w-[200px] flex-col items-center justify-center gap-2 rounded-2xl bg-white p-4 ${tablet ? 'border border-blue-100 shadow-[0_10px_30px_-15px_rgba(37,99,235,0.4)]' : ''}`}>
            {emailLater && <p role="status" className="text-center text-sm text-black/65">Your video is saved. We’ll email your link when it’s ready.</p>}
            {share.shareStatus === 'pending' && !emailLater && (
              <div role="status" className="flex flex-1 flex-col items-center justify-center gap-3 text-center text-black/65">
                <div className="h-10 w-10 animate-slow-spin rounded-full border-2 border-black/15 border-t-black/60" />
                <p className="text-sm font-semibold">
                  Uploading video{share.uploadPercent ? ' ' + share.uploadPercent + '%' : ''}
                </p>
                <p className="text-[11px] leading-snug">Your QR will appear when the upload finishes.</p>
              </div>
            )}
            {share.shareStatus === 'ready' && (
              <>
                <QRCodeSVG value={share.shareUrl} size={168} includeMargin={false} />
                <span className="max-w-[176px] text-center text-[11px] text-black/60">
                  Scan to watch &amp; download on your phone
                </span>
              </>
            )}
            {share.shareStatus === 'failed' && !emailLater && (
              <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-black/65">
                <p role={shareError ? 'alert' : 'status'} className="px-2 text-xs leading-snug">
                  {shareError ?? "Couldn't upload the video. You can retry or download it."}
                </p>
                <button
                  type="button"
                  onClick={() => void retryShare()}
                  disabled={retrying}
                  className="rounded-full bg-black/10 px-4 py-2 text-xs font-semibold text-black hover:bg-black/15 disabled:opacity-50"
                >
                  {retrying ? 'Connecting…' : 'Retry upload'}
                </button>
              </div>
            )}
            {share.shareStatus === 'off' && (
              <p className="text-center text-xs text-black/65">Cloud sharing is off. Use Download Video.</p>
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
          {resetError && <p role="alert" className={`text-sm ${tablet ? 'text-red-600' : 'text-red-200'}`}>{resetError}</p>}
        </div>
      </div>
    </div>
  );
}
