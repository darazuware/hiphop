import sys, json
from PIL import ImageFont
d = json.load(sys.stdin)
f = ImageFont.truetype(d["font"], d["size"])
out = []
for t in d["texts"]:
    lines, cur = 1, ""
    for w in t.split(" "):
        n = (cur + " " + w).strip()
        if cur and f.getlength(n) > d["width"]:
            lines += 1; cur = w
        else:
            cur = n
    out.append(lines)
print(json.dumps(out))
