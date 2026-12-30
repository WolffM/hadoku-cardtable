import { describe, expect, it } from 'vitest';

import { cardStateKey, DELTA_TYPE, deltaKey } from '@hadoku/forge-wire';

import { HIDDEN_CARD_NAME, toBoardView } from '../adapter.ts';
import { withServerArt } from '../art.testing.ts';
import { drawnCards, type BoardCard } from '../board-view.ts';
import { loadPackets, PLAY_FIXTURES } from '../fixtures.ts';
import { foldPackets } from '../fold.ts';
import type { WireObject } from '../wire.ts';
import { promptTileFor } from './PromptShell.tsx';
import { isZoneDividerLabel, lookupFromState, offeredAbilityLabel, plainRulesText, promptLines, promptText, selectionText, translateTargetWords, type PromptParts } from './lookup.ts';

const card = (id: number): [string, WireObject] => [deltaKey(DELTA_TYPE.card, id), { _type: DELTA_TYPE.card, _id: id }];
const face = (id: number, name: string, setCode: string): [string, WireObject] => [
  cardStateKey(id, 0),
  { _type: DELTA_TYPE.cardState, _id: id * 16, Name: { t: 'str', v: name }, SetCode: { t: 'str', v: setCode } },
];

describe('lookupFromState', () => {
  it("reads a card's name and set code off its current face", () => {
    const lookup = lookupFromState(new Map([card(12), face(12, 'Forest', 'TRK')]));
    expect(lookup.card(12)).toMatchObject({ name: 'Forest', setCode: 'TRK' });
  });

  // prompts.jvm, 2026-10-03: a card another player revealed reached seat 1 as
  // an object with no face yet. An invented name ("card #47") became the art
  // key; null lets the caller fall back to Forge's own label.
  it('a card object whose face has not arrived has facts with a null name, never an invented one', () => {
    const lookup = lookupFromState(new Map([card(47)]));
    expect(lookup.card(47)?.name).toBeNull();
  });

  it('no object at all is no facts', () => {
    expect(lookupFromState(new Map()).card(5)).toBeUndefined();
  });

  // 2026-10-22: *"'wicked' role doesn't have art when shown within a decision window, but it was
  // displaying art while on the board."* The window's tile draws the face's own art id, the one the
  // server stamped and the board draws: the Wicked Role's is found by its tokenscript.
  it('a token in a decision window draws the art the board draws, the id on its face', () => {
    const [key, obj] = face(31, 'Wicked Role', 'WOE');
    const state = withServerArt(new Map([card(31), [key, { ...obj, ImageKey: { t: 'str', v: 't:role_wicked|WOE|5' } } as WireObject]]));
    const lookup = lookupFromState(state);
    const tile = promptTileFor(lookup, 31);
    expect(tile.scryfallId, 'the window draws the Wicked Role').toBe('a9b7040e-cd24-42cc-b043-9af8c557da6a');
    expect(tile.scryfallId).toBe(lookup.card(31)?.scryfallId);
  });

  it('a face the server sent no art id draws no art', () => {
    const tile = promptTileFor(lookupFromState(new Map([card(12), face(12, 'Forest', 'TRK')])), 12);
    expect(tile.scryfallId).toBeUndefined();
  });
});

/*
 * A prompt names a card the way the board draws it: the committed capture, one card changed, and the name the
 * lookup gives set beside the name the board's own `BoardCard` carries for that id on the same state.
 */
