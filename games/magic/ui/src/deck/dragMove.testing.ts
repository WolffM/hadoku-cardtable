/*
 * Dragging a card in a jsdom test (`dragMove.tsx`): jsdom has no `DataTransfer`, so a stand-in carries
 * the drag's data from its start to its drop, as a browser's does.
 */
import { fireEvent } from '@testing-library/react';

/** A stand-in `DataTransfer`: what a drag's start sets, its drop reads, and its types say. */
export function dataTransfer() {
  const data = new Map<string, string>();
  return {
    effectAllowed: '',
    dropEffect: '',
    setData: (type: string, value: string) => void data.set(type, value),
    getData: (type: string) => data.get(type) ?? '',
    get types() {
      return [...data.keys()];
    },
  };
}

/** Drag a card (its draggable wrapper) and let it go on `onto`. */
export function dragCard(tile: HTMLElement, onto: HTMLElement): void {
  const dt = dataTransfer();
  const source = tile.closest('[draggable="true"]')!;
  fireEvent.dragStart(source, { dataTransfer: dt });
  fireEvent.dragOver(onto, { dataTransfer: dt });
  fireEvent.drop(onto, { dataTransfer: dt });
  fireEvent.dragEnd(source, { dataTransfer: dt });
}
