/*
 * A person's look on our screens: their avatar picture and the overlay they wear
 * on it. Their name's effect, gradient and font are the chat's alone (`PlayerName`).
 *
 * The operator, 2026-11-05: *"picture/character are the same thing and all
 * over the entire site it's the same avatar. we must display all
 * customizations everywhere."* So this is drawn with the fleet's own renderer
 * (`@wolffm/prefs-client/cosmetics`), the one watchparty's chat and the avatar
 * dialog use, and every face (`components/Avatar.tsx`) goes through it. Names
 * left that ruling on 2026-11-29 (`PlayerName`).
 *
 * - What someone wears arrives with their face, resolved by our server
 *   (`packages/game-server/src/people.ts`), and is cleaned again here (`cleanWorn`), so
 *   an id this build's catalogue does not know draws nothing.
 * - Colours derive from the person's own colour in `--hc-base`: their
 *   picture's average colour, else their character's (watchparty's
 *   `/api/characters`, the table they publish for code outside watchparty).
 * - Every loop pauses while it is off screen (`hc-idle`): a standings list
 *   would otherwise keep animating rows nobody can see.
 */

import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { cleanWorn, decorHtml, onPictureColour, pictureColour, readPictureColour, type AvatarCosmetics } from '@wolffm/prefs-client/cosmetics';
import type { Look } from '@hadoku/platform-wire/look';

import { watchpartyOrigin } from './avatar.ts';
import './look.css';

/** What a person wears, safe to draw, or undefined. */
export function wornOf(look: Look | undefined): AvatarCosmetics | undefined {
  return cleanWorn(look?.cosmetics);
}

// ── Pausing what is off screen ───────────────────────────────────────────────

let observer: IntersectionObserver | null = null;
function idleWhenHidden(el: HTMLElement): () => void {
  if (typeof IntersectionObserver === 'undefined') return () => undefined;
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const e of entries) (e.target as HTMLElement).classList.toggle('hc-idle', !e.isIntersecting);
    },
    { rootMargin: '64px' },
  );
  observer.observe(el);
  return () => observer?.unobserve(el);
}

// ── A person's colour ────────────────────────────────────────────────────────

const characterColours = new Map<string, string>();
const colourListeners = new Set<() => void>();
let charactersAsked = false;

/** Watchparty's character table, asked once per page: its `color` is the character's name colour. */
function askCharacters(): void {
  if (charactersAsked || typeof fetch === 'undefined') return;
  charactersAsked = true;
  fetch(`${watchpartyOrigin()}/api/characters`).then(
    async (res) => {
      if (!res.ok) return;
      const table = (await res.json()) as { sets?: { characters?: { id?: unknown; color?: unknown }[] }[] };
      for (const set of table.sets ?? []) {
        for (const c of set.characters ?? []) if (typeof c.id === 'string' && typeof c.color === 'string') characterColours.set(c.id, c.color);
      }
      for (const l of [...colourListeners]) l();
    },
    // No table: names draw in the colour around them (`--hc-base` falls back to currentColor).
    () => undefined,
  );
}

function onColours(listener: () => void): () => void {
  colourListeners.add(listener);
  const stopPicture = onPictureColour(listener);
  return () => {
    colourListeners.delete(listener);
    stopPicture();
  };
}

/** Their picture's colour once it has been read, else their character's; undefined when neither is known. */
function personColour(avatarId: string | undefined, picture: string | undefined): string | undefined {
  return (picture === undefined ? null : pictureColour(picture)) ?? (avatarId === undefined ? undefined : characterColours.get(avatarId));
}

/** `--hc-base` for someone, re-rendering once their colour is known. */
function usePersonColour(avatarId: string | undefined, look: Look | undefined): CSSProperties {
  const picture = look?.picture;
  useEffect(() => {
    askCharacters();
    if (picture !== undefined) void readPictureColour(picture);
  }, [picture]);
  const colour = useSyncExternalStore(onColours, () => personColour(avatarId, picture), () => undefined);
  return colour === undefined ? {} : ({ '--hc-base': colour } as CSSProperties);
}

// ── The overlay on a face ────────────────────────────────────────────────────