describe('lookupFromState names a card as the board does', () => {
  const fixture = PLAY_FIXTURES[0]!;
  const ZONES = ['Hand', 'Library', 'Battlefield', 'Graveyard', 'Exile'] as const;

  function setCard(state: Map<string, WireObject>, id: number, props: Record<string, unknown>): void {
    const key = deltaKey(DELTA_TYPE.card, id);
    state.set(key, { ...state.get(key)!, ...props } as WireObject);
  }

  /** Card `id` alone in `zone` of the viewer's side, out of every other list, with its `Zone` saying so. */
  function moveTo(state: Map<string, WireObject>, id: number, zone: (typeof ZONES)[number]): void {
    for (const pid of [0, 1]) {
      const key = deltaKey(DELTA_TYPE.player, pid);
      const player = state.get(key)!;
      const lists = ZONES.map((z) => {
        const ids = ((player[z] as { v?: { v: number }[] } | null | undefined)?.v ?? []).map((t) => t.v).filter((c) => c !== id);
        return [z, { t: 'list', v: [...ids, ...(pid === fixture.viewerPlayerId && z === zone ? [id] : [])].map((v) => ({ t: 'int', v })) }];
      });
      state.set(key, { ...player, ...Object.fromEntries(lists) } as WireObject);
    }
    setCard(state, id, { Zone: { t: 'enum', c: 'forge.game.zone.ZoneType', v: zone } });
  }

  function setFace(state: Map<string, WireObject>, id: number, ordinal: number, props: Record<string, unknown>): void {
    state.set(cardStateKey(id, ordinal), { _type: DELTA_TYPE.cardState, _id: id * 16 + ordinal, ...props } as WireObject);
  }

  /** The capture, and the id of a card on the viewer's battlefield to change. */
  function capture(): { state: Map<string, WireObject>; id: number } {
    const state = new Map(foldPackets(loadPackets(fixture)).state);
    const id = toBoardView(state, 1, { viewerPlayerId: fixture.viewerPlayerId }).players.find((p) => p.isViewer)!.battlefield[0]!.id;
    return { state, id };
  }

  /** The `BoardCard` the board draws for `id` on `state`. */
  function boardCard(state: Map<string, WireObject>, id: number): BoardCard {
    return toBoardView(state, 1, { viewerPlayerId: fixture.viewerPlayerId }).players.flatMap(drawnCards).find((c) => c.id === id)!;
  }

  it('a Room on the battlefield by both its doors, whichever door Forge shows', () => {
    const { state, id } = capture();
    moveTo(state, id, 'Battlefield');
    setFace(state, id, 5, { Name: { t: 'str', v: 'Walk-In Closet' } });
    setFace(state, id, 6, { Name: { t: 'str', v: 'Forgotten Cellar' } });
    setCard(state, id, { Room: { t: 'bool', v: true }, LeftSplitState: { t: 'int', v: 5 }, RightSplitState: { t: 'int', v: 6 }, CurrentState: { t: 'int', v: 5 } });
    expect(boardCard(state, id).card.name).toBe('Walk-In Closet // Forgotten Cellar');
    expect(lookupFromState(state).card(id)?.name).toBe(boardCard(state, id).card.name);
  });

  it('a face-down exiled card the seat may look at by its Original face’s name (Hideaway, to the player who exiled it)', () => {
    const { state, id } = capture();
    moveTo(state, id, 'Exile');
    setFace(state, id, 0, { Name: { t: 'str', v: 'Serra Angel' }, SetCode: { t: 'str', v: '' } });
    setFace(state, id, 1, {});
    const { Name: _name, ...view } = state.get(deltaKey(DELTA_TYPE.card, id))!;
    state.set(deltaKey(DELTA_TYPE.card, id), { ...view, Facedown: { t: 'bool', v: true }, CurrentState: { t: 'int', v: 1 } } as WireObject);
    expect(boardCard(state, id).card.name).toBe('Serra Angel');
    expect(lookupFromState(state).card(id)?.name).toBe(boardCard(state, id).card.name);
  });

  it('a card whose face name is blank as one the seat may not see: no name, where the board draws it hidden', () => {
    const { state, id } = capture();
    setFace(state, id, 0, { ...state.get(cardStateKey(id, 0)), Name: { t: 'str', v: ' ' } });
    expect(boardCard(state, id)).toMatchObject({ hidden: true, card: { name: HIDDEN_CARD_NAME } });
    expect(lookupFromState(state).card(id)?.name).toBeNull();
  });
});

/*
 * Y18 — Forge's real target-restriction expressions, translated.
 *
 * Every `raw` string below is what `TargetRestrictions.java:141,149`'s OWN
 * default builder produces for the cited card's real `ValidTgts$` (no
 * `TgtPrompt$`/`ValidTgtsDesc$` in the way, computed by hand against
 * `Lang.java`'s `buildValidDesc`/`formatValidDesc`/`joinHomogenous`, never
 * invented) — so this table is Forge's own ugly text, not a stand-in for it.
 * Where another real card's author independently wrote a `TgtPrompt$` for the
 * identical qualifier, that card is cited too: the `expected` column is
 * Forge's own word, read off that card, not prose of ours.
 */
