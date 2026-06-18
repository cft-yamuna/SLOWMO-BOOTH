/** Page 1 — fullscreen, event-ready welcome screen. */
export default function Welcome({ onStart }: { onStart: () => void }) {
  return (
    <div className="relative flex h-full w-full flex-col items-center justify-center px-6 text-center">
      {/* Decorative film-grain dots */}
      <div className="pointer-events-none absolute inset-0 opacity-[0.04] [background-image:radial-gradient(white_1px,transparent_1px)] [background-size:22px_22px]" />

      <div className="animate-fade-up flex flex-col items-center">
        <span className="mb-6 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-4 py-1.5 text-xs uppercase tracking-[0.3em] text-gold-light">
          ✦ Cinematic Photo Booth
        </span>

        <h1 className="heading-serif text-6xl sm:text-7xl md:text-8xl">
          <span className="shimmer-text">SlowMo Booth</span>
        </h1>

        <p className="mt-6 max-w-xl text-xl font-light text-white/80 sm:text-2xl">
          Capture unforgettable moments in cinematic slow motion.
        </p>

        <p className="mt-4 max-w-lg text-base leading-relaxed text-white/55">
          Step in front of the camera, strike your best pose, and watch your
          memories transform into a stunning slow-motion experience.
        </p>

        <button onClick={onStart} className="btn-primary mt-12">
          Start Experience
          <span aria-hidden>→</span>
        </button>
      </div>

      <div className="absolute bottom-6 text-xs tracking-widest text-white/30">
        POWERED BY DSLR · HDMI · FFMPEG
      </div>
    </div>
  );
}