/**
 * Where an overlay is drawn: beside its face, or, when the face sits in a
 * face-sized box that clips (a seat's round ring), just outside that box, so
 * a crown above the head is not cut off. A clipping box larger than the face
 * (a scrolling list, a card) is the page's own edge and is kept.
 */
function decorHost(face: Element): Element | null {
  const size = Math.max(face.getBoundingClientRect().width, 1);
  let host: Element | null = null;
  for (let box = face.parentElement; box !== null && box.parentElement !== null; box = box.parentElement) {
    if (box.getBoundingClientRect().width > size * 1.6) break;
    const style = getComputedStyle(box);
    // A face that turns away (a coin's sides) hides what it holds: its overlay stays inside it.
    if (style.backfaceVisibility === 'hidden') break;
    // A box clipped on purpose to hide its content from sighted eyes — the screen-reader-only idiom
    // (`rooms.css`'s `.rooms__sr`: `clip:rect(0 0 0 0)`), never how a seat's round RING clips (that is
    // `overflow` plus a border-radius, no `clip`/`clip-path` at all) — is not a box to escape: the
    // overlay must stay inside it (a spectator's halo once leaked out of a front-page room card's
    // hidden member list, under the room's own name). Read from the computed STYLE, not a measured
    // size: jsdom lays nothing out, so every box's `getBoundingClientRect()` is 0×0 there regardless
    // of which kind of clip it is.
    if (!['', 'auto'].includes(style.clip) || !['', 'none'].includes(style.clipPath)) break;
    if ([style.overflow, style.overflowX, style.overflowY].some((o) => o !== '' && o !== 'visible')) host = box.parentElement;
  }
  return host;
}

/**
 * Makes an overlay scroll with its face. An overlay is absolutely placed, against its nearest
 * positioned ancestor; a list that scrolls between the two, and is not positioned itself, scrolls
 * the face away while the overlay stays where it was put (the sign-up list's sakura, 2026-11-18).
 * That list becomes the overlay's reference instead. A box that only clips (`hidden`) moves nothing
 * and is left alone, so an overlay still clears it as before.
 */
function anchorToScroller(el: Element): void {
  for (let box = el.parentElement; box !== null && box !== document.body; box = box.parentElement) {
    const style = getComputedStyle(box);
    if (style.position !== '' && style.position !== 'static') return;
    if ([style.overflowX, style.overflowY].some((o) => o === 'auto' || o === 'scroll')) {
      (box as HTMLElement).style.position = 'relative';
      return;
    }
  }
}

/**
 * Calls `moved` once, the first time `face` moves on screen, whatever moved it. An overlay is placed by
 * measuring its face, so each way a face can move without changing size left the overlay behind, found
 * one at a time: a hidden member list, a scrolling list (2026-11-18), and petals over a face on the
 * match screen again (2026-11-29), its cause not in the record. Anything that moves a face and resizes
 * neither it, its parent nor its host does it: a flex order turned over, an offset, a sibling's margin.
 * This watches the face itself rather than each cause: an IntersectionObserver
 * whose root is the viewport cut down to the face's own box answers the moment the face leaves it (the
 * technique of floating-ui's `autoUpdate`). A face partly out of sight is watched at the share of it
 * that shows; one wholly out of sight, or not laid out yet, for coming into view.
 */
function onceMoved(face: Element, moved: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') return () => undefined;
  let io: IntersectionObserver | undefined;
  const watch = (threshold: number): void => {
    io?.disconnect();
    const at = face.getBoundingClientRect();
    const page = document.documentElement;
    const inSight = at.width > 0 && at.height > 0 && at.bottom > 0 && at.right > 0 && at.top < page.clientHeight && at.left < page.clientWidth;
    let first = true;
    io = new IntersectionObserver(
      ([seen]) => {
        const ratio = seen?.intersectionRatio ?? 0;
        const settling = first;
        first = false;
        if (inSight && ratio === threshold) return;
        if (settling) {
          // Partly clipped where it stands: watch that share.
          if (inSight && ratio > 0 && threshold === 1) watch(ratio);
          return;
        }
        if (!inSight && ratio === 0) return;
        io?.disconnect();
        moved();
      },
      inSight ? { rootMargin: [at.top, page.clientWidth - at.right, page.clientHeight - at.bottom, at.left].map((n) => `${-Math.floor(n)}px`).join(' '), threshold } : { threshold: 0 },
    );
    io.observe(face);
  };
  watch(1);
  return () => io?.disconnect();
}

