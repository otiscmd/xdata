"""生成 xdata 的全部图标（SVG 定义在本文件内，用 rsvg-convert 导出 PNG）。

用法：python3 scripts/make-icons.py [输出目录，默认 icons]
"""
import subprocess
import sys
from pathlib import Path

INK = "#0f1419"
BLUE = "#1d9bf0"

APP = f"""<rect x="4" y="4" width="120" height="120" rx="30" fill="{INK}"/>
<rect x="28" y="68" width="18" height="32" rx="6" fill="#ffffff"/>
<rect x="55" y="48" width="18" height="52" rx="6" fill="#8ecdf8"/>
<rect x="82" y="28" width="18" height="72" rx="6" fill="{BLUE}"/>"""

S = f'fill="none" stroke="{INK}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"'


def face(color, body):
    return f'<circle cx="64" cy="66" r="50" fill="{color}"/>{body}'


def eyes(y=58, r=6):
    return f'<circle cx="46" cy="{y}" r="{r}" fill="{INK}"/><circle cx="82" cy="{y}" r="{r}" fill="{INK}"/>'


MOODS = {
    "shock": face("#8ecdf8", eyes() + f'<path d="M50 92q14-14 28 0" {S}/><path d="M34 70v22M94 70v22" stroke="{BLUE}" stroke-width="8" stroke-linecap="round"/>'),
    "flex": face("#ffd166", f'<path d="M28 50h72l-6 18H74l-8-10h-4l-8 10H34z" fill="{INK}"/><path d="M48 86q18 12 32-4" {S}/>'),
    "humble": face("#ffc8a2", f'<path d="M38 58q8 8 16 0M74 58q8 8 16 0M52 82q12 8 24 0" {S}/><circle cx="36" cy="76" r="7" fill="#ff8f8f"/><circle cx="92" cy="76" r="7" fill="#ff8f8f"/>'),
    "milestone": '<path d="M36 18v94M22 112h30" fill="none" stroke="#8899a6" stroke-width="7" stroke-linecap="round"/><path d="M39 22h62l-16 21 16 21H39z" fill="#2ec4a0"/>',
    "omg": face("#c8b6ff", eyes(54, 8) + f'<ellipse cx="64" cy="88" rx="11" ry="15" fill="{INK}"/>'),
    "mindblown": face("#ff9f7a", eyes(70) + f'<path d="M54 92h20" {S}/><path d="M64 44V8M42 44 28 16M86 44l14-28" fill="none" stroke="#ffd166" stroke-width="9" stroke-linecap="round"/>'),
    "speechless": face("#d5dde3", f'<path d="M38 58h16M74 58h16M48 86h32" {S}/>'),
    "hype": '<path d="M70 8 28 72h28l-8 48 52-70H70z" fill="#ffb020" stroke="#0f1419" stroke-width="5" stroke-linejoin="round"/>',
}


def card(color, body):
    return f'<rect x="12" y="12" width="104" height="104" rx="26" fill="{color}"/>{body}'


W = 'fill="none" stroke="#ffffff" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"'
TPLS = {
    "contrarian": card("#f4645f", f'<path d="M34 50h52L72 36M94 78H42l14 14" {W}/>'),
    "checklist": card(BLUE, f'<path d="m32 46 7 7 12-13M66 48h30M32 82l7 7 12-13M66 84h30" {W}/>'),
    "quote": card("#12a67c", '<path d="M34 44h24v24c0 12-8 19-20 20v-9c6-1 9-5 9-11H34zM70 44h24v24c0 12-8 19-20 20v-9c6-1 9-5 9-11H70z" fill="#ffffff"/>'),
    "story": card("#8b6cf0", f'<path d="M64 42c-9-7-20-8-32-6v48c12-2 23-1 32 6 9-7 20-8 32-6V36c-12-2-23-1-32 6zM64 42v48" {W}/>'),
}


def export(body, path, size):
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">{body}</svg>'
    subprocess.run(["rsvg-convert", "-w", str(size), "-h", str(size), "-o", str(path)], input=svg.encode(), check=True)


def main(out_dir):
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    for size in (16, 32, 48, 128, 512):
        export(APP, out / f"icon{size}.png", size)
    for name, body in MOODS.items():
        export(body, out / f"mood-{name}.png", 128)
    for name, body in TPLS.items():
        export(body, out / f"tpl-{name}.png", 128)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "icons")