describe('translateTargetWords — Forge’s ValidTgts expressions, in words', () => {
  const cases: readonly [string, string, string][] = [
    // venser_shaper_savant.txt:7 — `ValidTgts$ Permanent,Card.inZoneStack`,
    // no override at all: the operator's own repro (Y18).
    [
      'Venser, Shaper Savant — permanent or a spell on the stack',
      'Select target permanent or Card.inZoneStack',
      'Select target permanent or spell',
    ],
    // futurist_spellthief.txt:7 — `Card.inZoneStack` alone; that card's own
    // `TgtPrompt$` is exactly "Select target spell".
    [
      'a bare spell target',
      'Select target Card.inZoneStack',
      'Select target spell',
    ],
    // subtlety.txt:8 — `Card.inZoneStack+Creature,Card.inZoneStack+Planeswalker`;
    // that card's own `TgtPrompt$` is "...creature spell or planeswalker spell".
    [
      'a spell narrowed by type, two of them',
      'Select target Card.inZoneStack+Creature or Card.inZoneStack+Planeswalker',
      'Select target creature spell or planeswalker spell',
    ],
    // A bare core type and a bare commonStuff word: Forge's own builder
    // already lowercases both (`Lang.java:233-242`) — unaffected pass-through.
    ['a bare recognised word Forge already lowercased', 'Select target player', 'Select target player'],
    // `Creature.YouCtrl` — read off many cards' own `TgtPrompt$`
    // (e.g. `ally.txt`-style "Select target Ally you control"): "you control".
    [
      'a creature you control',
      'Select target Creature.YouCtrl',
      'Select target creature you control',
    ],
    // `Creature.OppCtrl` — read off cards whose own `TgtPrompt$` is
    // "Choose/Select target creature an opponent controls".
    [
      'a creature an opponent controls',
      'Select target Creature.OppCtrl',
      'Select target creature an opponent controls',
    ],
    // `Land.nonBasic` — `smolder`-style cards' own `TgtPrompt$`: "nonbasic land".
    [
      'a nonbasic land',
      'Select target Land.nonBasic',
      'Select target nonbasic land',
    ],
    // `Permanent.YouCtrl+nonLand` — a chained qualifier, read off cards whose
    // own `TgtPrompt$` is "Select target nonland permanent you control".
    [
      'a chained qualifier (prefix AND suffix)',
      'Select target Permanent.YouCtrl+nonLand',
      'Select target nonland permanent you control',
    ],
    // `Creature.attacking` / `Creature.tapped` — read off `Zombie.attacking`-
    // and `Creature.tapped`-shaped cards' own `TgtPrompt$`.
    ['an attacking creature', 'Select target Creature.attacking', 'Select target attacking creature'],
    ['a tapped creature', 'Select target Creature.tapped', 'Select target tapped creature'],
    // `Creature.powerGE3` — read off cards whose own `TgtPrompt$` is
    // "...creature with power 3 or greater".
    [
      'a power comparison',
      'Select target Creature.powerGE3',
      'Select target creature with power 3 or greater',
    ],
    // `Creature.Other,Card.inZoneStack` (`aang_swift_savior…txt:8`'s own
    // shape) — "Other" is Forge's own "another" (read off many `.Other`
    // cards' own `TgtPrompt$`/`ValidTgtsDesc$`, e.g. "another creature").
    [
      'another creature, or a spell — a comma list mixing Other and inZoneStack',
      'Select target Creature.Other or Card.inZoneStack',
      'Select target another creature or spell',
    ],
    // A synthetic three-item list — Forge's own `joinHomogenous` (3+ items:
    // "A, B or C", no comma before the last union word) is untouched; only
    // the three raw tokens inside it are translated.
    [
      'a three-item comma list',
      'Select target Instant.YouOwn, Sorcery.YouOwn or Card.inZoneStack',
      'Select target instant you own, sorcery you own or spell',
    ],
    // A cmc comparison INSIDE an inZoneStack qualifier chain — the stack-spell
    // noun override and the comparison suffix compose.
    [
      'a mana-value comparison on a permanent and on a spell',
      'Select target Permanent.cmcGE1 or Card.inZoneStack+cmcGE1',
      'Select target permanent with mana value 1 or greater or spell with mana value 1 or greater',
    ],
    // `with<Keyword>` — generic regex, no card cited (no cube card hits this
    // through the default builder; `CardProperty`'s own grammar supports it).
    ['a with-keyword qualifier', 'Select target Creature.withFlying', 'Select target creature with flying'],
    // A qualifier this table has no dedicated word for — the long-tail
    // fallback still reads as words, never raw CamelCase.
    [
      'an unrecognised qualifier still reads as words, never CamelCase',
      'Select target Creature.ExiledWithSource',
      'Select target creature exiled with source',
    ],
  ];

  it.each(cases)('%s', (_label, raw, expected) => {
    expect(translateTargetWords(raw)).toBe(expected);
  });

  it('composes into plainRulesText, so every existing caller gets it for free', () => {
    expect(plainRulesText('Select target permanent or Card.inZoneStack')).toBe('Select target permanent or spell');
  });

  it('a string with no raw ValidTgts token is returned unchanged', () => {
    const prose = 'Venser, Shaper Savant - Return target spell or permanent to its owner’s hand.';
    expect(translateTargetWords(prose)).toBe(prose);
  });
});

