/**
 * The pack's own controls: the controls list behind the (i), and fan or grid, the player's own layout.
 */

import { usePrefs } from "@wolffm/prefs-client/react";
import { Icon } from "@wolffm/themes";
import { Popover, usePopover } from "@hadoku/game-ui/components/Popover.tsx";
import { uiLength } from "@hadoku/ui-shell/settings";

import { getPlayPrefsClient, PLAY_PREFS_DEFAULTS } from "../play/live/prefs.ts";
import type { PackLayout } from "./PackView.tsx";

/** The pack's layout: the player's own, wherever they draft next (`play/live/prefs.ts`). */
export function usePackLayout(): [PackLayout, (layout: PackLayout) => void] {
  const { prefs, save } = usePrefs(getPlayPrefsClient());
  return [
    prefs?.packLayout ?? PLAY_PREFS_DEFAULTS.packLayout,
    (packLayout) => void save({ packLayout }),
  ];
}

export function PackLayoutControl({
  layout,
  onLayout,
}: {
  layout: PackLayout;
  onLayout: (layout: PackLayout) => void;
}) {
  return (
    <div className="segmented" role="group" aria-label="Pack layout">
      {(["fan", "grid"] as const).map((option) => (
        <button
          key={option}
          type="button"
          className={layout === option ? "segmented__on" : ""}
          aria-pressed={layout === option}
          onClick={() => onLayout(option)}
        >
          {option}
        </button>
      ))}
    </div>
  );
}

/**
 * The draft's controls, listed in a panel the (i) button opens. The operator, 2026-11-19: *"show an
 * (i) button that makes a popout modal explaining the controls of the draft: the arrow keys,
 * hovering to expand, mouse-wheel to see transforms, and enter to select."* This is their asked-for
 * exception to "no explanatory UI text": keep it, and keep it to the list of controls — each one the
 * pack answers to, the two drags (`packDrag.ts`) among them, and nothing else.
 */
const PACK_CONTROLS: readonly (readonly [control: string, does: string])[] = [
  ["Arrow keys", "Move along the pack"],
  ["Hover", "Enlarge a card"],
  ["Mouse wheel", "Turn an enlarged card to its other faces"],
  ["Double-click a card", "Take it"],
  ["Enter", "Take the card"],
  ["Drag a card onto your pool", "Take it"],
  ["Drag a card onto the sideboard", "Take it into your sideboard"],
  ["Drag the fan sideways", "Scroll it"],
];

function PackHelp() {
  const { trigger, toggle, close } = usePopover();
  return (
    <>
      <button
        type="button"
        className="pack__help"
        aria-label="Draft controls"
        aria-expanded={trigger !== null}
        data-testid="pack-help"
        onClick={(event) => toggle(event.currentTarget)}
      >
        <Icon name="info" size={uiLength("0.95rem")} />
      </button>
      {trigger !== null && (
        <Popover
          trigger={trigger}
          onClose={close}
          title="Draft controls"
          testId="pack-controls"
        >
          <dl className="pack__controls">
            {PACK_CONTROLS.map(([control, does]) => (
              <div key={control} className="pack__control">
                <dt>{control}</dt>
                <dd>{does}</dd>
              </div>
            ))}
          </dl>
        </Popover>
      )}
    </>
  );
}

/**
 * The pack's own controls: the controls list and fan or grid. Not in the pack's box, which is all
 * cards (the operator, 2026-11-19: *"can we put the fan|grid and info buttons next to the close button
 * so we dont lose any space in the drafting area?"*): whoever draws the room's bar puts them in it,
 * beside Close (`PodScreen`), and a draft with no room draws them under its own title.
 */
export function PackTools({ skeleton = false }: { skeleton?: boolean }) {
  const [layout, setLayout] = usePackLayout();
  return (
    <div
      className="pack__tools"
      data-testid="pack-tools"
      data-skeleton={skeleton ? "controls" : undefined}
    >
      <PackHelp />
      <PackLayoutControl layout={layout} onLayout={setLayout} />
    </div>
  );
}
