"""Rewrite each era's `decks` list in games/magic/packages/deck/src/library/catalog.ts from its
selection file, as the file names in the selection's order; `powerSummer` derives every id from
them. The selection is the source of truth (README.md: "re-selecting is a data edit there and a
re-run of select_decks.py"); this keeps the catalog from being a second, hand-typed copy of it.
Run after select_decks.py and before build-library.ts, which refuses a deck file the catalog does
not list.

  python3 tools/catalog_sync.py          # from docs/planning/deck-selection
"""
import json, os, re, sys, unicodedata
sys.path.insert(0, os.path.dirname(__file__))
from eras import selection_path

CATALOG = os.path.join(os.path.dirname(__file__), '..', '..', '..', '..', 'games', 'magic', 'packages', 'deck', 'src', 'library', 'catalog.ts')
FAMILY = {'standard': 'ST', 'modern': 'MO', 'legacy': 'LE', 'vintage': 'VI'}
# One era as `LIBRARY` holds it: `  powerSummer('<family>', <year>, {` … `  }),`.
BLOCK = re.compile(r"^  powerSummer\('(" + '|'.join(FAMILY) + r")', (\d{4}), \{\n((?:(?!\n  \}\),)[\s\S])*)\n  \}\),", re.M)


def slug(s):
    """`slugifyForLibrary` in catalog.ts, the same steps."""
    s = ''.join(c for c in unicodedata.normalize('NFKD', s) if not unicodedata.combining(c))
    return re.sub(r'^-+|-+$', '', re.sub(r'[^a-z0-9]+', '-', s.lower()))


def rank_prefix(rank):
    """`rankPrefix` in build-library.ts: a finish's leading number, or the finish itself
    slugged when mtgtop8 gives words (`Day 1 undefeated`) or nothing (`unranked`)."""
    m = re.match(r'\d+', rank or '')
    return str(int(m.group(0))) if m else (slug(rank) or 'unranked')


def file_name(d):
    """`fileNameFor` in build-library.ts."""
    return f"{rank_prefix(d['rank'])}-{slug(d['player'])}-{slug(d['archetype'])}.dck"


def sync(src):
    def one(m):
        fam, year = m.group(1), int(m.group(2))
        sel = json.load(open(selection_path(FAMILY[fam], year)))
        decks = ''.join(f'      "{file_name(d)}",\n' for d in sel['chosen'])
        body, k = re.subn(r'    decks: \[\n.*?    \],', lambda _: f'    decks: [\n{decks}    ],', m.group(3), flags=re.S)
        assert k == 1, f'{fam} {year}: no decks list'
        return m.group(0)[:m.start(3) - m.start(0)] + body + '\n  }),'
    return BLOCK.subn(one, src)


if __name__ == '__main__':
    src = open(CATALOG).read()
    out, k = sync(src)
    open(CATALOG, 'w').write(out)
    print(k, 'eras synced')