describe('isZoneDividerLabel', () => {
  // `TargetSelection.chooseCardFromList` (`forge-gui/src/main/java/forge/player/
  // TargetSelection.java:228-250`) splices these exact marker strings into a
  // `getChoices` choice list — never a real card or player name.
  it.each([
    ['--CARDS ON BATTLEFIELD:--'],
    ['--CARDS IN STACK:--'],
    ['--CARDS IN EXILE:--'],
    ['--CARDS IN GRAVEYARD:--'],
    ['--CARDS IN LIBRARY:--'],
    ['--CARDS IN ANTE:--'],
  ])('%s is a zone divider, not a choice', (label) => {
    expect(isZoneDividerLabel(label)).toBe(true);
  });

  it.each([['Lightning Bolt'], ['[FINISH TARGETING]'], ['player']])('%s is a real choice, not a divider', (label) => {
    expect(isZoneDividerLabel(label)).toBe(false);
  });
});

describe('plainRulesText: the card-id suffix (T4)', () => {
  // The operator, 2026-10-08: "Dragonskull Summit (31)… just the name" — AD-era
  // rule, previously only `promptText` honoured it; `plainRulesText` (every
  // aria-label, dialog name and log line that reads through `live-says`) did
  // not. One pipeline now.
  it('strips the suffix, same as promptText', () => {
    expect(plainRulesText('Dragonskull Summit (31)')).toBe('Dragonskull Summit');
    expect(promptText('Dragonskull Summit (31)')).toBe('Dragonskull Summit');
  });
});

describe('plainRulesText: the attack prompt', () => {
  // The operator, 2026-10-07: "'Select creatures to attack Sorin, Grim Nemesis (47) or select player/card you wish to attack.' It's too wordy."
  it('shortens Forge’s declare-attackers line to its first four words, whatever defender it names', () => {
    expect(plainRulesText('Select creatures to attack Sorin, Grim Nemesis (47) or select player/card you wish to attack.')).toBe('Select creatures to attack.');
    expect(plainRulesText('Select creatures to attack e2e-alice or select player/card you wish to attack.')).toBe('Select creatures to attack.');
    expect(plainRulesText('Select creatures to attack e2e-alice or select player/card you wish to attack.\nStack: Empty')).toBe('Select creatures to attack.\nStack: Empty');
    expect(plainRulesText('Select creatures to block'), 'nothing else is touched').toBe('Select creatures to block');
  });
});

