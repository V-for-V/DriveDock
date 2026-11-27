# Genera build/icon.png (1024x1024) in stile icone macOS, con supersampling 2x.
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageChops
import math

K = 2
S = 1024 * K

def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))

def squircle(size, box, n=5.0):
    """Maschera superellisse (forma delle icone macOS)."""
    m = Image.new('L', (size, size), 0)
    x0, y0, x1, y1 = box
    cx, cy, rx, ry = (x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2
    pts = []
    for i in range(720):
        t = 2 * math.pi * i / 720
        c, s = math.cos(t), math.sin(t)
        pts.append((cx + rx * math.copysign(abs(c) ** (2 / n), c), cy + ry * math.copysign(abs(s) ** (2 / n), s)))
    ImageDraw.Draw(m).polygon(pts, fill=255)
    return m

def vgradient(size, top, bottom, box=None):
    g = Image.new('RGBA', size)
    d = ImageDraw.Draw(g)
    h = size[1]
    for y in range(h):
        d.line([(0, y), (size[0], y)], fill=lerp(top, bottom, y / max(1, h - 1)))
    return g

img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
M = 100 * K
body = (M, M, S - M, S - M)
mask = squircle(S, body)

# Ombra esterna
sh = Image.new('RGBA', (S, S), (0, 0, 0, 0))
sh.putalpha(mask.point(lambda v: v * 0.45))
sh = sh.filter(ImageFilter.GaussianBlur(22 * K))
img.alpha_composite(sh, (0, 14 * K))

# Corpo: gradiente diagonale indaco -> blu -> teal
bg = Image.new('RGBA', (S, S))
px = bg.load()
stops = [(0.0, (90, 170, 255)), (0.55, (52, 120, 246)), (1.0, (88, 72, 220))]
for y in range(0, S, 2):
    for x in range(0, S, 2):
        t = min(1, max(0, (x * 0.35 + y * 0.65) / S))
        for i in range(len(stops) - 1):
            if stops[i][0] <= t <= stops[i + 1][0]:
                c = lerp(stops[i][1], stops[i + 1][1], (t - stops[i][0]) / (stops[i + 1][0] - stops[i][0]))
                break
        c = c + (255,)
        px[x, y] = c; px[x + 1, y] = c; px[x, y + 1] = c; px[x + 1, y + 1] = c
layer = Image.new('RGBA', (S, S), (0, 0, 0, 0))
layer.paste(bg, (0, 0), mask)

# Riflesso morbido in alto
gloss = Image.new('L', (S, S), 0)
ImageDraw.Draw(gloss).ellipse([-S * 0.3, -S * 0.9, S * 1.3, S * 0.45], fill=38)
gloss = gloss.filter(ImageFilter.GaussianBlur(140 * K))
gloss = ImageChops.multiply(gloss, mask)
layer.alpha_composite(Image.merge('RGBA', [Image.new('L', (S, S), 255)] * 3 + [gloss]))
img.alpha_composite(layer)

# Nuvola bianca sopra un disco
# disco
dsh = Image.new('RGBA', (S, S), (0, 0, 0, 0))
ImageDraw.Draw(dsh).rounded_rectangle([230 * K, 640 * K, 794 * K, 790 * K], 46 * K, fill=(10, 20, 60, 150))
img.alpha_composite(dsh.filter(ImageFilter.GaussianBlur(24 * K)))
dm = Image.new('L', (S, S), 0)
ImageDraw.Draw(dm).rounded_rectangle([230 * K, 620 * K, 794 * K, 770 * K], 46 * K, fill=255)
dl = Image.new('RGBA', (S, S), (0, 0, 0, 0))
dl.paste(vgradient((S, S), (238, 240, 246, 255), (176, 182, 196, 255)), (0, 0), dm)
dd = ImageDraw.Draw(dl)
dd.rounded_rectangle([290 * K, 684 * K, 400 * K, 706 * K], 11 * K, fill=(120, 126, 140, 255))
led = Image.new('RGBA', (S, S), (0, 0, 0, 0))
ImageDraw.Draw(led).ellipse([700 * K, 676 * K, 734 * K, 710 * K], fill=(60, 220, 120, 255))
img.alpha_composite(dl)
img.alpha_composite(led.filter(ImageFilter.GaussianBlur(10 * K)))
img.alpha_composite(led)
# nuvola
cm = Image.new('L', (S, S), 0)
cd = ImageDraw.Draw(cm)
cd.ellipse([230 * K, 330 * K, 470 * K, 570 * K], fill=255)
cd.ellipse([360 * K, 220 * K, 660 * K, 520 * K], fill=255)
cd.ellipse([560 * K, 340 * K, 790 * K, 570 * K], fill=255)
cd.rectangle([350 * K, 420 * K, 680 * K, 570 * K], fill=255)
csh = Image.new('RGBA', (S, S), (0, 0, 0, 0))
csh.putalpha(cm.point(lambda v: int(v * 0.45)))
img.alpha_composite(csh.filter(ImageFilter.GaussianBlur(24 * K)), (0, 14 * K))
cl = Image.new('RGBA', (S, S), (0, 0, 0, 0))
cl.paste(vgradient((S, S), (255, 255, 255, 255), (222, 232, 250, 255)), (0, 0), cm)
img.alpha_composite(cl)
# freccia di collegamento
ar = Image.new('RGBA', (S, S), (0, 0, 0, 0))
ad = ImageDraw.Draw(ar)
col = (52, 120, 246, 255)
lw = 34 * K
ad.line([(512 * K, 330 * K), (512 * K, 500 * K)], fill=col, width=lw)
ad.line([(452 * K, 445 * K), (512 * K, 505 * K), (572 * K, 445 * K)], fill=col, width=lw, joint='curve')
for p in [(512 * K, 330 * K), (452 * K, 445 * K), (572 * K, 445 * K), (512 * K, 505 * K)]:
    ad.ellipse([p[0] - lw / 2, p[1] - lw / 2, p[0] + lw / 2, p[1] + lw / 2], fill=col)
img.alpha_composite(ar)
img = img.resize((1024, 1024), Image.LANCZOS)
img.save('build/icon.png')
print('ok')
