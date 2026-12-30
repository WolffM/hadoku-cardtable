/* A page the lobby opens (Decks, Inventory, Stats): its way home, its name and what follows it, its tools at the right end. */

import type { ReactNode } from 'react';
import type { Route } from '@hadoku/game-ui/screens/route.ts';

import { BackLink } from './BackLink.tsx';
import { SettingsGear } from '@hadoku/game-ui/settings/Settings.tsx';

/** `back` is where the arrow goes, the lobby unless the page is one of another page's own (a cube's, the Library's). */
export function HomeHead({ title, children, tools, back }: { title: string; children?: ReactNode; tools?: ReactNode; back?: { to: Route; label: string } }) {
  return (
    <header className="shell__head">
      {back === undefined ? <BackLink to={{ kind: 'lobby' }} label="Lobby" testId="back-to-lobby" /> : <BackLink to={back.to} label={back.label} testId="back-to-parent" />}
      <h1 className="shell__title">{title}</h1>
      {children}
      <div className="shell__tools">
        {tools}
        <SettingsGear />
      </div>
    </header>
  );
}