describe('the life-payment line', () => {
  // The operator, 2026-10-15: "clicking on life total is super strange" — the payment window has a life button.
  it('drops Forge’s "click on your life total" sentence and keeps the rest of the payment prompt', () => {
    const phyrexian = 'Gitaxian Probe\n\nPay Mana Cost: {U/P} (2 life paid for phyrexian mana)\n(Click on your life total to pay life for phyrexian mana.)';
    expect(promptText(phyrexian)).toBe('Gitaxian Probe\n\nPay Mana Cost: {U/P} (2 life paid for phyrexian mana)');
    expect(plainRulesText(phyrexian)).toBe('Gitaxian Probe\n\nPay Mana Cost: U/P (2 life paid for phyrexian mana)');
    expect(promptText('Pay Mana Cost: {B}\n(Click on your life total to pay life for black mana.)')).toBe('Pay Mana Cost: {B}');
    expect(promptText('Pay Mana Cost: {1}{U}'), 'nothing else is touched').toBe('Pay Mana Cost: {1}{U}');
  });
});

describe('the command zone question', () => {
  // The operator, 2026-12-30: "why can't it just show 'Put commander in the command zone?'"
  it('asks a destroyed or exiled commander back in one short question', () => {
    // Verbatim from a prod match's frames (Forge's state-based action, `GameAction.stateBasedAction_Commander`).
    const destroyed = 'Smokestack: If a commander is in a graveyard or in exile and that card was put into that zone since the last time state-based actions were checked, its owner may put it into the command zone.';
    expect(promptText(destroyed)).toBe('Put Smokestack in the command zone?');
    expect(promptText(destroyed.replace('Smokestack', 'Circle of Protection: Red'))).toBe('Put Circle of Protection: Red in the command zone?');
  });

  it('asks a bounced or tucked commander the same way, whichever variant worded the rule', () => {
    const rule = "If a commander would be put into its owner's hand or library from anywhere, its owner may put it into the command zone instead.";
    expect(promptText(`Apply replacement effect of Commander Effect to Smokestack (212)?\r\n${rule}`)).toBe('Put Smokestack in the command zone?');
    const oathbreaker = 'If a commander would be exiled or put into hand, graveyard, or library from anywhere, that player may put it into the command zone instead.';
    expect(promptText(`Apply replacement effect of Commander Effect to Smokestack (212)?\n${oathbreaker}`)).toBe('Put Smokestack in the command zone?');
    expect(promptText('Apply replacement effect of Rest in Peace to Hill Giant?\nIf a card would be put into a graveyard, exile it instead.'), 'any other replacement is untouched').toBe(
      'Apply replacement effect of Rest in Peace to Hill Giant?\nIf a card would be put into a graveyard, exile it instead.',
    );
  });
});

describe('the combat prompts, on every surface', () => {
  // The operator, 2026-10-15: "'Select creatures to block Ravager of the Fells or select another attacker to declare blockers for.'
  // why does this text specify Ravager of the Fells? let's simplify this, just make it 'Select creatures to block.'"
  it('shortens Forge’s declare-blockers line, whichever attacker it names', () => {
    const operators = 'Select creatures to block Ravager of the Fells or select another attacker to declare blockers for.';
    // `InputBlock.java:83` as Forge sends it: the attacker's id, then a space before " or".
    const raw = 'Select creatures to block Ravager of the Fells (47)  or select another attacker to declare blockers for.';
    for (const say of [plainRulesText, promptText]) {
      expect(say(operators)).toBe('Select creatures to block.');
      expect(say(raw)).toBe('Select creatures to block.');
      expect(say(`${raw}\nStack: Empty`)).toBe('Select creatures to block.\nStack: Empty');
    }
  });

  it('the decision pop-up’s words say the attack line short too', () => {
    expect(promptText('Select creatures to attack Sorin, Grim Nemesis (47) or select player/card you wish to attack.')).toBe('Select creatures to attack.');
  });
});

describe('selectionText — an exact pick says its count', () => {
  const brainstorm = 'Brainstorm - put two cards back.\n\nSelect up to 2 cards from your hand';
  it('says N for "up to N" when the selection takes exactly N', () => {
    expect(selectionText(brainstorm, { min: 2, max: 2 })).toBe('Brainstorm - put two cards back.\n\nSelect 2 cards from your hand');
  });
  it('keeps "up to" where the selection may stop short, and with no selection open', () => {
    expect(selectionText(brainstorm, { min: 0, max: 2 })).toBe(brainstorm);
    expect(selectionText(brainstorm, { min: 1, max: 2 })).toBe(brainstorm);
    expect(selectionText(brainstorm, null)).toBe(brainstorm);
  });
  it('touches only the count the selection is for', () => {
    expect(selectionText('Untap up to 3 lands. Select up to 2 cards', { min: 2, max: 2 })).toBe('Untap up to 3 lands. Select 2 cards');
  });
});

