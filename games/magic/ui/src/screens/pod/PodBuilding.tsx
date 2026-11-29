/*
 * Who has pressed Play, one pill per drafter.
 *
 * Drawn above the deck builder (`DeckScreen.tsx`) for as long as the pod builds
 * or plays, and on the room's hub while anyone is still building. The drafter
 * list is the server's own (`PodView.drafters`), without the bots: in the
 * rounds it names every entrant, and a bot built its deck as it drafted. Round 1 is dealt when the
 * draft ends (`room/lobby.ts`'s `podDraftDone`); a Play seats that drafter's
 * deck at their table (`playPod`).
 *
 * A `null` pod holds the strip's one row in place before there is anything to say: the builder opens
 * as soon as MY last pick is in, and the pod reads `building` only once every seat has made its last
 * pick, so on the builder the pills always arrive after it. Held, the row is drawn from the
 * first frame (an invisible pill gives it the pill's own height, with no length of our own), and
 * the builder's sheet keeps it to that one row (`deck/deckEditor.css`), so nothing under it moves
 * when they do (the operator, 2026-11-28).
 */

import { StatusPill } from '@hadoku/game-ui/components/StatusPill.tsx';
import { isPodAi, type PodView } from './wire.ts';
import './PodBuilding.css';

export interface PodBuildingProps {
  /** `null` while there is no one to show yet: the row is held (see the header). */
  pod: PodView | null;
  nameOf: (id: string) => string;
}

export function PodBuilding({ pod, nameOf }: PodBuildingProps) {
  return (
    <section className="pod-building" data-testid="pod-building">
      <ul className="pod-building__built" data-testid="pod-built">
        {pod === null ? (
          <li className="pod-building__standin" aria-hidden="true">
            <StatusPill testId="pod-built-standin" state="no" mark="ring" label={' '} />
          </li>
        ) : (
          pod.drafters.filter((id) => !isPodAi(id)).map((id) => {
            const isBuilt = pod.built.includes(id);
            return (
              <li key={id} data-testid={`pod-built-${id}`} data-built={isBuilt ? '' : undefined}>
                <StatusPill
                  testId={`pod-built-${id}-pill`}
                  state={isBuilt ? 'yes' : 'no'}
                  mark={isBuilt ? 'tick' : 'ring'}
                  label={`${nameOf(id)} — ${isBuilt ? 'ready' : 'building'}`}
                />
              </li>
            );
          })
        )}
      </ul>
    </section>
  );
}
