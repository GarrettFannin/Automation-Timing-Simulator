"""Draws the app icon (the TOASE logo "O" on a white tile) at each Windows icon size and writes icon.ico / icon.png.
Run from the repository root: python build/make_icon.py   (needs: pip install cairocffi pillow)"""
import cairocffi as cairo, math, io
from PIL import Image

def emblem(c):
    """Logo 'O': gray outer swoosh, dark inner swoosh, red sphere. Unit size: radius 1 around (0,0)."""
    # outer swoosh: thick at lower left, thin at top right, open on the right
    c.save()
    a0, a1 = math.radians(-38), math.radians(22)
    c.move_to(0, 0); c.arc(0, 0, 3, a1, a0 + 2 * math.pi); c.close_path(); c.clip()
    c.set_fill_rule(cairo.FILL_RULE_EVEN_ODD)
    c.arc(0, 0, 1.0, 0, 2 * math.pi); c.new_sub_path(); c.arc(0.13, -0.09, 0.84, 0, 2 * math.pi)
    g = cairo.LinearGradient(-0.8, -0.9, 0.6, 1.0)
    g.add_color_stop_rgb(0, 0.62, 0.62, 0.63); g.add_color_stop_rgb(0.55, 0.42, 0.42, 0.43); g.add_color_stop_rgb(1, 0.20, 0.20, 0.21)
    c.set_source(g); c.fill(); c.restore()
    # inner swoosh: thick at top right, thin at lower left
    c.save()
    a0, a1 = math.radians(150), math.radians(200)
    c.move_to(0, 0); c.arc(0, 0, 3, a1, a0 + 2 * math.pi); c.close_path(); c.clip()
    c.set_fill_rule(cairo.FILL_RULE_EVEN_ODD)
    c.arc(0.05, 0.0, 0.70, 0, 2 * math.pi); c.new_sub_path(); c.arc(-0.07, 0.09, 0.56, 0, 2 * math.pi)
    g = cairo.LinearGradient(0.6, -0.6, -0.6, 0.7)
    g.add_color_stop_rgb(0, 0.05, 0.05, 0.05); g.add_color_stop_rgb(0.6, 0.18, 0.18, 0.19); g.add_color_stop_rgb(1, 0.45, 0.45, 0.46)
    c.set_source(g); c.fill(); c.restore()
    # rim around the sphere
    c.arc(0, 0.02, 0.43, 0, 2 * math.pi)
    g = cairo.LinearGradient(0, -0.43, 0, 0.45); g.add_color_stop_rgb(0, 0.15, 0.15, 0.15); g.add_color_stop_rgb(1, 0.40, 0.40, 0.41)
    c.set_source(g); c.fill()
    # red sphere
    c.arc(0, 0.02, 0.37, 0, 2 * math.pi)
    g = cairo.RadialGradient(-0.10, -0.12, 0.02, 0, 0.02, 0.40)
    g.add_color_stop_rgb(0, 1.0, 0.42, 0.40); g.add_color_stop_rgb(0.45, 0.88, 0.05, 0.06); g.add_color_stop_rgb(1, 0.45, 0.0, 0.02)
    c.set_source(g); c.fill()
    # highlight
    c.save(); c.translate(-0.07, -0.17); c.scale(0.20, 0.10); c.arc(0, 0, 1, 0, 2 * math.pi); c.restore()
    g = cairo.LinearGradient(0, -0.27, 0, -0.07); g.add_color_stop_rgba(0, 1, 1, 1, 0.85); g.add_color_stop_rgba(1, 1, 1, 1, 0.0)
    c.set_source(g); c.fill()

def rr(c, x, y, w, h, r):
    c.new_sub_path(); c.arc(x+w-r, y+r, r, -math.pi/2, 0); c.arc(x+w-r, y+h-r, r, 0, math.pi/2)
    c.arc(x+r, y+h-r, r, math.pi/2, math.pi); c.arc(x+r, y+r, r, math.pi, 1.5*math.pi); c.close_path()

def icon(n, tile):
    s = cairo.ImageSurface(cairo.FORMAT_ARGB32, n, n); c = cairo.Context(s)
    if tile:
        rr(c, n*0.03, n*0.03, n*0.94, n*0.94, n*0.18)
        g = cairo.LinearGradient(0, 0, 0, n); g.add_color_stop_rgb(0, 1, 1, 1); g.add_color_stop_rgb(1, 0.90, 0.90, 0.91)
        c.set_source(g); c.fill_preserve(); c.set_source_rgba(0, 0, 0, 0.18); c.set_line_width(max(1, n/128)); c.stroke()
        k = n * 0.40
    else:
        k = n * 0.48
    c.translate(n/2, n/2); c.scale(k, k); emblem(c)
    buf = io.BytesIO(); s.write_to_png(buf); buf.seek(0); return Image.open(buf).convert("RGBA")

if __name__ == "__main__":
    import os
    here = os.path.dirname(os.path.abspath(__file__))
    sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
    ims = [icon(n, True) for n in sizes]  # each size drawn at that size, not scaled down
    ims[-1].save(os.path.join(here, "icon.ico"), format="ICO", sizes=[(n, n) for n in sizes], append_images=ims[:-1])
    ims[-1].save(os.path.join(here, "icon.png"))
