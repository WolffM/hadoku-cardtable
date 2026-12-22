#!/usr/bin/env python3
"""Frame each picture of a token nobody printed as a 488x680 token face of our own.

    python3 scripts/art/frame-tokens.py <incoming dir> <out dir> --forge-res <forge/forge-gui/res>

A picture is `<incoming>/<script>.png|jpg|jpeg|webp`, named by its tokenscript (`banana.png`). Each
becomes `<out>/<script>.jpg`: the picture in the art window, the token's name, its type line, its
rules text and its power/toughness, on a panel tinted by its colours. The name, type line and P/T
come from `games/magic/server/src/play/token-index.json`; the colours and rules text from the
tokenscript itself under `--forge-res`. The frame is our own drawing, never a card frame of WotC's.

`cli/token-art.ts` uploads what this writes (`scripts/art/token-art.sh` runs both). Needs Pillow,
and Noto Serif for the rules text (`/usr/share/fonts/truetype/noto`, or `--text-font`).
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont, ImageOps

ROOT = Path(__file__).resolve().parents[2]
TOKEN_INDEX = ROOT / 'games/magic/server/src/play/token-index.json'
TITLE_FONT = ROOT / 'games/magic/server/assets/fonts/Cinzel.ttf'
MANA_CSS = ROOT / 'games/magic/ui/src/symbols/mana.css'
MANA_FONT = ROOT / 'games/magic/ui/src/symbols/fonts/mana.woff2'
NOTO = Path('/usr/share/fonts/truetype/noto')

W, H = 488, 680
BORDER = 16
ART = (34, 76, 454, 352)
PICTURES = ('.png', '.jpg', '.jpeg', '.webp')

# The panel's tint by Forge's colour words; two or more colours, or `all`, are gold.
TINT = {
    'white': (233, 226, 200),
    'blue': (120, 162, 206),
    'black': (122, 114, 116),
    'red': (214, 128, 96),
    'green': (122, 160, 104),
    'colorless': (178, 180, 184),
}
GOLD = (216, 186, 104)
INK = (20, 18, 16)

# A cost symbol's disc, as the app's own `.ms-cost` pips colour it (`mana.css`).
PIP = {'w': (240, 242, 192), 'u': (181, 205, 227), 'b': (172, 162, 154), 'r': (219, 134, 100), 'g': (147, 180, 131)}
PIP_PLAIN = (190, 185, 178)
# `{T}` and the rest by the Mana font's class names, where the symbol's letter is not the class.
SYMBOL_CLASS = {'t': 'tap', 'q': 'untap', 'e': 'energy'}
SYMBOL = re.compile(r'\{([^}]+)\}')


def mana_glyphs() -> dict[str, str]:
    """The Mana font's glyph for each of its classes (`ms-tap` → U+E61A), read off the stylesheet the app ships."""
    css = MANA_CSS.read_text(encoding='utf-8')
    return {name: chr(int(code, 16)) for name, code in re.findall(r'\.ms-([a-z0-9-]+)::before\s*\{\s*content:\s*"\\([0-9a-f]+)"', css)}


def token_index() -> dict[str, list[str]]:
    return json.loads(TOKEN_INDEX.read_text(encoding='utf-8'))['tokens']


def script_fields(forge_res: Path, key: str) -> tuple[list[str], str]:
    """The token's colours and rules text, off its own tokenscript."""
    path = forge_res / 'tokenscripts' / f'{key}.txt'
    colors: list[str] = ['colorless']
    oracle = ''
    for line in path.read_text(encoding='utf-8').splitlines():
        if line.startswith('Colors:'):
            colors = [c.strip().lower() for c in line.split(':', 1)[1].split(',') if c.strip()]
        elif line.startswith('Oracle:'):
            oracle = line.split(':', 1)[1].replace('\\n', '\n').strip()
    return colors, oracle


def tint_of(colors: list[str]) -> tuple[int, int, int]:
    if len(colors) != 1 or colors[0] not in TINT:
        return GOLD
    return TINT[colors[0]]


def shade(rgb: tuple[int, int, int], f: float) -> tuple[int, int, int]:
    return tuple(max(0, min(255, round(c * f))) for c in rgb)  # type: ignore[return-value]


def fit_font(path: Path, text: str, size: int, width: int, draw: ImageDraw.ImageDraw, floor: int = 12) -> ImageFont.FreeTypeFont:
    """The largest size up to `size` at which `text` fits `width`."""
    while size > floor:
        font = ImageFont.truetype(str(path), size)
        if draw.textlength(text, font=font) <= width:
            return font
        size -= 1
    return ImageFont.truetype(str(path), floor)


def pieces(text: str) -> list[list[str]]:
    """Each paragraph of `text` as its words, a `{X}` symbol a word of its own (`{T},` stays one, with its comma)."""
    return [[w for w in SYMBOL.sub(lambda m: f' {m.group(0)}', para).split(' ') if w] for para in text.split('\n')]


