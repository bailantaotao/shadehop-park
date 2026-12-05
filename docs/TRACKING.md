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
   - `functions/api/track.js`：首頁和週末頁載入時用 sendBeacon 回報 `landing`（有 UTM 或外部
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

## 自訂 UTM 連結（社群經營用）

除了上面的 `/go/` 連結，任何首頁或公園連結都可以直接加 UTM，值隨意自訂：

```
https://shadehop.nookly.cloud/?utm_source=threads&utm_medium=social&utm_campaign=202612_rainy
https://shadehop.nookly.cloud/parks/ty-w447066447/?utm_source=ig&utm_medium=story&utm_campaign=202612_rainy
```

- 公園連結帶 `utm_source` 時，打開會直接到地圖上的公園卡片（同分享連結），UTM 會一路保留。
- 統計只記 `utm_source` 和 `utm_campaign`；`utm_medium`、`utm_content` 可以加，但不會分開統計。
- 值會自動轉小寫，英數、`_`、`-` 以外的字元換成 `_`，最長 40 字（`IG.Story` → `ig_story`）。
  同一個管道請固定用同一個寫法，數字才不會被拆成兩行。
- 站內「分享」按鈕產生的連結固定帶 `utm_source=share`、`utm_campaign=park_share`。
- 在管理頁 `/admin/#stats` 依來源與活動看「進站」和之後的開公園、導航等事件。

## 短連結（管理頁產生）

管理頁「短連結」分頁：選公園、週末頁（或留空＝首頁）、填來源、活動，產生 `https://shadehop.nookly.cloud/s/<4 碼>`。
- `functions/s/[code].js`：查 D1 的 `short_links`，該連結點擊數 +1、記一筆 `go_click`（用它的來源與活動），
  再 302 到 `/parks/<代號>/?utm_source=…&utm_medium=…&utm_campaign=…`，打開地圖上的公園卡片。
- 自我表明是爬蟲、預覽縮圖程式、無頭瀏覽器或指令工具的請求照樣轉址，但分開計數（`isCrawler`，`/s/`、`/go/`、`/api/track` 共用）：寫進 `crawler_counts` 與 `short_links.bot_clicks`，不進 `events`、`daily_counts`、`clicks`，所以那些是真實流量；兩者相加就是不分類的總數。2026-12-05 起分開，之前的數字兩種混在一起、保留不改。偽裝成一般瀏覽器的擋不到。
- 找不到的短碼轉到首頁；刪除短連結後，已貼出去的那條也會改連到首頁。
- 每條短連結的點擊數顯示在「短連結」分頁；之後的進站、開公園、導航等，在「使用統計」的來源與活動表。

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

## Phase 2（行為事件與彙總 endpoint）

事件都由 `sitegen/static/track.js` 的 `ShadeHopTrack` 送出（每頁在頁面 script 之前載入）：

| 事件 | 觸發點 | 附加欄位 |
|---|---|---|
| `park_open` | 地圖上打開公園卡（app.js showPark）、打開公園頁（park.js） | park_id、detail = card／page（2026-12-03 起） |
| `filter_use` | 開啟任一篩選 chip（app.js） | detail = 篩選鍵（rain/shade/parking/fast/slow/toilet/confirmed） |
| `navigate_click` ★主 KPI | 點「導航／導航到公園」（`data-nav` 連結，track.js 統一攔截） | park_id |
| `fav_add` | 儲存公園（favs.js，取消不計） | park_id |
| `share_click` | 點分享（地圖卡、公園頁）；分享連結帶 `utm_source=share&utm_campaign=park_share` | park_id |
| `detail_click` | 點地圖卡的「詳情」（`data-count`，2026-12-03 起） | park_id |
| `review_click` | 點「評論」到 Google 地圖（地圖卡、公園頁，2026-12-03 起） | park_id |

歸因：進站時的 utm_source/campaign 只存在 sessionStorage（關閉分頁即消失），同一次
瀏覽內的事件都帶著它，伺服器不另存任何識別資訊。公園／篩選的明細在 `events` 原始列
（180 天），`daily_counts` 只有事件總量。

彙總 endpoint（給每日經營自動讀取）：

```
GET /api/track/summary?days=14   Header: x-stats-token: <STATS_TOKEN>
```

需要在 Cloudflare Pages 後台（專案 Settings → Environment variables）設定 secret
`STATS_TOKEN`（不要放進 git）；未設定時回 503。回傳 daily_counts（近 N 天）與近 7 天
導航點擊最多的公園。

人要看的話，到管理頁 `/admin/#stats`（Google 登入，見 [ADMIN.md](ADMIN.md)），不需要 token。
舊的 `/stats/` 會轉到那裡。

計數只在 `shadehop.nookly.cloud`（和本機）寫入資料庫，Cloudflare 的 rate limiting 規則也設在這個網域。舊網址 `shadehop-park.pages.dev` 的 `/go/`、`/s/` 會轉到新網域再計數；預覽部署不計數。
