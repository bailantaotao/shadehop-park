"""公園插圖的共用零件：天空、樹、雲、人物、貓。只用標準函式庫。

座標：畫布 800x450，左上原點。人物原點在骨盆，頭在 (0,-52)，腳約在 y=+30。
"""
from pathlib import Path


def svg(path, sky, body):
    """sky = (上緣色, 下緣色)；path 是輸出的 .svg。"""
    Path(path).write_text(f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450" preserveAspectRatio="xMidYMid slice">
<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop stop-color="{sky[0]}"/><stop offset="1" stop-color="{sky[1]}"/></linearGradient></defs>
<rect width="800" height="450" fill="url(#s)"/>{body}</svg>
''', encoding="utf-8")


def tree(x,y,s=1,c="#2f7d5b",c2="#3d9a70"):
    return f'<g transform="translate({x} {y}) scale({s})"><rect x="-7" y="-50" width="14" height="52" fill="#7a5638"/><circle cx="-26" cy="-72" r="36" fill="{c}"/><circle cx="28" cy="-76" r="38" fill="{c}"/><circle cy="-106" r="44" fill="{c2}"/></g>'
def cloud(x,y,s=1,c="#fff"):
    return f'<g transform="translate({x} {y}) scale({s})" fill="{c}" opacity=".85"><circle r="26"/><circle cx="34" cy="-12" r="34"/><circle cx="72" r="26"/><rect x="-10" width="90" height="26" rx="13"/></g>'
SK="#f3c6a2"; INK="#3a2a22"
FACE={
 "grin":f'<circle cx="-8" cy="-2" r="3"/><circle cx="8" cy="-2" r="3"/><path d="M-9 6Q0 20 9 6Z" fill="#8c2f2f"/>',
 "smug":f'<path d="M-12 -3q4 -4 8 0M4 -3q4 -4 8 0" fill="none" stroke="{INK}" stroke-width="3" stroke-linecap="round"/><path d="M-5 9q7 4 12 -3" fill="none" stroke="{INK}" stroke-width="3" stroke-linecap="round"/>',
 "panic":f'<circle cx="-8" cy="-3" r="6" fill="#fff"/><circle cx="8" cy="-3" r="6" fill="#fff"/><circle cx="-8" cy="-3" r="2.4"/><circle cx="8" cy="-3" r="2.4"/><ellipse cy="11" rx="6" ry="7" fill="#8c2f2f"/>',
 "meh":f'<circle cx="-8" cy="-1" r="3"/><circle cx="8" cy="-1" r="3"/><path d="M-7 10H7" stroke="{INK}" stroke-width="3" stroke-linecap="round"/><path d="M-13 -9L-4 -7M13 -9L4 -7" stroke="{INK}" stroke-width="2.5" stroke-linecap="round"/>',
 "strain":f'<path d="M-12 -5L-4 -1L-12 3M12 -5L4 -1L12 3" fill="none" stroke="{INK}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><rect x="-7" y="7" width="14" height="7" rx="3" fill="#fff" stroke="{INK}" stroke-width="2"/>',
 "sleep":f'<path d="M-12 -1q4 4 8 0M4 -1q4 4 8 0" fill="none" stroke="{INK}" stroke-width="3" stroke-linecap="round"/><circle cy="9" r="3" fill="#8c2f2f"/>',
}
HAIR={
 "kid":'<path d="M-20 -3Q-22 -23 0 -23T20 -3Q10 -13 0 -12T-20 -3Z"/>',
 "bob":'<path d="M-22 10Q-28 -24 0 -24T22 10L15 8Q17 -6 8 -10Q-4 -8 -14 -5L-15 8Z"/>',
 "pig":'<path d="M-20 -3Q-22 -23 0 -23T20 -3Q6 -13 0 -13T-20 -3Z"/><circle cx="-24" cy="-8" r="8"/><circle cx="24" cy="-8" r="8"/>',
 "dad":'<path d="M-20 -5Q-20 -23 0 -23T20 -5L15 -11Q0 -16 -15 -11Z"/>',
 "none":''}
def head(x,y,face,hair="kid",rot=0,s=1,hc=INK):
    return f'<g transform="translate({x} {y}) rotate({rot}) scale({s})"><circle r="20" fill="{SK}"/><g fill="{hc}">{HAIR[hair]}</g><g fill="{INK}">{FACE[face]}</g><circle cx="-13" cy="6" r="4" fill="#f09a86" opacity=".6"/><circle cx="13" cy="6" r="4" fill="#f09a86" opacity=".6"/></g>'
def limb(d,w,c): return f'<path d="{d}" fill="none" stroke="{c}" stroke-width="{w}" stroke-linecap="round" stroke-linejoin="round"/>'
def who(x,y,shirt,face,arms,legs,hair="kid",s=1,rot=0,pants="#34495e",body="",front="",hr=0):
    return f'<g transform="translate({x} {y}) rotate({rot}) scale({s})">{body}{limb(legs,10,pants)}<rect x="-15" y="-36" width="30" height="42" rx="13" fill="{shirt}"/>{limb(arms,8,SK)}{head(0,-52,face,hair,hr)}{front}</g>'
def cat(x,y,s=1,c="#f2a65a",face="smug"):
    return f'<g transform="translate({x} {y}) scale({s})"><path d="M24 4Q52 0 44 -30" fill="none" stroke="{c}" stroke-width="8" stroke-linecap="round"/><ellipse rx="28" ry="18" fill="{c}"/><path d="M-36 -32L-34 -52L-22 -42H-12L0 -52V-30Z" fill="{c}"/><circle cx="-18" cy="-26" r="19" fill="{c}"/><path d="M-27 -29q4 -4 7 0M-15 -29q4 -4 7 0M-21 -21q3 4 4 0q2 4 5 0" fill="none" stroke="{INK}" stroke-width="2.4" stroke-linecap="round"/><path d="M-34 -23h-11M-33 -19l-10 4M-3 -23h11M-4 -19l10 4" stroke="{INK}" stroke-width="1.6"/></g>'
def sweat(x,y): return f'<path d="M{x} {y}q-8 12 0 16q8 -4 0 -16Z" fill="#5aa9e6"/>'
def lines(*p): return limb("".join(p),4,"#fff")



# 固定班底：同一個角色每張圖的衣服、髮型、比例都一樣
def dad(x, y, face, arms, legs, s=1.35, **k):
    return who(x, y, "#4a7fe0", face, arms, legs, "dad", s, **k)
def mei(x, y, face, arms, legs, s=1, **k):  # 妹妹：粉紅、雙包頭
    return who(x, y, "#f27a9b", face, arms, legs, "pig", s, **k)
def jie(x, y, face, arms, legs, s=.95, **k):  # 姊姊：橘黃、鮑伯頭
    return who(x, y, "#ffb03a", face, arms, legs, "bob", s, **k)
def di(x, y, face, arms, legs, s=1, **k):  # 弟弟：綠、短髮
    return who(x, y, "#2f9e7a", face, arms, legs, "kid", s, **k)
