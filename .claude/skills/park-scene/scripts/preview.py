"""把 SVG 轉成 PNG 供檢查：左邊原圖，右邊套上週末頁卡片的下緣漸層。

用法：python3 preview.py <輸出.png> <a.svg> [b.svg ...]
"""
import os
import subprocess
import sys
import tempfile
from pathlib import Path

CHROME = os.environ.get("CHROME", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
out = Path(sys.argv[1]).resolve()
svgs = [Path(p).resolve() for p in sys.argv[2:]]
cells = "".join(
    f'<div><img src="{p.as_uri()}"></div><div class="c"><img src="{p.as_uri()}"></div>' for p in svgs)
page = f"""<!doctype html><meta charset="utf-8"><style>body{{margin:0;display:grid;grid-template-columns:1fr 1fr;gap:4px}}
div{{position:relative;height:450px}}img{{width:100%;height:100%;object-fit:cover}}
.c::after{{content:"";position:absolute;inset:62% 0 0;background:linear-gradient(transparent,rgba(10,30,25,.8))}}</style>{cells}"""
with tempfile.TemporaryDirectory() as t:
    f = Path(t, "p.html")
    f.write_text(page, encoding="utf-8")
    out.unlink(missing_ok=True)
    subprocess.run([CHROME, "--headless", "--disable-gpu", f"--user-data-dir={t}/chrome", "--hide-scrollbars",
                    f"--window-size=1604,{454 * len(svgs)}", f"--screenshot={out}", f.as_uri()],
                   check=True, capture_output=True, timeout=60)
if not out.exists():
    sys.exit("Chrome 沒有產生截圖")
print(out)