class Rules:
    """Rules text in one size: words in the text face, `{X}` as a cost disc in the Mana font."""

    def __init__(self, text_font: Path, size: int, glyphs: dict[str, str]):
        self.font = ImageFont.truetype(str(text_font), size)
        self.mana = ImageFont.truetype(str(MANA_FONT), round(size * 0.85))
        self.size = size
        self.glyphs = glyphs
        self.space = size * 0.3

    def symbol(self, word: str) -> tuple[str, str] | None:
        """`{T},` → ('t', ','): the symbol and what follows it, if `word` is one the font draws."""
        m = SYMBOL.match(word)
        if m is None:
            return None
        sym = m.group(1).lower()
        return (sym, word[m.end():]) if SYMBOL_CLASS.get(sym, sym) in self.glyphs else None

    def width(self, word: str, draw: ImageDraw.ImageDraw) -> float:
        sym = self.symbol(word)
        if sym is None:
            return draw.textlength(word, font=self.font)
        return self.size * 1.2 + (draw.textlength(sym[1], font=self.font) if sym[1] else 0)

    def lines(self, text: str, width: int, draw: ImageDraw.ImageDraw) -> list[list[str]]:
        out: list[list[str]] = []
        for para in pieces(text):
            line: list[str] = []
            used = 0.0
            for word in para:
                w = self.width(word, draw)
                if line and used + self.space + w > width:
                    out.append(line)
                    line, used = [], 0.0
                used += (self.space if line else 0) + w
                line.append(word)
            out.append(line)
        return out

    def draw_line(self, draw: ImageDraw.ImageDraw, x: float, y: float, line: list[str]) -> None:
        mid = y + self.size * 0.62
        for word in line:
            sym = self.symbol(word)
            if sym is None:
                draw.text((x, y), word, font=self.font, fill=INK)
            else:
                d = self.size * 1.12
                draw.ellipse((x, mid - d / 2, x + d, mid + d / 2), fill=PIP.get(sym[0], PIP_PLAIN))
                draw.text((x + d / 2, mid), self.glyphs[SYMBOL_CLASS.get(sym[0], sym[0])], font=self.mana, fill=INK, anchor='mm')
                if sym[1]:
                    draw.text((x + self.size * 1.2, y), sym[1], font=self.font, fill=INK)
            x += self.width(word, draw) + self.space


def frame(picture: Path, name: str, type_line: str, pt: str | None, colors: list[str], oracle: str, text_font: Path, glyphs: dict[str, str]) -> Image.Image:
    tint = tint_of(colors)
    card = Image.new('RGB', (W, H), (0, 0, 0))
    draw = ImageDraw.Draw(card)
    draw.rounded_rectangle((BORDER, BORDER, W - BORDER, H - BORDER), radius=14, fill=tint)

    bar = shade(tint, 1.12)
    edge = shade(tint, 0.55)
    # Name bar.
    draw.rounded_rectangle((28, 28, W - 28, 70), radius=10, fill=bar, outline=edge, width=2)
    title = fit_font(TITLE_FONT, name, 26, W - 80, draw)
    draw.text((40, 49), name, font=title, fill=INK, anchor='lm')

    # Art window: the picture scaled to cover it, centred.
    box_w, box_h = ART[2] - ART[0], ART[3] - ART[1]
    art = ImageOps.fit(Image.open(picture).convert('RGB'), (box_w, box_h), method=Image.Resampling.LANCZOS)
    card.paste(art, (ART[0], ART[1]))
    draw.rectangle((ART[0] - 2, ART[1] - 2, ART[2] + 1, ART[3] + 1), outline=edge, width=3)

    # Type line.
    shown_type = type_line.removeprefix('Token ').strip()
    draw.rounded_rectangle((28, 360, W - 28, 398), radius=10, fill=bar, outline=edge, width=2)
    type_font = fit_font(text_font.with_name('NotoSerif-Bold.ttf'), f'Token {shown_type}', 18, W - 80, draw)
    draw.text((40, 379), f'Token {shown_type}', font=type_font, fill=INK, anchor='lm')

    # Rules text.
    text_box = (40, 406, W - 40, 610)
    draw.rectangle((34, 404, W - 34, 614), fill=shade(tint, 1.22), outline=edge, width=2)
    if oracle:
        for size in range(19, 11, -1):
            rules = Rules(text_font, size, glyphs)
            lines = rules.lines(oracle, text_box[2] - text_box[0], draw)
            step = round(size * 1.3)
            if step * len(lines) <= text_box[3] - text_box[1] - 8:
                break
        y = text_box[1] + 8
        for line in lines:
            rules.draw_line(draw, text_box[0], y, line)
            y += step

    # Power and toughness.
    if pt:
        pt_font = ImageFont.truetype(str(TITLE_FONT), 26)
        draw.rounded_rectangle((W - 130, 600, W - 30, 648), radius=10, fill=bar, outline=edge, width=2)
        draw.text((W - 80, 624), pt, font=pt_font, fill=INK, anchor='mm')
    return card


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('incoming', type=Path)
    parser.add_argument('out', type=Path)
    parser.add_argument('--forge-res', type=Path, required=True)
    parser.add_argument('--text-font', type=Path, default=NOTO / 'NotoSerif-Regular.ttf')
    args = parser.parse_args()

    if not args.text_font.exists():
        print(f'frame-tokens: no rules-text font at {args.text_font}; pass --text-font', file=sys.stderr)
        return 2
    index = token_index()
    glyphs = mana_glyphs()
    args.out.mkdir(parents=True, exist_ok=True)
    framed = skipped = 0
    for picture in sorted(p for p in args.incoming.iterdir() if p.suffix.lower() in PICTURES):
        key = picture.stem
        if key not in index:
            print(f'frame-tokens: {picture.name}: no tokenscript named {key} in token-index.json; skipped', file=sys.stderr)
            skipped += 1
            continue
        name, type_line, *rest = index[key]
        colors, oracle = script_fields(args.forge_res, key)
        frame(picture, name, type_line, rest[0] if rest else None, colors, oracle, args.text_font, glyphs).save(args.out / f'{key}.jpg', 'JPEG', quality=90)
        framed += 1
    print(f'frame-tokens: framed {framed}, skipped {skipped}, into {args.out}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
