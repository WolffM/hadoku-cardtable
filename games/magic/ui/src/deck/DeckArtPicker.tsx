/*
 * The deck builder's art picker: one card's printings (`components/PrintingStrip.tsx`, the Library's
 * own strip), opened from the card in the deck.
 *
 * "This deck" picks the deck's own printing for the card: every copy the deck plays is written with
 * it (`build.ts`'s `choosePrinting`), and the deck draws it ahead of the player's art rules. Pressing
 * the picked printing takes the choice back, and the card follows the rules again. "All my decks"
 * picks the player's own art for the card (`artRules.ts`, what the Library's Cards tab writes): every
 * deck that chose nothing for it draws that.
 */

import { useState } from 'react';
import { Modal } from '@hadoku/game-ui/components/Modal.tsx';
import { messageOf, useLoad } from '@hadoku/game-ui/load.ts';

import { PrintingStrip, printingStrip } from '../components/PrintingStrip.tsx';
import { FormatTabs } from '../screens/constructed-mode/FormatTabs.tsx';
import { changeArt, oldestOf, pickOf, withPick, type ArtClient, type ArtRules, type CardPrinting } from './artRules.ts';
import type { ChosenPrinting } from './build.ts';

type Scope = 'deck' | 'all';

const SCOPES: readonly { id: Scope; label: string }[] = [
  { id: 'deck', label: 'This deck' },
  { id: 'all', label: 'All my decks' },
];

/** The printing a deck's line names: the one of its set with its collector number, else that set's first. */
export function printingChosen(printings: readonly CardPrinting[], chosen: ChosenPrinting | undefined): CardPrinting | undefined {
  if (chosen === undefined) return undefined;
  const inSet = printings.filter((p) => p.set.toUpperCase() === chosen.set.toUpperCase());
  return inSet.find((p) => p.collectorNumber === chosen.collectorNumber) ?? inSet[0];
}

export function DeckArtPicker({
  name,
  chosen,
  defaultId,
  client,
  onChoose,
  onClose,
}: {
  /** The card. */
  name: string;
  /** The printing the deck chose for it, if it chose one. */
  chosen: ChosenPrinting | undefined;
  /** Its default printing's art: the one a deck and a player that chose nothing draw. */
  defaultId: string | undefined;
  client: ArtClient;
  /** The deck's choice, or `null` to take it back. */
  onChoose: (printing: ChosenPrinting | null) => void;
  onClose: () => void;
}) {
  const [scope, setScope] = useState<Scope>('deck');
  const printings = useLoad(() => client.printings(name), [client, name]);
  const stored = useLoad(() => client.getArt(), [client]);
  const [pressed, setPressed] = useState<ArtRules | null>(null);
  const [fault, setFault] = useState<string | null>(null);
  const rules = pressed ?? stored.value;
  const error = fault ?? printings.error ?? stored.error;

  const pickForAll = (scryfallId: string | null): void => {
    if (rules === null) return;
    const before = rules;
    setPressed(withPick(rules, name, scryfallId));
    changeArt(client, (r) => withPick(r, name, scryfallId)).then(
      (r) => {
        setPressed(r.ok ? r.rules : before);
        setFault(r.ok ? null : r.message);
      },
      (err: unknown) => {
        setPressed(before);
        setFault(messageOf(err));
      },
    );
  };

  const all = printings.value;
  const picked = all === null ? undefined : scope === 'deck' ? printingChosen(all, chosen)?.scryfallId : rules === null ? undefined : pickOf(rules, name);
  const strip = all === null ? null : printingStrip(all, picked, defaultId, oldestOf(all, false));
  return (
    <Modal title={name} testId="deck-art" onClose={onClose} wide>
      <div className="deck-art">
        <FormatTabs tabs={SCOPES} value={scope} testId="deck-art-scope" onChoose={setScope} />
        {error !== null && (
          <p className="ct-error" role="alert" data-testid="deck-art-error">
            {error}
          </p>
        )}
        {strip !== null && (
          <PrintingStrip
            strip={strip}
            of={name}
            disabled={scope === 'all' && rules === null}
            testId="deck-art-printing"
            onPick={(p) => {
              if (scope === 'deck') onChoose(p.picked ? null : { set: p.set, collectorNumber: p.collectorNumber });
              else pickForAll(p.picked ? null : p.scryfallId);
            }}
          />
        )}
      </div>
    </Modal>
  );
}
