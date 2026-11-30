# 使用統計（流量追蹤）

目的：推廣時分得出哪個管道（Threads／Instagram／Facebook 粉專／個別社團）帶來多少人、
多少人真的往下用。全部第一方、無 Cookie、無廣告追蹤，做法與隱私頁的承諾一致。

## 兩層

1. **Cloudflare Web Analytics**：總瀏覽量、熱門頁面、載入速度。它不記錄 query string，
   所以讀不到 UTM，也沒有自訂事件，只能當大盤，不能做管道歸因。
   - 啟用方式擇一：Cloudflare 後台對 proxied 網域開啟自動注入；或在 repo variables
     設定 `CF_BEACON_TOKEN`（Web Analytics 的 site token），build 時會把 beacon 放進每頁。
2. **自建匿名計數**（管道歸因的核心）：
   - `functions/go/[channel].js`：管道專屬連結。先在 D1 記一筆 `go_click`，再 302 到
     帶 UTM 的首頁。社群 App 的內建瀏覽器常吃掉 referrer，伺服器端先記點擊才可靠。
   - `functions/api/track.js`：首頁載入時用 sendBeacon 回報 `landing`（有 UTM 或外部
     referrer 才回報），把「點連結」接上「真的進站」。
   - 訪客分辨：`SHA-256(REPORT_SALT + 當天日期 + IP)`，不存 IP；日期在雜湊裡，所以
     只能算當日人數、不能跨日追蹤。原始列 180 天後刪除，每日彙總留在 `daily_counts`。
   - D1 用既有的 `REPORTS` binding（與家長回報同一顆資料庫）；若日後想分開，設
     `ANALYTICS` binding 即可，程式會優先用它。沒有 binding 或沒有 `REPORT_SALT` 時，
     計數自動停用（回 204／照常轉址），網站不受影響。

## 管道連結

| 管道 | 連結 | utm_source |
|---|---|---|
| Threads | https://shadehop.nookly.cloud/go/threads | threads |
| Instagram | https://shadehop.nookly.cloud/go/ig | instagram |
| FB 粉專 | https://shadehop.nookly.cloud/go/fb | facebook |
| FB 社團 | https://shadehop.nookly.cloud/go/fbg-<代號> | fbgroup_<代號> |
| LINE／轉傳 | https://shadehop.nookly.cloud/go/share | share |

轉址一律帶 `utm_medium=social`、`utm_campaign=launch`；換主題時加
`?campaign=<代號>`（如 `/go/threads?campaign=202612_rainy`）。

## 看數字（D1 主控台 SQL）

```sql
-- 每天、各管道：連結點擊與落地訪客
SELECT day, event, source, campaign, total, visitors
FROM daily_counts ORDER BY day DESC, total DESC;

-- 轉換率（以某一天為例）：landing visitors / go_click visitors
SELECT source,
  SUM(CASE WHEN event = 'go_click' THEN visitors ELSE 0 END) AS clicks,
  SUM(CASE WHEN event = 'landing' THEN visitors ELSE 0 END) AS landings
FROM daily_counts WHERE day = '2026-12-01' GROUP BY source;
```

## Phase 2（尚未做）

事件 `park_open`、`filter_use`、`navigate_click`（主 KPI）、`fav_add`、`share_click`，
以及給自動化讀取的彙總 JSON endpoint。