/*
 * The operator, 2026-10-19, on Bone Shards: the sacrifice sheet read "Destroy target creature or
 * planeswalker. (Additional cost: Sacrifice a creature) Select creature to sacrifice (1 left)".
 * `parts` are the bridge's split of Forge's real prompts (`qt-prompt-parts.jvm.test.ts`).
 */
describe('promptLines', () => {
  const BONE_SHARDS = 'Destroy target creature or planeswalker. (Additional cost: Sacrifice a creature)';
  const target: PromptParts = { input: 'target', question: 'Select target creature or planeswalker', context: BONE_SHARDS };
  const sacrifice: PromptParts = { input: 'select', question: 'Select creature to sacrifice (1 left)', context: BONE_SHARDS };
  const discard: PromptParts = {
    input: 'select',
    question: 'Select a card to discard (1 left)',
    context: 'Destroy target creature or planeswalker. (Additional cost: Discard a card)',
  };
  const pay: PromptParts = { input: 'pay', question: 'Pay Mana Cost: {B}', context: 'Bone Shards - Destroy Hill Giant.' };
  const costConfirm: PromptParts = { input: 'confirm', question: 'Do you want to sacrifice Augur of Skulls?', context: 'Augur of Skulls - {1}{B}, Sacrifice Augur of Skulls: …' };

  it('a cost’s sacrifice is the sacrifice alone: the spell’s text is not repeated', () => {
    expect(promptLines('Bone Shards (160)\n - ' + BONE_SHARDS + '\nSelect creature to sacrifice (1 left)', sacrifice, false)).toEqual({
      question: 'Select creature to sacrifice (1 left)',
      context: null,
    });
  });
  it('a cost’s discard is the discard alone', () => {
    expect(promptLines('', discard, false)).toEqual({ question: 'Select a card to discard (1 left)', context: null });
  });
  it('a target keeps what the spell does, as its own line under the question', () => {
    expect(promptLines('Bone Shards (160) - ' + BONE_SHARDS + '\n\nSelect target creature or planeswalker', target, false)).toEqual({
      question: 'Select target creature or planeswalker',
      context: BONE_SHARDS,
    });
  });
  it('a mana payment keeps what it pays for', () => {
    expect(promptLines('', pay, false)).toEqual({ question: 'Pay Mana Cost: {B}', context: 'Bone Shards - Destroy Hill Giant.' });
  });
  it('a yes/no keeps the ability only when it is an optional trigger’s', () => {
    expect(promptLines('', costConfirm, false).context).toBeNull();
    expect(promptLines('', costConfirm, true).context).toBe(costConfirm.context);
  });
  it('a prompt the bridge did not split is its own question', () => {
    expect(promptLines('Priority: Alice\nTurn: 1 (Alice)', null, false)).toEqual({ question: 'Priority: Alice\nTurn: 1 (Alice)', context: null });
  });
});

describe('offeredAbilityLabel — a spell says what it costs', () => {
  it('puts a spell’s cost in front of its description, the way an activated ability’s label already starts', () => {
    const description = 'If the {1}{B} cost was paid, an opponent draws a card. Exile target creature or planeswalker. ';
    expect(offeredAbilityLabel({ label: description, cost: '{3}{B}' })).toBe('{3}{B}: If the {1}{B} cost was paid, an opponent draws a card. Exile target creature or planeswalker.');
    expect(offeredAbilityLabel({ label: description, cost: '{1}{B}' })).toMatch(/^\{1\}\{B\}: If the/);
  });

  it('leaves an ability with no cost of its own as Forge labelled it', () => {
    expect(offeredAbilityLabel({ label: '{1}, Sacrifice Pyrite Spellbomb: Draw a card.' })).toBe('{1}, Sacrifice Pyrite Spellbomb: Draw a card.');
    expect(offeredAbilityLabel({})).toBeUndefined();
  });
});
