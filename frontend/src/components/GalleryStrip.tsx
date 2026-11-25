import { useState } from 'react';
import { api } from '../api';
import AutoScroller from './AutoScroller';
import type { GalleryItem } from '../types';

/** "just now" / "12 min ago" / "2 h ago" — enough context, no clutter. */
function ago(ts: number): string {
  const mins = Math.floor((Date.now() - ts) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

function Card({
  item,
  vertical,
  onSelect,
}: {
  item: GalleryItem;
  vertical: boolean;
  onSelect?: (item: GalleryItem) => void;
}) {
  const [broken, setBroken] = useState(false);
  const initial = (item.name || '?').trim().charAt(0).toUpperCase() || '✦';

  return (
    <button
      type="button"
      onClick={onSelect ? () => onSelect(item) : undefined}
      className={`group relative shrink-0 overflow-hidden rounded-2xl border border-white/10 bg-black/40 text-left transition-colors hover:border-gold/40 ${
        vertical ? 'mb-4 aspect-[9/16] w-full' : 'mr-4 aspect-[9/16] h-full'
      }`}
    >
      {broken ? (
        <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-white/10 to-white/0">
          <span className="heading-serif text-4xl text-white/40">{initial}</span>
        </div>
      ) : (
        <img
          src={api.thumbUrl(item.filename)}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setBroken(true)}
          className="h-full w-full object-cover opacity-90 transition-opacity group-hover:opacity-100"
        />
      )}

      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/50 to-transparent px-3 pb-2.5 pt-8">
        <p className="truncate text-sm font-medium text-white/95">{item.name || 'Guest'}</p>
        <p className="text-[11px] text-white/45">{ago(item.createdAt)}</p>
      </div>
    </button>
  );
}

/**
 * The output screen's rail of past takes, scrolling on its own.
 *
 * Vertical down the side on a wide screen, horizontal along the bottom on a
 * portrait tablet. Tapping a card hands it up to the output screen, which plays
 * it in the main area.
 *
 * The scroll only runs when there are enough clips to fill the rail — a marquee
 * of two items that slides away and comes back looks broken, so with a short
 * list we just show it statically.
 */
export default function GalleryStrip({
  items,
  vertical,
  onSelect,
}: {
  items: GalleryItem[];
  vertical: boolean;
  onSelect?: (item: GalleryItem) => void;
}) {
  if (items.length === 0) {
    return (
      <div className="flex h-full w-full items-center justify-center p-6 text-center">
        <p className="text-sm leading-relaxed text-white/35">
          Takes from tonight will appear here.
        </p>
      </div>
    );
  }

  const cards = items.map((item) => (
    <Card key={item.filename} item={item} vertical={vertical} onSelect={onSelect} />
  ));

  // A vertical card is ~1.78x its width; roughly 2 fit a tall rail, 3 a wide one.
  const enoughToScroll = items.length >= (vertical ? 3 : 4);

  if (!enoughToScroll) {
    return (
      <div className={`h-full w-full ${vertical ? 'flex flex-col' : 'flex flex-row'} overflow-hidden`}>
        {cards}
      </div>
    );
  }

  return (
    <AutoScroller vertical={vertical} speed={vertical ? 26 : 34} className="h-full w-full">
      {cards}
    </AutoScroller>
  );
}
