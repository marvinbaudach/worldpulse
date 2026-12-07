// The production desktop UI: the card grid, lightbox, filters and the
// determinate load progress, rendered in frosted glass over the aubergine
// backdrop (mounted by DesktopApp). Grew out of the former dev review gallery;
// mobile/tablet ships the swipe deck instead (see mobile/MobileApp).

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import styled from 'styled-components';
import { onLiveUpdate } from '../../data/store';
import { LOCALE, onLocaleChange, setLocale, type Locale } from '../../i18n';
import {
  buildEntries,
  filterSort,
  indexOfId,
  stepId,
  CATEGORIES,
  type CardEntry,
  type Category,
} from './galleryData';
import { ACCENT } from './galleryChrome';
import { GalleryToolbar, type CategoryOption } from './GalleryToolbar';
import { GalleryGrid } from './GalleryGrid';
import { GalleryEmptyState } from './GalleryEmptyState';
import { GalleryLightbox } from './GalleryLightbox';
import { GalleryCardMenu, GalleryToast, type CardMenuState } from './GalleryCardMenu';
import { ProgressBar } from './GallerySkeletons';
import { progressPct } from './progress';
import { publishGalleryScroll } from './galleryScroll';

interface GalleryProps {
  /** Fired from the category handler so DesktopApp can tint the backdrop. */
  onAccentChange?: (accent: string) => void;
}

const Root = styled.div`
  position: fixed;
  inset: 0;
  z-index: 1;
  color-scheme: dark;
`;

const Scroll = styled.div`
  position: relative;
  z-index: 1;
  height: 100%;
  overflow-y: auto;
`;

const FULL_RATIO = 960 / 768;
const TOAST_MS = 1400;

