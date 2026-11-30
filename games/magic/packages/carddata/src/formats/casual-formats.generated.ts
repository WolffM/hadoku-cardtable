/*
 * GENERATED FILE — do not edit by hand.
 *
 * Regenerate with:
 *   node src/formats/gen-format-history.ts --casual --formats=<forge-gui/res/formats>
 *
 * Source: Forge's own casual format files at commit 147a3cd157660ebacbe7075de66d5a53ab5ac19d, the deck
 * rules each declares (`Singleton:`, `MinDeckSize:`, `MaxPoints:`, `Points:`) in
 * the shape of a ruleset's deck part (`@hadoku/shared`'s `RulesetDeck`), so a
 * preset is this object and nothing else. `casual-formats.test.ts` regenerates
 * it from an initialised `forge/` and fails on any difference.
 *
 * Pure data with no imports, so the browser may read it.
 *
 * Forge is GPL-3.0-or-later and so is this repo.
 */

/** A casual format's deck rules, transcribed from one Forge format file. */
export interface CasualFormat {
  /** Forge's own name for the format. */
  readonly name: string;
  /** The Forge file the rules were read out of, relative to `res/formats/`. */
  readonly source: string;
  /** The file its banned list starts from (its `CardPool:`), or null. */
  readonly bannedSource: string | null;
  readonly deck: {
    readonly minMain: number;
    /** 1 when Forge says `Singleton:true`. */
    readonly maxCopies?: number;
    readonly banned: readonly string[];
    readonly restricted?: readonly string[];
    readonly points: Readonly<Record<string, number>>;
    readonly maxPoints: number;
  };
}

/** The Forge commit these rules were read at. */
export const CASUAL_FORMATS_FORGE_COMMIT = '147a3cd157660ebacbe7075de66d5a53ab5ac19d';

/** Canadian Highlander, from `Casual/Canadian Highlander.txt`; banned: `Sanctioned/Vintage.txt`'s list plus its own. */
export const CANADIAN_HIGHLANDER: CasualFormat = {
  name: 'Canadian Highlander',
  source: 'Casual/Canadian Highlander.txt',
  bannedSource: 'Sanctioned/Vintage.txt',
  deck: {
    minMain: 100,
    maxCopies: 1,
    banned: [
      '"Lifetime" Pass Holder',
      '_____ _____ _____ Trespasser',
      '_____ _____ Rocketship',
      '_____ Balls of Fire',
      '_____ Bird Gets the Worm',
      '_____ Goblin',
      '_____-o-saurus',
      'Adriana\'s Valor',
      'Advantageous Proclamation',
      'Aerialephant',
      'Ambassador Blorpityblorpboop',
      'Amulet of Quoz',
      'Assemble the Rank and Vile',
      'Baaallerina',
      'Backup Plan',
      'Bioluminary',
      'Brago\'s Favor',
      'Bronze Tablet',
      'Carnival Carnivore',
      'Chaos Orb',
      'Chicken Troupe',
      'Clandestine Chameleon',
      'Cleanse',
      'Coming Attraction',
      'Command Performance',
      'Complaints Clerk',
      'Contract from Below',
      'Crusade',
      'Darkpact',
      'Deadbeat Attendant',
      'Dee Kay, Finder of the Lost',
      'Demonic Attorney',
      'Discourtesy Clerk',
      'Done for the Day',
      'Double Stroke',
      'Draconian Gate-Bot',
      'Echoing Boon',
      'Emissary\'s Ploy',
      'Falling Star',
      'Fight the _____ Fight',
      'Finishing Move',
      'Glitterflitter',
      'Hired Heist',
      'Hold the Perimeter',
      'Hymn of the Wilds',
      'Immediate Action',
      'Imprison',
      'Incendiary Dissent',
      'Invoke Prejudice',
      'Iterative Analysis',
      'Jeweled Bird',
      'Jihad',
      'Last Voyage of the _____',
      'Line Cutter',
      'Lineprancers',
      'Make a _____ Splash',
      'Minotaur de Force',
      'Monitor Monitor',
      'Muzzio\'s Preparations',
      'Myra the Magnificent',
      'Natural Unity',
      'Park Bleater',
      'Petting Zookeeper',
      'Pin Collection',
      'Power Play',
      'Pradesh Gypsies',
      'Prize Wall',
      'Proficient Pyrodancer',
      'Quick Fixer',
      'Rad Rascal',
      'Rebirth',
      'Ride Guide',
      'Robo-Piñata',
      'Roxi, Publicist to the Stars',
      'Scampire',
      'Seasoned Buttoneer',
      'Secret Summoning',
      'Secrets of Paradise',
      'Sentinel Dispatch',
      'Shahrazad',
      'Soul Swindler',
      'Sovereign\'s Realm',
      'Spinnerette, Arachnobat',
      'Squirrel Squatters',
      'Step Right Up',
      'Stiltstrider',
      'Stone-Throwing Devils',
      'Summoner\'s Bond',
      'Sword-Swallowing Seraph',
      'Tempest Efreet',
      'The Most Dangerous Gamer',
      'Ticketomaton',
      'Timmerian Fiends',
      'Tusk and Whiskers',
      'Unexpected Potential',
      'Weight Advantage',
      'Wicker Picker',
      'Wizards of the _____',
      'Wolf in _____ Clothing',
      'Worldknit',
    ],
    points: {
      'Ancestral Recall': 8,
      'Ancient Tomb': 1,
      'Balance': 1,
      'Black Lotus': 7,
      'Demonic Tutor': 3,
      'Dig Through Time': 1,
      'Enlightened Tutor': 1,
      'Flash': 7,
      'Forth Eorlingas!': 1,
      'Gifts Ungiven': 1,
      'Imperial Seal': 1,
      'Intuition': 1,
      'Mana Crypt': 5,
      'Mana Drain': 1,
      'Mana Vault': 1,
      'Merchant Scroll': 1,
      'Mox Emerald': 3,
      'Mox Jet': 3,
      'Mox Pearl': 3,
      'Mox Ruby': 3,
      'Mox Sapphire': 3,
      'Mystical Tutor': 2,
      'Nadu, Winged Wisdom': 1,
      'Natural Order': 1,
      'Psychic Frog': 1,
      'Reanimate': 1,
      'Sol Ring': 3,
      'Spellseeker': 1,
      'Strip Mine': 1,
      'Tainted Pact': 1,
      'Tamiyo, Inquisitive Student': 1,
      'Thassa\'s Oracle': 5,
      'The Fantasticar': 1,
      'The One Ring': 1,
      'Time Vault': 7,
      'Time Walk': 5,
      'Tinker': 3,
      'Tolarian Academy': 2,
      'Treasure Cruise': 1,
      'True-Name Nemesis': 1,
      'Underworld Breach': 3,
      'Urza\'s Saga': 1,
      'Vampiric Tutor': 2,
      'White Plume Adventurer': 1,
      'Wishclaw Talisman': 1,
      'Wrenn and Six': 1,
    },
    maxPoints: 10,
  },
};
