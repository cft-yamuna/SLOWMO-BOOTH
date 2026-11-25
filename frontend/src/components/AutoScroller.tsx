import { useEffect, useRef, type ReactNode } from 'react';

/**
 * An endlessly scrolling marquee, used for the output screen's strip of past
 * takes.
 *
 * The children are rendered twice and the track is translated by up to the
 * height (or width) of the first copy, then wrapped — so the loop is seamless
 * with no jump. Driven by requestAnimationFrame on a transform rather than
 * `scrollTop`, which keeps it on the compositor and smooth on a tablet.
 *
 * Touching it pauses the scroll (a guest looking for their own clip), and it
 * resumes a few seconds after they let go.
 */
export default function AutoScroller({
  children,
  vertical = true,
  /** Pixels per second. */
  speed = 30,
  /** Seconds of stillness after a touch before scrolling resumes. */
  resumeAfter = 4,
  className = '',
}: {
  children: ReactNode;
  vertical?: boolean;
  speed?: number;
  resumeAfter?: number;
  className?: string;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const firstRef = useRef<HTMLDivElement>(null);
  const offsetRef = useRef(0);
  const pausedUntilRef = useRef(0);

  useEffect(() => {
    let raf = 0;
    let last = performance.now();

    const step = (t: number) => {
      const dt = Math.min(0.25, (t - last) / 1000); // clamp after a tab stall
      last = t;

      const first = firstRef.current;
      const track = trackRef.current;
      const span = first ? (vertical ? first.offsetHeight : first.offsetWidth) : 0;

      // Nothing to do until there's enough content to overflow the viewport.
      if (track && span > 0 && t >= pausedUntilRef.current) {
        offsetRef.current = (offsetRef.current + speed * dt) % span;
        track.style.transform = vertical
          ? `translate3d(0, ${-offsetRef.current}px, 0)`
          : `translate3d(${-offsetRef.current}px, 0, 0)`;
      }
      raf = requestAnimationFrame(step);
    };

    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [vertical, speed]);

  // performance.now() shares requestAnimationFrame's timebase, so the pause
  // deadline can be compared directly against the frame timestamp.
  const hold = () => {
    pausedUntilRef.current = performance.now() + resumeAfter * 1000;
  };

  return (
    <div
      className={`relative overflow-hidden ${className}`}
      onPointerDown={hold}
      onPointerMove={hold}
      onWheel={hold}
    >
      <div
        ref={trackRef}
        className={vertical ? 'flex flex-col' : 'flex h-full flex-row'}
        style={{ willChange: 'transform' }}
      >
        <div
          ref={firstRef}
          className={vertical ? 'flex shrink-0 flex-col' : 'flex h-full shrink-0 flex-row'}
        >
          {children}
        </div>
        {/* Second copy so the wrap-around is invisible. aria-hidden: a screen
            reader should hear the list once. */}
        <div
          aria-hidden
          className={vertical ? 'flex shrink-0 flex-col' : 'flex h-full shrink-0 flex-row'}
        >
          {children}
        </div>
      </div>
    </div>
  );
}
