import { cardNumber, isNumeric } from '@openscrum/shared';
import { ChevronRight, Coffee } from 'lucide-react';
import { useState, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { cardShape, TurningCard } from './meeting/stage/card.tsx';
import { Verdict } from './meeting/stage/Verdict.tsx';
import { verdictOf, type Verdict as Votes } from './meeting/verdict.ts';

type Vote = { userId: string; name: string; value: string | null };

/** Cards longer than two characters, such as XXL or 100, get smaller text so they fit. */
export const isLong = (value: string) => [...value].length > 2;

/** What is drawn on a card. The break card is an icon rather than an emoji. */
export function CardFace({ value }: { value: string }) {
  return value === '☕' ? <Coffee aria-hidden className="size-[1.1em]" /> : value;
}

/**
 * How revealed votes spread over the cards: a bar for each card someone
 * chose, in deck order, with how many chose it, and who chose the lowest
 * and the highest card. The bars are only a picture: the same counts are
 * always written out for screen readers, folded or not.
 *
 * `folded` puts the picture behind "Show spread", for the live reveal, where
 * the verdict and each person's card already say most of it.
 */
export function VoteSpread({
  votes,
  cards,
  suggestion,
  folded = false,
}: {
  votes: Vote[];
  /** The session's cards, in deck order, without ? and the break card. */
  cards: string[];
  /** The card the votes point to, if it is not said elsewhere. It is only a suggestion: nothing is saved. */
  suggestion?: string | null;
  folded?: boolean;
}) {
  const { t, i18n } = useTranslation('planning');
  const [open, setOpen] = useState(false);
  const cardName = (value: string) => (value === '☕' ? t('spread.break') : value);
  /** "Ann", "Ann and Bo", "Ann, Bo and Cy", in the language in use. */
  const nameList = (names: string[]) =>
    new Intl.ListFormat(i18n.resolvedLanguage, { style: 'long', type: 'conjunction' }).format(names);

  const cast = votes.flatMap((vote) => (vote.value ? [{ name: vote.name, value: vote.value }] : []));
  if (cast.length === 0) return null;

  const rows = verdictOf(
    cast.map((vote) => vote.value),
    cards,
  ).counts;
  const most = Math.max(...rows.map((row) => row.count));

  // Who to hear from first: those furthest apart, leaving out ? and the break card.
  const numeric = isNumeric(cards);
  const place = (value: string) => (numeric ? cardNumber(value) : cards.indexOf(value));
  const placed = cast.flatMap((vote) => {
    const at = place(vote.value);
    return at === null || at === -1 ? [] : [{ ...vote, at }];
  });
  const lowest = Math.min(...placed.map((vote) => vote.at));
  const highest = Math.max(...placed.map((vote) => vote.at));
  const named = (at: number) => placed.filter((vote) => vote.at === at);
  const apart = placed.length > 0 && lowest !== highest;

  const chosen = rows.map(({ card, count }) => t('spread.chose', { count, card: cardName(card) }));

  const picture = (
    <>
      <ul aria-hidden className="space-y-1">
        {rows.map(({ card, count }) => (
          <li key={card} className="grid grid-cols-[3rem_minmax(0,1fr)_1.5rem] items-center gap-2">
            <span
              className={cn('figures text-right text-sm font-semibold', card === suggestion && 'text-meeting-text')}
            >
              {cardName(card)}
            </span>
            <span className="block h-4 rounded-sm bg-raised">
              <span className="block h-full rounded-sm bg-meeting" style={{ width: `${(count / most) * 100}%` }} />
            </span>
            <span className="figures text-sm text-fg-muted">{count}</span>
          </li>
        ))}
      </ul>
      {apart && (
        <p className="text-sm">
          <span className="text-fg-muted">
            {t('spread.lowest', { card: cardName(placedValue(placed, lowest)) })}
          </span>{' '}
          {nameList(named(lowest).map((vote) => vote.name))}
          <br />
          <span className="text-fg-muted">
            {t('spread.highest', { card: cardName(placedValue(placed, highest)) })}
          </span>{' '}
          {nameList(named(highest).map((vote) => vote.name))}
        </p>
      )}
      {suggestion && (
        <p className="text-sm">
          <span className="text-fg-muted">{t('spread.suggested')}</span> <strong>{suggestion}</strong>
        </p>
      )}
    </>
  );

  if (folded) {
    return (
      <div className="mt-6">
        <p className="sr-only">{chosen.join('. ')}.</p>
        {/* The picture repeats what the cards say, so it is folded away. */}
        <details className="group/spread" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-md py-1 text-sm text-fg-secondary transition-colors duration-100 hover:text-fg lg:mx-auto pointer-coarse:min-h-10 [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-4 transition-transform duration-150 ease-out group-open/spread:rotate-90" />
            {open ? t('reveal.hideSpread') : t('reveal.showSpread')}
          </summary>
          <div className="mt-3 space-y-3 lg:mx-auto lg:max-w-md">{picture}</div>
        </details>
      </div>
    );
  }

  return (
    <section aria-labelledby="vote-spread" className="mt-6 space-y-3 border-t pt-6">
      <h3 id="vote-spread" className="text-sm font-semibold">
        {t('spread.title')}
      </h3>
      {picture}
      <p className="sr-only">{chosen.join('. ')}.</p>
    </section>
  );
}

/** The card that stands at `at`, taken from any vote placed there. */
const placedValue = (placed: { value: string; at: number }[], at: number) =>
  placed.find((vote) => vote.at === at)!.value;

/**
 * The verdict that leads once the votes are revealed (see Verdict): the
 * suggested card, large, with "Agreed" when everyone chose it. A split
 * ("Split: 5 to 13") is something to talk about rather than an answer, so its
 * card is only outlined in the meeting's colour, not filled. Whatever is done
 * about it (saving the estimate, voting again) comes right under it, as `children`.
 *
 * Its heading is what focus moves to after a live reveal, so it says the
 * whole verdict, the suggestion included.
 */
export function RevealVerdict({
  verdict,
  headingRef,
  presenting,
  children,
}: {
  verdict: Votes;
  headingRef: Ref<HTMLHeadingElement>;
  presenting: boolean;
  children?: ReactNode;
}) {
  const { t, i18n } = useTranslation('planning');
  const { suggestion, range } = verdict;
  const average =
    verdict.average === null
      ? ''
      : ` · ${t('votes.average', {
          average: new Intl.NumberFormat(i18n.resolvedLanguage, { maximumFractionDigits: 1 }).format(verdict.average),
        })}`;

  return (
    <Verdict
      face={suggestion && <CardFace value={suggestion} />}
      tone={!suggestion ? 'none' : verdict.split ? 'split' : 'answer'}
      agreed={verdict.agreed}
      heading={
        verdict.votes === 0 ? (
          t('reveal.noVotes')
        ) : !range ? (
          t('reveal.noSuggestion')
        ) : verdict.agreed ? (
          t('reveal.agreed')
        ) : verdict.split ? (
          t('reveal.split', { low: range.low, high: range.high })
        ) : (
          <>
            <span aria-hidden>{t('summary.votes', { range: range.low })}</span>
            <span className="sr-only">{t('reveal.votesOne', { card: range.low })}</span>
          </>
        )
      }
      detail={
        verdict.votes > 0 &&
        (!range
          ? t('reveal.onlyExtra')
          : verdict.agreed
            ? t('votes.everyone', { card: range.low })
            : `${t('reveal.suggested', { card: suggestion })}${average}`)
      }
      headingRef={headingRef}
      presenting={presenting}
      className="lg:justify-center"
    >
      {children}
    </Verdict>
  );
}

/** A revealed vote: whose it is and the card they chose, if any. */
export type RevealedVote = { userId: string; name: string; value: string | null | undefined; marks?: ReactNode };

/**
 * Each person's card after a reveal, in the order given (lowest first, so
 * that the outliers sit at the ends), with their name under it on one line:
 * a name too long for it is cut short, and is there whole on hover and for
 * screen readers. Their marks, such as Guest, sit on a row of their own
 * under every name, so that they line up. Each card has a back, in the
 * meeting's colour, which faces the viewer while it turns over (see playReveal).
 *
 * On a wide screen, outside the presenter view, they are larger and push
 * to the bottom of whatever holds them, where the deck was before the reveal.
 */
export function RevealedCards({ votes, presenting }: { votes: RevealedVote[]; presenting: boolean }) {
  const { t } = useTranslation('planning');
  const marked = votes.some((vote) => vote.marks);
  return (
    <ul
      className={cn(
        'mt-8 flex flex-wrap gap-y-5 lg:justify-center',
        presenting ? 'gap-x-5' : 'gap-x-3',
      )}
      aria-label={t('session.votes')}
    >
      {votes.map((vote) => (
        <li key={vote.userId} className={cn('space-y-2 text-center', presenting ? 'w-36' : 'w-20 sm:w-24 lg:w-28')}>
          <TurningCard
            turns={Boolean(vote.value)}
            className={cn('mx-auto', presenting ? 'h-36 w-24' : 'h-16 w-12 lg:h-24 lg:w-16')}
          >
            <div
              className={cn(
                cardShape,
                'figures size-full backface-hidden',
                vote.value && isLong(vote.value)
                  ? presenting
                    ? 'text-3xl'
                    : 'text-sm lg:text-lg'
                  : presenting
                    ? 'text-5xl'
                    : 'text-lg lg:text-2xl',
                vote.value ? 'border-meeting bg-meeting-soft text-meeting-text' : 'border-dashed text-fg-muted',
              )}
            >
              {vote.value ? <CardFace value={vote.value} /> : '–'}
              {vote.value === '☕' && <span className="sr-only">{t('spread.break')}</span>}
            </div>
          </TurningCard>
          <p title={vote.name} className={cn('truncate', presenting ? 'text-lg' : 'text-xs lg:text-sm')}>
            {vote.name}
          </p>
          {marked && <div className="flex h-5 justify-center gap-1">{vote.marks}</div>}
        </li>
      ))}
    </ul>
  );
}