export default function Gallery({ onAccentChange }: GalleryProps) {
  const entries = useMemo(() => buildEntries(), []);

  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [category, setCategory] = useState('');
  const [size, setSize] = useState(300);

  // Category picks also retint the backdrop — notified from the handler (not
  // an effect), so there is no extra render round-trip through the parent.
  const changeCategory = useCallback(
    (id: string) => {
      setCategory(id);
      onAccentChange?.((id && CATEGORIES.get(id)?.accent) || ACCENT);
    },
    [onAccentChange],
  );

  // Load progress, owned where the list lives: painted-once ids accumulate in
  // a ref and are flushed to state at most once per frame; the numerator only
  // counts ids in the *current* filtered list, so filtering mid-load re-bases
  // the bar instead of stranding it below 100% forever (filtered-out tiles
  // unmount without ever painting). A hidden tab throttles the paint stagger —
  // the bar then just sits at its honest partial value until focus returns.
  const doneRef = useRef<Set<string>>(new Set());
  const rafRef = useRef(0);
  const [progressTick, setProgressTick] = useState(0);
  const onThumbRendered = useCallback((id: string) => {
    doneRef.current.add(id);
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      setProgressTick((t) => t + 1);
    });
  }, []);
  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);

  const [locale, setLoc] = useState<Locale>(LOCALE);
  useEffect(() => onLocaleChange(setLoc), []);
  const onLocale = useCallback((l: Locale) => void setLocale(l), []);

  // A repaint token: locale switches and (coalesced) live-data updates bump it,
  // and every mounted thumbnail + the lightbox redraw when it changes.
  const [redrawTick, setRedrawTick] = useState(0);
  useEffect(() => {
    let queued = false;
    return onLiveUpdate(() => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        setRedrawTick((t) => t + 1);
      });
    });
  }, []);
  const redrawToken = `${locale}:${redrawTick}`;

  const list = useMemo(
    () => filterSort(entries, { query: deferredQuery, category, sort: 'newest' }),
    // `locale` re-runs the title match, which searches the translated title too.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [entries, deferredQuery, category, locale],
  );

  // progressTick invalidates the memo when new paints land; the ref itself is
  // stable, so it must ride the dep array as an explicit repaint token.
  const rendered = useMemo(
    // eslint-disable-next-line react/refs -- doneRef is a stable Set read-through gated by progressTick, not a value needed for this render
    () => list.reduce((n, e) => n + (doneRef.current.has(e.card.id) ? 1 : 0), 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps, react/memo-dependencies -- progressTick is the invalidation token for doneRef
    [list, progressTick],
  );
  const pct = progressPct(rendered, list.length);

  const categories = useMemo<CategoryOption[]>(() => {
    const counts = new Map<string, number>();
    for (const e of entries) counts.set(e.primaryTag, (counts.get(e.primaryTag) ?? 0) + 1);
    // Labels stay the German TAGS originals; the toolbar translates through
    // t() (which knows the uppercase keys) and lowercases for display.
    const opts: CategoryOption[] = [{ value: '', label: 'alle', count: entries.length }];
    for (const [id, cat] of CATEGORIES) {
      const n = counts.get(id);
      if (n) opts.push({ value: id, label: cat.label, count: n });
    }
    return opts;
  }, [entries]);

  const categoryOf = useCallback((tag: string): Category | undefined => CATEGORIES.get(tag), []);

  // Clears both filter axes at once; routed through changeCategory so the
  // backdrop tint resets along with the chip.
  const resetFilters = useCallback(() => {
    setQuery('');
    changeCategory('');
  }, [changeCategory]);

  // Lightbox: tracks the card by id (null = closed) and resolves its position
  // in the current filtered list. An index would drift onto a different card
  // whenever a locale switch re-filters the list under an open lightbox.
  const [lbId, setLbId] = useState<string | null>(null);
  const lbIndex = useMemo(() => indexOfId(list, lbId), [list, lbId]);
  const openCard = useCallback((entry: CardEntry) => setLbId(entry.card.id), []);
  const navigate = useCallback(
    (delta: number) => setLbId((id) => stepId(list, id, delta) ?? id),
    [list],
  );
  const closeLightbox = useCallback(() => setLbId(null), []);
  // The card on show can drop out of the list (re-filtered away): close rather
  // than hold a stale id that would pop back open when the card returns.
  useEffect(() => {
    // eslint-disable-next-line react/set-state-in-effect -- forgets the id so the lightbox can't silently reopen if the card returns; can't be derived during render
    if (lbId !== null && lbIndex < 0) setLbId(null);
  }, [lbId, lbIndex]);

  const [menu, setMenu] = useState<CardMenuState | null>(null);
  const openMenu = useCallback(
    (entry: CardEntry, x: number, y: number) => setMenu({ card: entry.card, x, y }),
    [],
  );
  const closeMenu = useCallback(() => setMenu(null), []);

  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(id);
  }, [toast]);

  const height = Math.round(size * FULL_RATIO);

  return (
    <Root>
      <ProgressBar pct={pct} />
      {/* Feeds the backdrop's scroll parallax (see AubergineBackdrop). */}
      <Scroll onScroll={(e) => publishGalleryScroll(e.currentTarget.scrollTop)}>
        <GalleryToolbar
          query={query}
          onQuery={setQuery}
          category={category}
          onCategory={changeCategory}
          categories={categories}
          size={size}
          onSize={setSize}
          locale={locale}
          onLocale={onLocale}
          count={list.length}
        />
        {list.length === 0 ? (
          <GalleryEmptyState
            query={deferredQuery}
            categoryLabel={category ? CATEGORIES.get(category)?.label : undefined}
            onReset={resetFilters}
          />
        ) : (
          <GalleryGrid
            list={list}
            width={size}
            height={height}
            redrawToken={redrawToken}
            keyboardActive={lbId === null}
            onOpen={openCard}
            onContextMenu={openMenu}
            onRendered={onThumbRendered}
          />
        )}
      </Scroll>
      {lbIndex >= 0 && (
        <GalleryLightbox
          list={list}
          index={lbIndex}
          redrawToken={redrawToken}
          categoryOf={categoryOf}
          onClose={closeLightbox}
          onNavigate={navigate}
        />
      )}
      {menu && <GalleryCardMenu menu={menu} onClose={closeMenu} onToast={setToast} />}
      {toast && <GalleryToast message={toast} />}
    </Root>
  );
}
