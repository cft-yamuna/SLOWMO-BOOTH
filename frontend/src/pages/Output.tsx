import { useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '../api';

/**
 * Output screen — final processed video (autoplay, muted, loop), a thank-you,
 * download button, optional download QR code, and a restart button.
 */
export default function Output({
  name,
  filename,
  onRestart,
}: {
  name: string;
  filename: string;
  onRestart: () => void;
}) {
  const [showQr, setShowQr] = useState(false);
  const [videoError, setVideoError] = useState(false);

  const playUrl = api.videoFileUrl(filename);
  const downloadUrl = api.downloadUrl(filename);

  return (
    <div className="flex h-full w-full items-center justify-center p-4 sm:p-8">
      <div className="animate-fade-up flex h-full max-h-[94vh] w-full max-w-4xl flex-col items-center justify-center gap-6">
        {/* Portrait video player (9:16) to match the 1080x1920 output, sized by
            screen height so it fits above the actions. */}
        <div className="relative h-[72vh] aspect-[9/16] shrink-0 overflow-hidden rounded-[2rem] border border-white/10 bg-black shadow-2xl">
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

        {/* Details + actions */}
        <div className="flex flex-col items-center justify-center gap-5 text-center">
          <div>
            <h2 className="heading-serif text-4xl sm:text-5xl">
              Thank you, <span className="shimmer-text">{name}</span>!
            </h2>
            <p className="mt-3 text-lg text-white/65">Your slow-motion memory is ready.</p>
          </div>

          <div className="flex flex-col items-center gap-3 sm:flex-row lg:items-start">
            {/* Download — a real anchor so the browser saves the file */}
            <a href={downloadUrl} download={filename} className="btn-primary">
              ⬇ Download Video
            </a>
            <button onClick={onRestart} className="btn-ghost">
              ↻ Create Another Video
            </button>
          </div>

          {/* Optional: share QR for the download link */}
          <button
            onClick={() => setShowQr((v) => !v)}
            className="text-sm text-white/45 underline-offset-4 transition hover:text-white/80 hover:underline"
          >
            {showQr ? 'Hide QR code' : 'Show download QR code'}
          </button>

          {showQr && (
            <div className="flex flex-col items-center gap-2 rounded-2xl bg-white p-4">
              <QRCodeSVG value={downloadUrl} size={148} includeMargin={false} />
              <span className="max-w-[160px] text-center text-[11px] text-black/60">
                Scan to download (same Wi-Fi network)
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
