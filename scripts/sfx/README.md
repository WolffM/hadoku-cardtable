# Sound effects — local generation

Candidate sounds for the 26 colour identities (+ colourless) and the game moments, generated with
Stable Audio Open 1.0 on the host's RTX 4090. **Audio never enters this repo:** takes are written to
`~/.local/share/cardtable-sfx/generated/<id>/`, packs live in `~/.local/share/cardtable-sfx/packs/`,
and the picked files go to `cdn.hadoku.me` with a row in `apps/ui/src/sound/cue-manifest.json`.

## Runtime (outside the repo, no host mutation, beside the JDK and Maven)

```sh
D=~/.local/opt/stable-audio
uv venv --python 3.12 $D/.venv
uv pip install --python $D/.venv/bin/python --index-url https://download.pytorch.org/whl/cu128 torch torchaudio
uv pip install --python $D/.venv/bin/python diffusers transformers accelerate sentencepiece soundfile huggingface_hub protobuf torchsde pyloudnorm
```

The model is gated on Hugging Face (accept the terms once, logged in), so downloads need a read token:
`$D/.venv/bin/hf auth login --token <token>` stores it in `~/.cache/huggingface/token`. Never a `.env`.

## Run

```sh
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/generate.py --takes 4 [--only W,UR,m-draw] [--vibes saved.json] [--offload model]
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/finish.py   # trim, fade, level-match, encode Opus
```

