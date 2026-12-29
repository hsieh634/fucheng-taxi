# 府城派車

台南計程車叫車與派單系統。一套程式包含三個畫面：

| 網址 | 給誰用 | 功能 |
| --- | --- | --- |
| `/ride` | 乘客 | 手機簡訊登入、選上車點和目的地、車資試算、叫車、看司機即時位置、取消、評分、申訴 |
| `/driver` | 司機 | 註冊並填證件、上線/下線、新單響鈴、搶單或接單、導航、抵達/上車/完成、輸入跳表金額、點數明細 |
| `/admin` | 客服、調度 | 即時車輛地圖、進行中訂單、電話代客叫車、人工指派、取消、重新派單、司機審核與停權、點數儲值、申訴處理、營運設定、訂單匯出 CSV |

## 派單方式

後台「設定」可以切換：

- **搶單制**：訂單推播給上車點附近（預設 4 公里）的所有空車，先按先得。鎖單在資料庫做，同時有多位司機按搶單，只會有一位成功，其他人會看到「已被接走」。
- **自動派最近空車**：只派給最近的一位，司機 15 秒內沒回應或按略過，自動改派下一位。

兩種模式都會在找不到司機時持續找（預設 90 秒），之後才變成「無人接單」，客服可以重新派單或人工指派。點數不足、定位太久沒更新、未通過審核的司機不會收到派單。

## 符合法規的設計

依《計程車客運服務業申請核准經營辦法》：

- 司機要填職業駕照、執業登記證、旅客責任險到期日，客服審核通過才能接單
- 每筆訂單的建立、派給誰、誰接單、抵達、上車、完成、取消都有時間紀錄（`order_events`）
- 司機定位紀錄含車號、時間、載客狀態、座標（`location_logs`）
- 申訴案件有編號並記錄處理結果
- 後台可依日期匯出訂單 CSV，供主管機關查核
- 資料庫每天自動備份：`backups/daily` 保留最近 7 天、`backups/weekly` 每週一份保留 4 週（見 `docker-compose.yml`）
- 司機定位紀錄預設保存 365 天，超過自動刪除。保存天數用 `.env` 的 `LOCATION_LOG_RETENTION_DAYS` 調整（設 0 = 永久保存），請依主管機關要求的保存期限設定

> 正式營運前仍需自行取得計程車客運服務業派遣業務的營業執照。系統不能取代牌照。

## 專案結構

```
server/               後端（Node.js、TypeScript、Fastify、Socket.IO、PostgreSQL）
  migrations/         資料表定義
  src/dispatch.ts     派單引擎：找空車、推播、逾時改派、無人接單
  src/orders.ts       訂單流程：接單鎖單、抵達、上車、完成扣點、取消、指派
  src/drivers.ts      司機資料、上線、定位、點數
  src/routes/         API
  test/               自動化測試（跑在真的 PostgreSQL 上）
web/                  前端（React、Leaflet 地圖）
  src/pages/Ride.tsx      乘客
  src/pages/Driver.tsx    司機
  src/pages/admin/        後台
```

## 在自己電腦上試用（不用寫程式）

