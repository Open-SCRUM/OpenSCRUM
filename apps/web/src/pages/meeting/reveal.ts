import { useEffect, useLayoutEffect, useState, type RefObject } from 'react';

/** Quick to start and slow to settle: an arrival with weight, never a bounce. */
const SETTLE = 'cubic-bezier(0.16, 1, 0.3, 1)';
/** How long one card takes to turn over. */
const TURN_MS = 300;
/** The gap between one card and the next, and the longest the whole stagger may take. */
const STEP_MS = 60;
const STAGGER_MS = 200;
/** How long the verdict takes to settle, starting as the first cards land: about 600ms in all. */
const SETTLE_MS = 300;

/**
 * Plays the reveal in `root`: the cards (`data-reveal="card"`, with a back
 * face turned away from the viewer) turn over one after the other, rows
 * (`data-reveal="row"`) tip into place the same way, and then the verdict
 * (`data-reveal="verdict"`) settles. Nothing is hidden before it starts or
 * after it ends, so without it everything is simply there; with reduced
 * motion it does not play at all.
 */
export function playReveal(root: HTMLElement) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const turning = [...root.querySelectorAll<HTMLElement>('[data-reveal="card"], [data-reveal="row"]')];
  const step = turning.length > 1 ? Math.min(STEP_MS, STAGGER_MS / (turning.length - 1)) : 0;
  turning.forEach((element, index) => {
    const timing = { duration: TURN_MS, delay: index * step, easing: SETTLE, fill: 'backwards' } as const;
    if (element.dataset.reveal === 'card') {
      element.animate([{ transform: 'rotateY(180deg)' }, { transform: 'rotateY(0deg)' }], timing);
    } else {
      element.animate(
        [
          { transform: 'perspective(40rem) rotateX(-70deg)', opacity: 0, transformOrigin: '50% 0' },
          { transform: 'perspective(40rem) rotateX(0deg)', opacity: 1, transformOrigin: '50% 0' },
        ],
        timing,
      );
    }
  });
  for (const verdict of root.querySelectorAll<HTMLElement>('[data-reveal="verdict"]')) {
    verdict.animate(
      [
        { opacity: 0, transform: 'translateY(-0.75rem) scale(1.04)', filter: 'blur(6px)' },
        { opacity: 1, transform: 'none', filter: 'blur(0)' },
      ],
      { duration: SETTLE_MS, delay: TURN_MS, easing: SETTLE, fill: 'backwards' },
    );
  }
}

/**
 * The moment of a reveal: each time `revealed` turns true while the page is
 * open, plays the reveal in `root` and moves focus to `heading`, the
 * verdict's, so that a screen reader reads it. Someone busy elsewhere (typing
 * in the list of stories, in a menu) keeps their focus; for them it returns
 * true, so that the page can say the verdict in a live region instead.
 *
 * `subject` is what is being revealed, such as the story, and undefined while
 * the page loads, so that opening a page that is already revealed, or moving
 * to another story, plays nothing.
 */
export function useReveal(
  revealed: boolean,
  subject: string | null | undefined,
  root: RefObject<HTMLElement | null>,
  heading: RefObject<HTMLElement | null>,
) {
  const [seen, setSeen] = useState({ revealed, subject, moment: 0 });
  if (seen.revealed !== revealed || seen.subject !== subject) {
    const live = revealed && !seen.revealed && subject !== undefined && seen.subject === subject;
    setSeen({ revealed, subject, moment: live ? seen.moment + 1 : seen.moment });
  }
  const [announce, setAnnounce] = useState(false);

  useLayoutEffect(() => {
    if (seen.moment === 0) return;
    if (root.current) playReveal(root.current);
    const active = document.activeElement;
    // Focus was on what the reveal replaced (the Reveal button, a card of the
    // deck), or nowhere, or already in the meeting: it goes to the verdict.
    const free =
      !active ||
      active === document.body ||
      active.tagName === 'MAIN' ||
      Boolean(root.current?.contains(active) || root.current?.closest('section')?.contains(active));
    if (free && heading.current) {
      heading.current.focus();
      setAnnounce(false);
    } else {
      setAnnounce(true);
    }
  }, [seen.moment, root, heading]);

  return revealed && announce;
}

/**
 * Whether a reveal has settled: false until a moment after `revealed` turns
 * true, and again each time `subject` changes. Anyone can reveal, so the
 * reveal can land while someone else is mid-tap; what it puts on the stage
 * (Save estimate, Ask again) ignores taps until then, so that a tap aimed at
 * something else does nothing.
 */
export function useSettled(revealed: boolean, subject: string | null | undefined) {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    setSettled(false);
    if (!revealed) return;
    const timer = setTimeout(() => setSettled(true), 700);
    return () => clearTimeout(timer);
  }, [revealed, subject]);
  return settled;
}
