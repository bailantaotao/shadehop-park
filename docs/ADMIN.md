# 管理頁 /admin/

在 `https://shadehop.nookly.cloud/admin/` 可以：

- **遊具**：搜尋公園，設定「確定有／確定沒有遊戲場」，以及用一份遊具清單取代地圖資料的遊具，另外可以寫內部備註。
- **家長回報**：查看最近的回報，隱藏錯誤的回報（被隱藏的不計入票數）。
- **回報選項**：家長回報表單「看到哪些遊具？」的選項，可以新增、改名、排序、隱藏。存在 D1 的 `equipment_options` 表，公園頁透過 `/api/equipment` 讀取（快取 5 分鐘，存檔時會清掉）。改名或刪除不會影響以前的回報。
- **新增公園**：補上 OpenStreetMap 和政府名冊都還沒有的公園（名稱、座標必填；地址、遊具、來源選填）。存在 D1 的 `admin_parks` 表，代碼是 `<地區>-m<id>`。公園要先算遮陰，所以不會即時出現，要在本機跑 `python -m sitegen.pull_admin` → `python -m pipeline.manual_parks`（缺該縣市的地圖原始檔時，先跑 `pipeline.extract_pbf --pbf … <地區>`）→ 部署。OSM 之後補上同名公園（300 m 內）或同位置的遊戲場（25 m 內）時，完整重建會改用 OSM。
- **停車場**：補上 OpenStreetMap 還沒標示的停車場（名稱、座標必填，地址、車位數、收費選填）。存在 D1 的 `admin_parking` 表；`python -m sitegen.pull_admin`（`Refresh data` 工作流程在有 Cloudflare 金鑰時也會自動執行）把它寫進 `data/raw/admin_parking.json`，`pipeline.build_data` 再配給附近的公園。所以新增後要等下一次資料更新（每週一，或手動執行 Refresh data）才會出現在公園頁。OSM 之後在 30 m 內補上同一座，會自動改用 OSM。
- **使用統計**：原本 `/stats/` 的內容。舊網址會轉到 `/admin/#stats`，不用再輸入 STATS_TOKEN。
- **修改紀錄**：誰在什麼時候改了哪座公園。

存檔後，網站幾分鐘內就會顯示，因為修改會跟著 `/api/reports` 一起送出，`/api/reports` 最多快取 5 分鐘。
管理員的判斷優先於地圖資料和家長回報。

## 登入：Cloudflare Access + Google

程式不處理密碼。`/admin*`（頁面和 `/admin/api/*` 都在底下）由 Cloudflare Access 擋住，用 Google 帳號登入。
`functions/admin/api/_middleware.js` 會再驗一次 Access 簽發的 JWT，所以 Access 沒涵蓋的網址
（`shadehop-park.pages.dev`、預覽部署）也進不去。

只需要設定一次：

1. **Google OAuth 用戶端**：到 Google Cloud Console → APIs & Services → Credentials → Create OAuth client ID（Web application）。
   - Authorized JavaScript origins：`https://<team>.cloudflareaccess.com`
   - Authorized redirect URIs：`https://<team>.cloudflareaccess.com/cdn-cgi/access/callback`
2. **Cloudflare Zero Trust** → Settings → Authentication → Login methods → Add → Google，貼上 Client ID 和 Client secret。
3. **Access → Applications → Add → Self-hosted**
   - Domain：`shadehop.nookly.cloud`，路徑 `admin`
   - Identity providers：只勾 Google
   - Policy：Allow，Include → Emails → 管理員的 Gmail
   - 建好後複製 **Application Audience (AUD) Tag**
4. **Pages secrets**（不進 git）：
   ```bash
   npx --yes wrangler@4.139.0 pages secret put ACCESS_TEAM_DOMAIN --project-name shadehop-park   # <team>.cloudflareaccess.com
   npx --yes wrangler@4.139.0 pages secret put ACCESS_AUD --project-name shadehop-park           # AUD Tag
   npx --yes wrangler@4.139.0 pages secret put ADMIN_EMAILS --project-name shadehop-park         # 逗號分隔
   ```
   改完 secret 要重新部署一次才會生效。

要新增管理員：Access policy 和 `ADMIN_EMAILS` 兩邊都要加上對方的信箱。

## 資料

D1 資料庫 `shadehop-reports`（binding `REPORTS`）裡有兩張表：

- `admin_overrides`：每座公園一列，欄位有 `verdict`（yes／no／NULL）、`equipment`（JSON 陣列或 NULL）、`note`（內部備註）、`updated_by`、`updated_at`
- `admin_log`：每次修改和隱藏回報的紀錄

建置網站前執行 `python -m sitegen.pull_admin`，會把公開的部分（不含備註和信箱）寫進
`data/admin_overrides.json`。`build_site` 再把它併進公園頁、JSON-LD、llms.txt 和 API，
公園的資料會多一個 `admin` 欄位，`method` 是 `"admin"`。

## 本機測試

在 `.dev.vars` 加上 `ADMIN_DEV_EMAIL=you@example.com`，只有在 localhost 上會跳過登入檢查：

```bash
python -m sitegen.build_site && npx --yes wrangler@4.139.0 pages dev public --d1 REPORTS=shadehop-reports
```