/**
 * The overlay a person wears, laid over the face drawn just before it.
 *
 * Every face keeps its own `<img>` and the class that sizes it, so the overlay
 * is placed on that image rather than wrapped around it: a hidden anchor marks
 * the face, and the overlay is drawn beside it or outside its clipping ring
 * (`decorHost`). The renderer places an overlay against a box of `--hc-sz`
 * pixels; that is set from the face's laid-out size, again whenever it or the
 * box around it resizes, and whenever the face moves (`onceMoved`).
 */
export const FaceDecor = memo(function FaceDecor({ avatarId, look }: { avatarId: string | undefined; look: Look | undefined }) {
  const worn = wornOf(look);
  // Nothing worn draws nothing and asks nothing: no colour is read for a face without an overlay.
  return worn?.overlay === undefined ? null : <Overlay avatarId={avatarId} look={look} html={decorHtml(worn)} />;
});

function Overlay({ avatarId, look, html }: { avatarId: string | undefined; look: Look | undefined; html: string }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const ref = useRef<HTMLSpanElement>(null);
  const [host, setHost] = useState<Element | null>(null);
  const colour = usePersonColour(avatarId, look);
  useLayoutEffect(() => {
    const face = anchor.current?.previousElementSibling;
    setHost(face instanceof Element ? decorHost(face) : null);
  }, [html]);
  useLayoutEffect(() => {
    const el = ref.current;
    const face = anchor.current?.previousElementSibling;
    if (el === null || !(face instanceof Element)) return;
    anchorToScroller(el);
    // From boxes, not `offsetLeft`: the fallback mark is an SVG, which has none,
    // and a scaled board (UI scale, the portrait fit) scales both boxes alike.
    const fit = (): void => {
      const parent = el.offsetParent instanceof HTMLElement ? el.offsetParent : document.documentElement;
      const pr = parent.getBoundingClientRect();
      const fr = face.getBoundingClientRect();
      const scale = parent.offsetWidth > 0 ? pr.width / parent.offsetWidth : 1;
      if (scale <= 0) return;
      el.style.left = `${(fr.left - pr.left) / scale - parent.clientLeft + parent.scrollLeft}px`;
      el.style.top = `${(fr.top - pr.top) / scale - parent.clientTop + parent.scrollTop}px`;
      el.style.setProperty('--hc-sz', `${fr.width / scale}px`);
    };
    // Placed again whenever the face moves or a box around it resizes, and watched again from where it is.
    let stopMoves = (): void => undefined;
    const follow = (): void => {
      fit();
      stopMoves();
      stopMoves = onceMoved(face, follow);
    };
    follow();
    const stopIdle = idleWhenHidden(el);
    const ro = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(follow);
    ro?.observe(face);
    if (face.parentElement !== null) ro?.observe(face.parentElement);
    if (host !== null) ro?.observe(host);
    return () => {
      ro?.disconnect();
      stopMoves();
      stopIdle();
    };
  }, [html, host]);
  const decor = <span ref={ref} className="hc-av face-decor" style={colour} aria-hidden="true" data-testid="face-decor" dangerouslySetInnerHTML={{ __html: html }} />;
  return (
    <>
      <span ref={anchor} hidden />
      {host === null ? decor : createPortal(decor, host)}
    </>
  );
}

// ── A name ───────────────────────────────────────────────────────────────────

/**
 * A person's name, plain, the same for everyone: their name's effect, gradient and font are the
 * chat's alone (the operator, 2026-11-29: *"keep the name display the same for everyone … chat
 * effects like name font, name style are kept only to the chat"*). Their face and its overlay are
 * drawn everywhere (`components/Avatar.tsx`, `FaceDecor`).
 */
export function PlayerName({ name, className, testId }: { name: string; className?: string; testId?: string }) {
  return className === undefined && testId === undefined ? (
    <>{name}</>
  ) : (
    <span className={className} data-testid={testId}>
      {name}
    </span>
  );
}