`prompts.json` holds the vibes inferred on the Sound Palette page
(https://claude.ai/artifact/T7VSxtbdugjktF5V1CFG5N); `--vibes` takes the operator's saved edits, which win.
Every take has a `.json` sidecar (prompt, seed, steps, cfg, model, licence), so it can be regenerated exactly.

The GPU is shared (InvokeAI and other projects' jobs hold most of it at times): `--offload model` needs about
4 GB, and an out-of-memory take waits 30 s and retries rather than failing. A rerun resumes: existing takes
are skipped.

## Import into the server (wave 50)

The builder (`#/sounds` on the deployed app, admin-gated) reads its catalogue and takes from the
server's own `CARDTABLE_SOUNDS_DIR`, never from this repo and never from the artifact. `import.py`
turns a `finished/` snapshot — a per-folder `manifest.json`, the shape `finish.py` writes — into that
directory's layout:

```sh
python3 scripts/sfx/import.py --from <finished dir> --seed <assignments.json> --to <sounds dir> [--force]
```

- `catalogue.json` is rebuilt from `--from` on every run — it describes what audio exists, not
  anything an admin edited through the builder.
- `assignments.json` is written from `--seed` only if it does not already exist; `--force`
  overwrites it. An admin's own assignments, made through the builder, must never be clobbered by a
  re-import.
- The `.ogg` files are copied into `<to>/takes/<folder>/<file>`, with the folder segment lowercased
  (`BG.land` → `bg.land`) — `games/magic/server/src/http/sounds.ts`'s take-serving route and
  `@hadoku/shared`'s `TAKE_FILE_RE` are lowercase-only, but a source folder carries the colour code's
  own case.
- Colour-identity names/families match `packages/shared/src/sounds.ts`'s `SOUND_MATRIX` (duplicated
  in the script, since this is a one-off Python tool with no TypeScript dependency). `m-*` folders only
  name bin rows: the builder's cells are `SOUND_ROLES` ids, so an `m-*|play` cell in `--seed` is dropped
  by the server. Library sound names and groups come from `round3.json`, read at import time.

## Round 4: role candidates (2026-10-10)

`round4.json` writes candidates for the roles in `SOUND_ROLE_GROUPS` that had no take at all, one folder
per role id (`ui.select`, `g.cast.instant`, …). Finish and import them on their own, and MERGE them into
the live catalogue so the earlier keepers stay:

```sh
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/generate.py --spec scripts/sfx/round4.json --takes 3 --seed 5000
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/finish.py --only ui.,g. --out finished-r4
python3 scripts/sfx/import.py --from ~/.local/share/cardtable-sfx/finished-r4 --to <sounds dir> --merge
```

Without `--merge`, `import.py` rebuilds `catalogue.json` from `--from` alone. Without `--only`, `finish.py`
re-finishes every folder under `generated/`, rejected rounds included.

## Music

Found tracks, not generated ones: each needs a licence that allows this use (CC0, CC-BY or similar) and
its credit in `NOTICE.md`. `add-track.py` transcodes one into the server's sounds dir and adds it to the
catalogue's Music section; then place it on `music.lobby`, `music.match`, a colour's `music.match.<W|U|B|R|G>`
or a pair's `music.match.<pair>` (the ten pairs spelled as `COLOUR_PAIRS`: WU UB BR RG GW WB UR BG RW GU)
in `#/sounds`. A match plays the viewer's colour, their pair, one of the three pairs in a three-colour deck,
or any of the fifteen for four or more (`games/magic/ui/src/sound/match-music.ts`). The
operator drops new tracks in `~/.local/share/cardtable/ingest/` (outside every clone, so a deploy that swaps
the clone leaves them where they are).

`apps/server/data/sounds` below is a dev server's sounds dir. A deployed server keeps its sounds in its
state dir instead (`$CARDTABLE_STATE_DIR/sounds`, `packages/game-server/src/config.ts`): pass that path to `--to`.

```sh
python3 scripts/sfx/add-track.py tavern.mp3 --name "Tavern loop" --credit "Tavern loop by …, CC-BY 4.0, https://…" --to apps/server/data/sounds
```

Audio bytes never enter this repo or the UI bundle at any point in this pipeline — `import.py` only
ever reads from a local `finished/` directory and writes to the server's data directory, both outside
git.

## Re-cutting in place

When the finishing limits change, re-cut the live takes without touching their names, groups or placements:

```sh
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/finish.py --into apps/server/data/sounds
```

Each catalogued take with a raw `.wav` under `generated/` is finished again and written over its own file; only its
`seconds` changes in `catalogue.json`. Do not use `import.py --merge` for this: it rebuilds the entries, which loses
any renames. Browsers pick the new cut up at once: `/api/sounds/audio/…` is served `no-cache` with an ETag.

## What was thrown out

The picker's **Delete** (bad) and **Shift+Delete** (broken) retire the take in hand: it leaves the catalogue and every
cell, its audio moves to `<sounds dir>/retired/`, and a line lands in `<sounds dir>/retired.jsonl` (Undo restores it).
Read that before a new batch:

```sh
python3 scripts/sfx/retired.py apps/server/data/sounds
```

Per prompt it shows how many takes were thrown out and why, and what is still kept. Mostly *broken* points at
generation or finishing; mostly *bad* at the prompt — rewrite it, or drop it from the next `roundN.json`.

## Round 5: a new round in folders older rounds share

> The round generators `make-round5.py` to `make-round8.py` were deleted on 2026-11-30 once their rounds were
> done; the `roundN.json` each wrote is kept. Each is in commit `7d271fa9b`, and writes its spec beside itself, so
> restore one into this folder before running it: `git show 7d271fa9b:scripts/sfx/make-round5.py > scripts/sfx/make-round5.py`.

Round 5 (2026-10-11) filled the cells left empty after the operator had heard every earlier take; every
take that was not placed was retired first (`retired.jsonl`, reason `unused`). New takes land in folders
that also hold placed ones (`g.tap/`), so:

```sh
python3 scripts/sfx/make-round5.py <empty.json>                       # round5.json from the empty cells
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/generate.py --spec scripts/sfx/round5.json --takes 3 --seed 7000
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/finish.py --min-seed 7000 --out finished-r5
python3 scripts/sfx/import.py --from ~/.local/share/cardtable-sfx/finished-r5 --to apps/server/data/sounds --add
```

`--min-seed` finishes only this round's files; `--add` appends them and keeps every entry already in the
catalogue (`--merge` replaces whole folders, which would drop placed takes and their renames).


## Round 6: what the keepers say (2026-10-11)

The operator on round 5: *"a lot of the new sounds are useless and mostly sound the same as other sounds"*, *"in
most cases bells sound bad"*, *"the bant creature sounds are just maxing out my speakers"*. Measured over every take
ever offered (the catalogue plus `retired.jsonl`), what was placed:

| Prompt style | Placed |
| --- | --- |
| a real-world field recording (frog, wolf, owl, thunder, waves, rockslide) | 8 of 9 |
| a rich, specific scene (rounds 1–3: "a detuned calliope", "a snake hiss over dark water") | 39% |
| literal foley (a sword drawn, a buckle, a key in a lock, knuckle knocks) | 11%, but most of the role picks |
| the round 4/5 template "one single hit, dry, close-mic, no reverb" | 6% |
| round 5b's ethereal swells | 1 of 90 |
| anything with a bell or a chime | 4 of 100 |

Round 5 also gave each identity one theme phrase and reused it in every cell, so a colour's spell, creature and
land were the same sound three times. Round 6 (`make-round6.py`): one concrete place per identity (the operator:
*"bant: harbour sounds"*), a different real source in every cell, the plain recording suffix, and bells, chimes
and gongs in the negative prompt. Re-run the table before the next round:

```sh
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/generate.py --spec scripts/sfx/round6.json --takes 3 --seed 8000 --offload model
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/finish.py --min-seed 8000 --out finished-r6
python3 scripts/sfx/import.py --from ~/.local/share/cardtable-sfx/finished-r6 --to apps/server/data/sounds --add
```

## Loudness

`finish.py` levels by perceived loudness (BS.1770 momentary max) with a target per kind of sound: moments −20,
game −23, interface −28, hovers −34 LUFS, before the mono downmix. RMS levelling had left a 17 dB spread
(p5 −31.9, p95 −14.6); after a `--into` re-cut, every game take is within about a dB of the others.

## Clipping (2026-10-11)

Stable Audio peaks well past full scale (2.29 on one take), and until this date every take was saved as 16-bit WAV,
which hard-clipped it: 309 of 439 live takes, from every round. Levelling then turned those takes down, so the
distortion played quietly; the operator heard it as *"like they're capping out something"*. `generate.py` saves
32-bit float now, and `--rerender <sounds dir>` renders each clipped catalogued take again from its sidecar. The
render is deterministic (the same seed matched the saved file to within 16-bit rounding), so it is the same sound
without the clipping. Then re-cut in place:

```sh
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/generate.py --rerender apps/server/data/sounds --offload model
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/finish.py --into apps/server/data/sounds
```

`--into` cuts a placed take for the role it plays (the shortest limit across its cells), so a creature take placed
on "Hover a card" is cut to a hover's 0.25 s.

## Outliers and the hover (2026-10-12)

The operator: *"lets smoothen out the 'hover' sound it's a bit harsh"* and *"normalize all the sound effects a bit
... make sure there aren't too many crazy outliers"*. Measured, three causes, all fixed in `finish.py`:

- **Stereo that cancels.** Some takes are near opposite in phase between channels; the mono downmix (ffmpeg's, after
  levelling) left them 20 dB under target. `to_mono` downmixes first and keeps the louder channel when the average
  cancels. Targets are now on the mono take (3 dB lower numbers, the same output).
- **Short hits.** A click levelled on its loudest 400 ms had its first 50 ms up to 9.5 dB over the rest. A take's
  loudest 50 ms may now sit at most `TRANSIENT_HEADROOM_DB` (4) over its target.
- **The hovers** get a 5 kHz low-pass, a raised-cosine attack and a fade over half their length, applied before
  the level is measured.

After a `--into` re-cut: every take within −6.5..+0.1 dB of its target on 400 ms, no take's 50 ms more than 4.2 dB
over (before: −22.8..+0.5, and +9.5). A take with no raw source (a hand edit) is levelled from its own file.
`momentary_max` and `short_max` use a running sum: the full convolution took minutes per take.

## Round 7 (2026-10-12)

`make-round7.py`: every empty cell and role, new Colourless and Boros lands (the operator named both), and a
second take for every sound heard often (*"at least two for each of the common ones like basic lands"*). A common
sound's prompts are siblings of the take already placed on it. Quick sounds are generated 1 s long.

```sh
python3 scripts/sfx/make-round7.py
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/generate.py --spec scripts/sfx/round7.json --takes 2 --seed 9000 --offload model
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/finish.py --min-seed 9000 --out finished-r7
python3 scripts/sfx/import.py --from ~/.local/share/cardtable-sfx/finished-r7 --to apps/server/data/sounds --add
```

## Harvest (2026-10-15)

When the operator has been through every take (*"save and rename the chosen sounds and get rid of the non-chosen
ones"*), `harvest.py` closes the pass. A placed take (or one marked keep) moves to a folder named after its cell,
`g.phase/take-1.ogg` or `u-basic/take-2.ogg`, labelled "Phase change 1" or "Island 2". The assignments and marks
follow it, and a copy goes to `~/.local/share/cardtable-sfx/chosen/`. Everything else is retired as `unused`.
`sources.json` maps each new name to the one it was generated under; `finish.py --into`, `retired.py` and
`make-round8.py` read it to find the raw render.

```sh
python3 scripts/sfx/harvest.py apps/server/data/sounds --dry-run
python3 scripts/sfx/harvest.py apps/server/data/sounds
```

## Round 8: siblings of the chosen (2026-10-15)

The picks show the operator chooses a sound, not a description of the event: a creature take plays on "Hover a
card", a clasp click on "Life gain". So a cell that repeats gets its chosen take rendered again from its own sidecar
(prompt, negative, length, steps, cfg) under new seeds: the same source, a different performance. "Repeats" is
`played.py`'s raises per game per take, 2 or more. The siblings scale from 4 to 8 with it. A reversed take (Untap)
is rendered and reversed. Mana and Their turn, still empty, get fresh prompts.

```sh
python3 scripts/sfx/played.py apps/server/data/sounds > played.json
python3 scripts/sfx/make-round8.py apps/server/data/sounds played.json
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/generate.py --spec scripts/sfx/round8.json --takes 2 --seed 11000 --offload model
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/finish.py --min-seed 11000 --out finished-r8
python3 scripts/sfx/import.py --from ~/.local/share/cardtable-sfx/finished-r8 --to apps/server/data/sounds --add
```

## Round 9: the combat rams (2026-10-16)

The operator: *"generate sound candidates for the crash, crumble and charge"* — three new roles for the rams
(`g.crash` on each blow, `g.crumble` as a creature killed by damage cracks, `g.charge` as an attacker launches at a
player). `round9.json` writes five literal-source prompts per role, three takes each. Each plays louder and lower for
a heavier hit (`play/motion.ts`'s `damagePower` through `sound/mix.ts`'s `intensityVoice`), so a take should be a
clean mid-weight hit that still reads pitched down.

```sh
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/generate.py --spec scripts/sfx/round9.json --takes 3 --seed 12000 --offload model
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/finish.py --min-seed 12000 --only g.crash,g.crumble,g.charge --out finished-r9
python3 scripts/sfx/import.py --from ~/.local/share/cardtable-sfx/finished-r9 --to apps/server/data/sounds --add
```

## Round 11: the blow to a player, by damage (2026-10-20)

The operator: *"we have swing at the player but what happens on colliding with them? … it should be varrying
explosion sounds"*, *"a complex crashing/explosion sound for every level of damage"*, and *"maybe at 5 damage is
when the cheering comes in"*. A charge's blow now plays `g.impact.<tier>` for its damage (1, 2, 3, 4, 5–6, 7–9,
10+) and, from 5, `g.cheer.<tier>` on top (5–6, 7–9, 10+): `impactRole` and `cheerRole` in
`packages/shared/src/sounds.ts`. An empty tier plays the tier below (`FALLBACK_ROLES`), the smallest falling back to
`g.crash`, which is still the creature-on-creature blow. `round11-impact.json` escalates from a body blow to a
castle coming down; `round11-cheer.json` from a tavern to a stadium. Four prompts × two seeds per tier; several takes
on a cell already vary at random, never the last one twice, and `intensityVoice` still shades each within its tier.
`finish.py`'s `TIER_CAP` and `TIER_LOUDNESS` let the big tiers ring past `GAME_CAP` and sit louder.

```sh
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/generate.py --spec scripts/sfx/round11-impact.json --takes 2 --seed 11000
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/generate.py --spec scripts/sfx/round11-cheer.json --takes 2 --seed 11000
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/finish.py --min-seed 11000 --only g.impact.,g.cheer. --out finished-r11-impact
python3 scripts/sfx/import.py --from ~/.local/share/cardtable-sfx/finished-r11-impact --to apps/server/data/sounds --add
```

## Round 12: combat drums (2026-10-25)

The operator, playtest 2026-10-24: a combat drum sound when combat is entered, not when it is skipped. `g.combat`
("Combat drums") plays once per combat, on both screens, when the attack is declared (`attackDeclared` in
`games/magic/ui/src/play/live/sound-events.ts`: on the attacker's own screen it waits for the lock-in, not the first pick).
`round12-combat-drums.json` is eight short percussion phrases, deliberately varied (a "taiko war drums" music
track is in the retired log); `finish.py` caps them at 2.6 s.

```sh
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/generate.py --spec scripts/sfx/round12-combat-drums.json --takes 2 --seed 12000
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/finish.py --min-seed 12000 --only g.combat --out finished-r12-drums
python3 scripts/sfx/import.py --from ~/.local/share/cardtable-sfx/finished-r12-drums --to <sounds dir> --add
```

## Round 13: spell hits (2026-10-25)

The operator, of Pyroclasm: the fire should play once per target, and there was no impact *"when the fireball
hits"*. `g.spell-hit` ("Spell hits") plays as each of a spell's balls lands (`live/numbers.ts`), 300 ms apart, with
the spell's colour `spell` cell on top, so the take itself is a colour-neutral slam. `finish.py` caps it at 1.0 s.

```sh
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/generate.py --spec scripts/sfx/round13-spell-hit.json --takes 2 --seed 13000
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/finish.py --min-seed 13000 --only g.spell-hit --out finished-r13-spellhit
python3 scripts/sfx/import.py --from ~/.local/share/cardtable-sfx/finished-r13-spellhit --to <sounds dir> --add
```

## Round 14: combat blows and landings by size (2026-10-25)

The operator: impact sounds for *"creature on creature, creature on planeswalker and creature into player"*, *"a bunch
of different sounds"* for the player, and *"progressive sounds for bigger creatures landing"*. `round14-combat.json`
adds eight `g.crash` blows, eight for the new `g.walker-hit` and four creature-flavoured prompts per `g.impact` tier
(round 11's eight per tier were never placed). `round14-landing.json` fills the new `g.landing.<tier>` (power 3–4,
5–6, 7–9, 10+; `landingRole`), the thud after a creature's voice, from a heavy step to the ground shaking.

```sh
P=~/.local/opt/stable-audio/.venv/bin/python
$P scripts/sfx/generate.py --spec scripts/sfx/round14-combat.json --takes 2 --seed 14000
$P scripts/sfx/generate.py --spec scripts/sfx/round14-landing.json --takes 2 --seed 14000
$P scripts/sfx/finish.py --min-seed 14000 --out finished-r14-combat
python3 scripts/sfx/import.py --from ~/.local/share/cardtable-sfx/finished-r14-combat --to <sounds dir> --add
```

## Round 15: a die roll and an in-game coin flip (2026-10-28)

The operator: *"for missing sounds, make sure they show up in the sound picker on the site, then generate a couple
using our local model"*. The die roll (`live/dice.ts`) had no slot; `g.die-roll` plays as each roll is thrown, so
a take is the whole throw: the rattle, a bounce or two and the die settling, cut at 1.6 s (the tumble lands at
1.25 s, then a 260 ms pop). In-game coin flips played the toss's own slot; `g.coin-flip` is theirs now, cut at 2.4 s
(the coin's `FLIP_MS`), and falls back to the toss while it is empty. Literal foley of the real object (round 6's
most-picked style for roles), nothing with a bell. Of 12 die takes, the six whose rattle runs to the landing were
imported (a lone clack and two-hit takes were not); of 8 coin takes, the five over 2 s (the two `v1` prompts gave a
bare ping).

```sh
P=~/.local/opt/stable-audio/.venv/bin/python
$P scripts/sfx/generate.py --spec scripts/sfx/round15-chance.json --takes 2 --seed 15000 --offload model
$P scripts/sfx/finish.py --min-seed 15000 --only g.die-roll,g.coin-flip --out finished-r15-chance
python3 scripts/sfx/import.py --from ~/.local/share/cardtable-sfx/finished-r15-chance-picked --to <sounds dir> --add
```

## Round 16: landings on entryWeight's stages, artifact and colourless voices (2026-10-31)

The operator, 2026-10-30: *"we should get a progressively more intense creature land sound that matches the effect of
the creature landing"* and *"need a different sound for artifact creatures and colorless creatures"*. `LANDING_TIERS`
moved from 3/5/7/10 to entryWeight's stages, 5 (the table shakes), 7 (it cracks), 8 (the cards around it are knocked
away) and 12 (a second ring of them is), and a sound-events test pins the one to the other. Each tier's prompts name
what the picture does at that stage, and `finish.py` cuts and levels them rising (`TIER_CAP`, `TIER_LOUDNESS`).
Round 14's takes for 3/5/7/10 were never placed and stay in the bin under their old folders. The voices are
`g.creature.artifact` and `g.creature.colourless`, short like the Creature voice's grunt they fall back to. The colourless voice's
single-hit prompts came out as blips (12 of 15 under 0.25 s), so it was re-rolled asking for half a second; takes under
0.3 s were not imported (89 of 105).

```sh
P=~/.local/opt/stable-audio/.venv/bin/python
$P scripts/sfx/generate.py --spec scripts/sfx/round16-landing.json --takes 3 --seed 16000 --offload model
$P scripts/sfx/generate.py --spec scripts/sfx/round16-voices.json --takes 3 --seed 16100 --offload model
$P scripts/sfx/generate.py --spec scripts/sfx/round16-voices.json --only g.creature.colourless --takes 3 --seed 16110 --offload model
$P scripts/sfx/finish.py --min-seed 16000 --only g.landing.5,g.landing.7,g.landing.8,g.landing.12,g.creature.artifact,g.creature.colourless --out finished-r16
$P scripts/sfx/finish.py --min-seed 16110 --only g.creature.colourless --out finished-r16b
# finished-r16-picked: both, voices under 0.3 s left out
python3 scripts/sfx/import.py --from ~/.local/share/cardtable-sfx/finished-r16-picked --to <sounds dir> --add
```

## Match music, generated locally (2026-10-17)

The operator: *"we can use local models to generate better stuff … keep the variance high. not everything should
sound the same"*, then *"3 variations for each color"*, compared in `#/sounds` against the track already on the cell.
The model is **ACE-Step 1.5 XL-sft** (4B DiT, 50 steps, CFG 7) planned by its 1.7B LM: code and weights both MIT,
released Jan 2026 (XL April 2026). MusicGen was the alternative (weights CC-BY-NC, 30 s native, older and
duller) and YuE is built for songs with vocals. Runtime, beside Stable Audio, no host mutation:

```sh
git clone https://github.com/ACE-Step/ACE-Step-1.5.git ~/.local/opt/ace-step-1.5
cd ~/.local/opt/ace-step-1.5 && uv sync --python 3.12
uv pip install --python .venv/bin/python pyloudnorm
C=~/.cache/ace-step/checkpoints
.venv/bin/hf download ACE-Step/Ace-Step1.5 --local-dir $C            # VAE, text encoder, 1.7B LM
.venv/bin/hf download ACE-Step/acestep-v15-xl-sft --local-dir $C/acestep-v15-xl-sft
```

A 190 s take renders in about 45 s on the 4090 and peaks around 18.5 GB of VRAM (`--offload` if the GPU is busy).

```sh
export ACESTEP_CHECKPOINTS_DIR=~/.cache/ace-step/checkpoints ACESTEP_DISABLE_TQDM=1
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/music-beds.py --spec scripts/sfx/music-round1.json
~/.local/opt/ace-step-1.5/.venv/bin/python scripts/sfx/music-generate.py --spec scripts/sfx/music-round1.json
~/.local/opt/ace-step-1.5/.venv/bin/python scripts/sfx/music-generate.py --spec scripts/sfx/music-round1-pairs.json --seed 30000
~/.local/opt/ace-step-1.5/.venv/bin/python scripts/sfx/music-finish.py --report finished.json
python3 scripts/sfx/add-track.py <finished wav> --name "W · heraldic fanfare" --credit "<model + prompt>" --to apps/server/data/sounds
```

- `music-round1.json` (monos) and `music-round1-pairs.json` hold the prompts. Each colour owns an instrument family,
  a tempo band, a mode and a production; only one prompt per colour is chiptune. Black has all three of the
  operator's directions (gothic court, noir bargain, crypt and decay). Each pair takes distinct elements from both
  parents. Tempo, key and meter go in ACE-Step's own fields, not in the caption.
- Takes are saved as float with ACE-Step's normalisation off; its VAE decode divides by the peak when it
  overshoots, so a raw take never clips (one sample at 1.0).
- `music-finish.py` cuts each take into a seamless loop body (the builder loops a whole file sample-accurately):
  the loop start and end are the pair of points whose next 6 s sound most alike, snapped to an onset and refined
  on the waveform, with a 0.75 s crossfade at the wrap; then −18 LUFS integrated, turned down (never limited) to
  a −1 dBTP true peak. It writes measurements (tempo, centroid, onset density, band balance, dropouts, seam
  novelty as a percentile of the take's own) and a spectrogram with the seam beside every cut.
- A prompt with a `bed` also gets a cut with a Stable Audio Open ambience 14 dB under it (birdsong, rainforest,
  shore, ocean), tiled seamlessly.
- Audio stays under `~/.local/share/cardtable-sfx/music/`; imports go to the server's sounds dir. Nothing here
  writes `assignments.json`: the operator places picks in `#/sounds`.
- Picking: a take passes if its loop seam is under the 90th percentile of its own novelty, its stereo correlation
  is above −0.15 (round 1 had takes at −0.53: they cancel on a phone), it has under 2.5 s of gaps (everything
  above 150 Hz 20 dB under its median) and its loop ends match at 0.4 or better. 27 of 33 mono takes passed and
  27 of 40 pair takes; a second seed (`--takes 2 --only …`) brought 5 of 9 failures through. Two passing monos
  were dropped by eye on the spectrogram (47 % of the energy under 60 Hz with holes above it; a 236 Hz centroid),
  and one import sits just under the bar (WU · clockwork senate, 0.396). Of the rest, the three per colour that
  differ the most were imported, named `<colour> · <description>`.

## Music review (`#/sounds/music`, 2026-10-17)

The operator: *"post it as a new route under /sounds/ i want to be able to go there, test, then send the results
for review later"*. Each of the 15 match-music slots offers the take its cell plays today (badged) and the Music
takes named `<code> · ` (`musicReviewSlots`, `packages/shared/src/music-review.ts`). Any friend may submit any
number of picks per slot, a keep / maybe / no and a note per take (a slot note before 2026-11-08); an admin's submission also writes `assignments.json` (below), a friend's does not. Reset (pressed twice) starts a blank round in that
browser and writes nothing to the server.

A submission is stored as the submitter's own prefs-api row, app **`cardtable-music-review`** (hadoku_site
IDENTITY_MODEL R12, cardtable#25), and replaces the one before it whole:

```json
{"at":"2026-10-18T23:59:00.000Z","slots":{"music.match.W|play":{"picks":["music-w-tavern-jig/take-1.ogg"],"ratings":{"music-dawnlight-sanctum/take-1.ogg":"no"},"notes":{"music-dawnlight-sanctum/take-1.ogg":"too bright"}}}}
```

Whose it is is the row's userId; no name is kept. A slot left out was not reviewed; no picks with ratings or notes
is a slot reviewed without a choice. A row written before 2026-11-08 holds one `note` per slot; it reads back on
the one take that slot rated or picked (`liftSlotNote`), and is dropped when it spoke of several or none. A viewer's row is their current answer
(`GET /api/sounds/music-review/mine`). An admin's submission goes live when it is stored: each reviewed slot's cell,
`music.match.<code>|play`, keeps what it holds, gains the picks and loses every take rated no (`applyMusicReview`;
the operator, 2026-11-09: *"submit should handle that already"*). A friend's changes no cell. There is no route that lists every row (the operator removed it,
2026-12-04): a friend's review is their own `GET /api/sounds/music-review/mine`, or their prefs row itself;
put what the operator agrees with in its cell with the admin `PUT /api/sounds/assignments/<cell>` (the
builder does the same). A cell
holding several takes lets each player choose among them by name in sound settings; until they do, one plays at
random.

### Round 2: ambience first (2026-10-18)

The operator on round 1: *"tavern had too much music, not enough ambiance"*, *"grotto had too much repetitive
snare"*, *"tidewatch had too much repetitive water"*; for green *"more normal forest ambiance with forest creature
sounds"*, for WU *"an echo-y council hall with background chatter or maybe choir humming … something german
christian like"*. `music-round2.json` holds both kinds of layer, and `music-soundscape.py` assembles them:

```sh
export ACESTEP_CHECKPOINTS_DIR=~/.cache/ace-step/checkpoints ACESTEP_DISABLE_TQDM=1
~/.local/opt/ace-step-1.5/.venv/bin/python scripts/sfx/music-generate.py --spec scripts/sfx/music-round2.json --seed 50000 --offload --model acestep-v15-sft --lm none
~/.local/opt/ace-step-1.5/.venv/bin/python scripts/sfx/music-finish.py --only wu-hum,wu-organ,wu-softorgan,g-flute-
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/music-soundscape.py --spec scripts/sfx/music-round2.json
```

- Beds are chains of different 47 s renders, overlapped and wrapped onto the loop, so nothing repeats inside one
  loop (240 s for pure ambience, the music's length when there is music). Events (bird phrases, an owl, a door in a
  hall, a distant bell) land at random intervals, in random variants, levels and pans.
- Stable Audio renders vary wildly: one bed prompt's renders spanned −40 to −15 LUFS, and a rustle peaked 28 dB over
  its loudness. Each bed render is levelled on its own, every layer is peak-capped (beds 18 dB, events 14 dB over
  their level) and high-passed at 70 Hz (the first forest had 67 % of its energy under 60 Hz). Before those three
  fixes the dusk forest came out at −35 LUFS.
- The music layers rendered while the GPU was shared with a game: XL plus the 1.7B LM ran out of memory, so they
  are the 2B sft DiT with no LM (`--lm none`, about 5 GB). The humming choir is `"instrumental": false` with
  structure tags as its only lyrics.

### Round 3: a normal and a 16-bit track per slot (2026-10-18)

The operator: *"eventually i want to have 2 tracks for every slot. one 'normal' and one 16-bit."* `music-round3.json`
gives every prompt a `lane` and names it `"<CODE> · 16-bit <description>"` or `"<CODE> · <description>"`, so the
review page can group both lanes per slot. **Retired:** the two lanes are not a requirement (the operator, 2026-11-09: *"16-bit tracks are not a
requirement anymore. we're just trying to generate good music"*); a slot holds whatever good tracks it has. The 16-bit prompts each name a console palette (SNES SPC700 samples or
Mega Drive YM2612 FM) and, where the colour allows, ask for no drums or for varied fills instead of a steady snare
(round 1's grotto). The normal prompts follow the reviewers' style references (Frutiger Aero, riff-driven heavy
metal, psychedelic swamp blues, string-fusion djent) as directions only. The G, W and U normal takes are
soundscapes: `music-soundscape.py` lays forest, tavern, market or water beds and scattered events under the music.

```sh
export ACESTEP_CHECKPOINTS_DIR=~/.cache/ace-step/checkpoints ACESTEP_DISABLE_TQDM=1
~/.local/opt/ace-step-1.5/.venv/bin/python scripts/sfx/music-generate.py --spec scripts/sfx/music-round3.json --seed 60000 [--only w-r3,u-r3] [--takes 5]
~/.local/opt/ace-step-1.5/.venv/bin/python scripts/sfx/music-finish.py --only w-r3,u-r3
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/music-soundscape.py --spec scripts/sfx/music-round3.json --seed 61000
```

- **Stereo phase was the main failure.** ACE-Step pans some instruments out of phase between 150 Hz and 8 kHz
  (band correlations down to −0.75). That is not a polarity flip, so it cannot be repaired, and in mono those
  instruments disappear. Sparse acoustic prompts (lute, harp, chiptune lute) failed most often; dense metal and FM
  takes seldom did. `--takes 5` adds seeds 3–5 without re-rendering 1–2.
- **Never run Stable Audio beside the XL model and its LM.** XL with the LM holds about 18 GB; Stable Audio's
  3 GB made ACE-Step's own VRAM pre-flight refuse takes, and then made model loading fail. `music-generate.py` now
  waits and retries on a pre-flight refusal as it does on out-of-memory (which also covers a game starting
  mid-batch), but run soundscapes between ACE-Step batches, not during them.

### Round 4: battle in costume, and a place you are in (2026-10-22)

The operator's round-3 review (24 keep, 28 maybe, 52 no on their own line) retired every take they voted no;
their vote beats the other reviewers'. *"in a lot of cases the problem was that the music was too repetitive or
had some jarring sounds that were ugly"*; the maybes were *"generally okay but not interesting enough"*. The keeps
are two kinds, and `music-round4.json` writes only those:

- **Battle in costume**: one distinctive non-battle genre played as a fight, with a named duel. *"hellfire tango
  and aero djent felt like battle music which made them fun"*; mad lab swing, gothic waltz and cathedral of blades
  are the same shape. Plain battle (hard rock, heavy riff boost) was maybe; stacked heroics (power metal, violin
  metalcore, string djent) were no.
- **A place you are in**: *"council hall was very immersive"*. Council hall, organ chorale and humming chorale
  shared one murmuring stone-hall bed; council hall's music was written as heard from the far end of the hall and
  sat 7 dB under the bed, the other two sat 8–10 dB over it and were no. Round 4's place prompts are written that
  way and laid 6 dB under their beds.
- The 16-bit lane kept 1 take of 31, the sparse abyssal sewer; every bright FM or square lead was no. Three pilots
  try the sewer's recipe before the other slots get it.
- No and maybe takes carried about twice the keeps' 2–6 kHz share, and keeps had a lower centroid (median 510 Hz
  against 740–830). Captions ask for a warm, soft-topped mix.
- Every round-3 prompt shared one five-tag structure with the main theme twice. Round 4 renders 260 s through-
  composed structures with a quiet breakdown. Their loop ends match less well (0.29 on the first take, under round
  1's 0.4 bar) because nothing repeats; the seam percentile is the test that still applies.

```sh
export ACESTEP_CHECKPOINTS_DIR=~/.cache/ace-step/checkpoints ACESTEP_DISABLE_TQDM=1
~/.local/opt/ace-step-1.5/.venv/bin/python scripts/sfx/music-generate.py --spec scripts/sfx/music-round4.json --seed 70000
~/.local/opt/ace-step-1.5/.venv/bin/python scripts/sfx/music-finish.py --only rw-r4,rg-r4,w-r4,r-r4,g-r4
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/music-soundscape.py --spec scripts/sfx/music-round4.json --seed 71000
```

**The operator's round-4 review (2026-11-09, 5 of 9 rated).** Round 3's per-take ratings did not survive the move
to prefs-api rows (a6d714808 kept no copy of `music-reviews.jsonl`); what round 3 taught is the prose above, and
its survivors are the takes still listed.

| take | verdict | the operator |
| --- | --- | --- |
| W · 16-bit dawn cloister | keep, picked | *"pretty good, lets take it."* |
| RW · brass war band | maybe | *"it's pretty good, but a bit too intense. too much noise."* |
| RG · wild showdown | no | *"ugly"* |
| R · 16-bit magma vault | no | *"boring"* |
| G · 16-bit mossy hollow | no | *"not impressive. kinda boring."* |

Unrated: RW drumline assault and war camp at dawn, RG stampede batucada and beast lair. The 16-bit pilots went 1
of 3: the sewer's sparse recipe holds for a calm place (a cloister) and bores in a slot that wants drive (red) or
already has a better place (green). RW's brass was close but dense, the round-3 "too much noise" again.

### Round 5: good music only, two or more per slot (2026-11-09)

The operator: *"i need at least 2 tracks for each combo. can you come up with some new unique tracks?"*, and *"16-bit
tracks are not a requirement anymore. we're just trying to generate good music."* `music-round5.json` gives every
slot holding fewer than two live tracks three new ideas (RG, empty, four) and the slots at two one more each: 37
prompts, all of round 3's two kinds that kept, none repeating an earlier round's genre. Fights ask for a warm,
soft-topped mix and run through-composed with a breakdown; places are written as heard from far off and sit 6 dB
under their beds.

- 74 takes (2 per prompt). Both takes of spider's duel and arcane library failed the stereo test (−0.35 to −0.55,
  sparse acoustic again) and steppe horde had one weak pass; seeds 3–4 (`--takes 4 --only …`) gave each a clean take.
- Each prompt's `pick` is the take imported: phase and seam first, then the warmer one (lower centroid and 2–6 kHz
  share) where both passed. The bright takes of mossy cave, redwood, temple, arena and warehouse were dropped.
- Two soundscapes came out hissy against the keeps (woodland flute, a keep, has 17 % of its energy up high; meadow had
  48 %, storm workshop 40 %: insects, a waterfall, rain and tesla crackle). Their beds were rewritten muffled and
  lower and rebuilt (20 % and 15 %).
- All 37 are imported into the live catalogue; none is in a cell until the operator picks it.

```sh
export ACESTEP_CHECKPOINTS_DIR=~/.cache/ace-step/checkpoints ACESTEP_DISABLE_TQDM=1
~/.local/opt/ace-step-1.5/.venv/bin/python scripts/sfx/music-generate.py --spec scripts/sfx/music-round5.json --seed 80000
~/.local/opt/ace-step-1.5/.venv/bin/python scripts/sfx/music-generate.py --spec scripts/sfx/music-round5.json --seed 80000 --takes 4 --only bg-r5-spider,u-r5-library,rg-r5-steppe
~/.local/opt/ace-step-1.5/.venv/bin/python scripts/sfx/music-finish.py --only <every round-5 id>
~/.local/opt/stable-audio/.venv/bin/python scripts/sfx/music-soundscape.py --spec scripts/sfx/music-round5.json --seed 81000
```