1. 安裝 [Docker Desktop](https://www.docker.com/products/docker-desktop/)，安裝後打開它，等畫面顯示 Engine running。
2. 在 GitHub 這個頁面按綠色的 **Code** → **Download ZIP**，解壓縮。
3. 進到解壓縮後的資料夾：
   - Windows：雙擊 `start-windows.bat`
   - Mac：雙擊 `start-mac.command`（如果跳出「無法打開」，按右鍵 → 打開）
4. 第一次大約等 3 到 10 分鐘，完成後瀏覽器會自動打開 http://localhost:3000 。

| 網址 | 用途 | 帳號 |
| --- | --- | --- |
| http://localhost:3000/admin | 後台 | 帳號 `admin`，密碼 `admin-123456` |
| http://localhost:3000/driver | 司機 | 輸入任何手機號碼，驗證碼會直接顯示在畫面上 |
| http://localhost:3000/ride | 乘客 | 同上 |

同一台電腦的瀏覽器可以同時開這三個網址，一個人就能扮演乘客、司機、客服。

**用手機測試**：手機和電腦連同一個 Wi-Fi，用啟動視窗上顯示的位址開啟（例如 `http://192.168.1.23:3000/driver`）。因為不是 HTTPS 網址，手機無法定位：司機請點地圖設定自己的位置，乘客請從常用地點或地圖上選上車點。

**停止**：雙擊 `stop-windows.bat` 或 `stop-mac.command`。資料會保留，下次啟動接著用。

> 本機版開了「測試模式」：任何人都能用任何手機號碼登入，司機可以手動設定位置。只能在自己電腦測試，不能拿來正式營運。

## 開發者：不用 Docker 直接跑

需要 Node.js 22 和 PostgreSQL 16。

```bash
npm install
```

```bash
createdb taxi
```

```bash
npm run create-admin -w server -- 帳號 至少十個字的密碼 你的名字
```

開兩個終端機視窗，一個跑後端、一個跑前端：

```bash
npm run dev:server
```

```bash
npm run dev:web
```

打開 http://localhost:5173 。開發模式的簡訊驗證碼不會真的寄出，會印在後端的終端機視窗裡。

資料庫連線預設是 `postgres://taxi:taxi@localhost:5432/taxi`，可用環境變數 `DATABASE_URL` 修改。

## 測試

```bash
createdb taxi_test
```

```bash
npm test
```

測試涵蓋：登入與驗證碼、司機審核、搶單（多人同時搶只有一人成功）、自動派單（婉拒與逾時改派）、無人接單、完整行程與扣點、點數不足不派單、司機取消後重新派單、定位紀錄、後台電話叫車與指派、CSV 匯出、申訴。

## 部署到雲端主機

建議用一台 2 核 4GB 的雲端主機（例如 GCP、AWS Lightsail、Linode、中華電信 hicloud），裝好 Docker。

1. 買網域，把 DNS 的 A 紀錄指到主機 IP。
2. 把程式碼放到主機上，複製設定檔：

```bash
cp .env.example .env
```

3. 編輯 `.env`：填 `DOMAIN`、`DB_PASSWORD`、`JWT_SECRET`（用 `openssl rand -hex 32` 產生）。
4. 啟動：

```bash
docker compose up -d --build
```

5. 建立後台帳號：

```bash
docker compose exec app node server/dist/src/scripts/createAdmin.js 帳號 密碼 名字
```

Caddy 會自動申請 HTTPS 憑證。手機的定位功能一定要在 HTTPS 下才能用。

> Docker 映像檔已實際建置並啟動驗證：自動建立資料表、提供網頁、建立後台帳號、後台登入皆正常。

還沒接簡訊服務前，想先找幾位司機試用，可以在 `.env` 設 `SHOW_OTP_ON_SCREEN=true`，驗證碼會顯示在登入畫面。這個開關打開時任何人都能用任何號碼登入，只能在封閉測試時使用。

## 上線前檢查清單

- [ ] 取得計程車客運服務業派遣業務營業執照
- [ ] `.env` 的 `SMS_PROVIDER` 改成 `mitake`，填三竹簡訊帳號密碼，用自己的手機實際收一次驗證碼（`server/src/sms.ts` 的參數請對照三竹最新文件）
- [ ] 申請 Google 地圖金鑰並填入 `GOOGLE_MAPS_API_KEY`，啟用 Places API (New)、Geocoding API、Routes API，並在 Google Cloud 設定每日用量上限
- [ ] 後台「設定」把車資試算費率改成台南市公告費率，填客服電話
- [ ] 後台「設定」檢查常用地點的座標（預設座標是近似值）
- [ ] 地圖底圖：預設用 OpenStreetMap 公用圖磚，只適合測試和小流量。正式營運請改用商用圖磚服務，設定 `VITE_TILE_URL` 後重新建置
- [ ] 找 20 位司機封閉測試至少 2 週，特別測試：手機螢幕關閉、訊號不好、同時搶單
- [ ] 向主管機關確認定位紀錄要保存多久，設定 `.env` 的 `LOCATION_LOG_RETENTION_DAYS`
- [ ] 確認每日備份檔有產生在 `backups/daily/`，並試著還原一次
- [ ] 定期把 `backups/weekly/` 的備份複製到主機以外的地方（例如自己的電腦或雲端硬碟），主機壞掉時才救得回來

## 第一版還沒有的功能

| 功能 | 說明 |
| --- | --- |
| 線上付款 | 目前只收現金。之後可串綠界或藍新，並開立電子發票 |
| 手機 App 上架 | 司機端目前是網頁 App（可加到主畫面），畫面要保持開著才會持續定位和響鈴。要在螢幕關閉時也能收單，需要包成 iOS/Android App 並加推播通知 |
| 預約叫車 | 目前只有即時叫車 |
| 多台伺服器 | 派單計時器和即時連線目前設計給單一伺服器。單量很大時要改用 Redis 讓多台主機共用 |
| 後台多層權限 | 所有後台帳號權限相同，操作紀錄存在 `admin_audit` |

## 主要 API

| 方法 | 路徑 | 說明 |
| --- | --- | --- |
| POST | `/api/auth/otp` | 發送簡訊驗證碼 |
| POST | `/api/auth/verify` | 驗證碼登入（乘客或司機） |
| POST | `/api/auth/admin` | 後台帳號密碼登入 |
| POST | `/api/quote` | 車資試算 |
| POST | `/api/orders` | 乘客叫車 |
| GET | `/api/orders/current` | 乘客目前的訂單 |
| POST | `/api/orders/:id/cancel` | 乘客取消 |
| POST | `/api/orders/:id/rate` | 評分 |
| GET | `/api/driver/state` | 司機目前狀態、派單、進行中訂單 |
| POST | `/api/driver/online` | 上線或下線 |
| POST | `/api/driver/offers/:id/accept` | 接單（鎖單） |
| POST | `/api/driver/orders/:id/arrive` `/start` `/complete` `/cancel` | 行程各步驟 |
| GET | `/api/admin/overview` | 後台即時看板 |
| POST | `/api/admin/orders` | 代客叫車 |
| POST | `/api/admin/orders/:id/assign` | 人工指派 |
| GET | `/api/admin/export/orders.csv` | 匯出訂單 |

即時連線使用 Socket.IO（路徑 `/socket.io`），事件：`offer:new`、`offer:closed`、`order:update`、`driver:location`、`driver:points`、`admin:order`、`admin:driver`。司機端用 `location` 事件回傳定位。
