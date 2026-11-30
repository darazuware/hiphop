# meta.titleStyle="tight": Inter Black Italic・全部大文字・字間詰め・2行を同じ幅に揃えた透過タイトル層
import sys, json
from PIL import Image, ImageDraw, ImageFont
d = json.load(sys.stdin)
TRACK, WIDTH, MAX_H, GAP = -0.06, 940, 160, 6
f = ImageFont.truetype(d["font"], 240)
def line(text, color):
    im = Image.new("RGBA", (int(f.getlength(text)) + 480, 480), (0, 0, 0, 0))
    dr, x = ImageDraw.Draw(im), 120
    for ch in text.upper():
        dr.text((x, 80), ch, font=f, fill=color)
        x += f.getlength(ch) + TRACK * 240
    im = im.crop(im.getbbox())
    k = min(WIDTH / im.width, MAX_H / im.height)
    return im.resize((round(im.width * k), round(im.height * k)), Image.LANCZOS)
rows = [line(t, c) for t, c in zip((d["brand"], d["sub"]), map(tuple, d["colors"])) if t]
out = Image.new("RGBA", (d["W"], d["H"]), (0, 0, 0, 0))
y = d["bottom"] - sum(r.height for r in rows) - GAP * (len(rows) - 1)
for r in rows:
    out.alpha_composite(r, ((d["W"] - r.width) // 2, y))
    y += r.height + GAP
out.save(d["out"])
