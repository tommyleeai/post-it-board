# Post It 智慧白板 — 專案架構

> 目前版本：v2.7.42
>
> 正式站：https://post.tommylee.ai
>
> 管理後台：https://post.tommylee.ai/admin.html
>
> 原始碼：https://github.com/tommyleeai/post-it-board
>
> 本文件最後更新：2026-12-01

## 1. 專案定位

Post It 是一個以擬真便利貼為核心的瀏覽器智慧白板。使用者以 Google 帳號登入後，可以建立多塊白板，在白板上新增、編輯、拖曳、分組、封存及刪除不同類型的卡片，並在不同瀏覽器與裝置之間同步。

專案已從早期的單人便利貼工具發展為整合式資訊面板，主要能力包括：

- 文字、網址、圖片、待辦清單與圖章
- 多白板、白板加入碼及跨帳號共用
- Yjs 白板狀態、IndexedDB 本機快取及 Firestore 雲端同步
- Gemini、MiniMax 與 Ollama 備援 AI
- 自然語言提醒、鬧鐘及音效
- 股票卡片、即時報價與價格條件提醒
- YouTube 影片分析
- 好物雷達與超級好物卡片
- 使用者管理及功能授權後台

## 2. 系統邊界

本專案本身是無框架、無建置步驟的靜態前端，但會直接連接多項雲端或第三方服務，因此「純前端」不代表「完全離線」或「沒有外部後端」。

```text
瀏覽器
├─ index.html                  主白板
├─ admin.html                  管理後台
├─ youtube_analysis.html       YouTube 分析工具
│
├─ PostIt.* 原生 JS 模組
├─ Yjs 記憶體文件
├─ IndexedDB 本機持久化
└─ localStorage 使用者偏好與 API 設定
       │
       ├─ Firebase Auth        Google 登入
       ├─ Cloud Firestore      白板、Yjs 快照、使用者與設定
       ├─ Firebase Storage     上傳圖片
       ├─ Gemini / MiniMax     AI 內容理解
       ├─ Ollama               本機 AI 備援
       └─ smart.tdeals.cc      股票資料與好物雷達
```

正式靜態檔案由 GitHub Pages 提供，`post.tommylee.ai` 經 Cloudflare DNS 指向 GitHub Pages。

Robotaxi 卡片開啟時讀取專用 Worker 的 `/fleet`，之後每小時檢查一次。Worker 取用 The Robotaxi Log 的奧斯汀車輛清單，排除測試車、退役車和有安全員的車，依奧斯汀當地日期統計近 30 天有目擊紀錄的車數。公開回應僅包含活躍數、總數和讀取時間，快取一分鐘。來源與授權見 [The Robotaxi Log](https://robotaxilog.com/agents.md) 與 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。

## 3. 技術選型

| 層面 | 技術 | 用途 |
|---|---|---|
| 頁面 | HTML5 | 主白板、後台與獨立分析頁 |
| 樣式 | Vanilla CSS | 擬真便利貼、面板、動畫及響應式設計 |
| 應用邏輯 | Vanilla JavaScript、IIFE | 透過全域 `window.PostIt` 命名空間組合模組 |
| 即時資料模型 | Yjs 13.6.14 | 白板卡片的 CRDT 記憶體狀態 |
| 本機持久化 | y-indexeddb 9.0.12 | Yjs 文件的瀏覽器端快取 |
| 認證 | Firebase Authentication | Google OAuth Popup 登入 |
| 雲端資料 | Cloud Firestore | 白板中繼資料、Yjs 快照、使用者與後台設定 |
| 檔案儲存 | Firebase Storage | 使用者貼入或上傳的圖片 |
| AI | Gemini、MiniMax、Ollama | 卡片分類、結構化資訊與自然語言理解 |
| 圖示與字型 | Font Awesome、Google Fonts | UI 圖示及手寫風格 |
| 託管 | GitHub Pages | 靜態站部署 |
| DNS | Cloudflare | 自訂網域解析 |

Firebase 使用 compat SDK 10.14.1；Yjs 與 y-indexeddb 隨站提供於 `js/vendor/`，可用 `npm ci` 及 `npm run build:sync` 重建。

## 4. 專案結構

```text
白板/
├─ index.html                  主白板入口與主要 UI 結構
├─ admin.html                  管理後台入口
├─ youtube_analysis.html       YouTube 影片分析頁
├─ check.html                  輔助檢查頁
├─ package.json                本機伺服器與部署指令
├─ CNAME                       GitHub Pages 自訂網域
├─ favicon.svg
│
├─ css/
│  ├─ style.css                主白板完整樣式
│  ├─ animations.css           共用動畫
│  └─ admin.css                管理後台樣式
│
├─ js/
│  ├─ firebase-config.js       Firebase 初始化
│  ├─ admin_access.js          管理員權限來源
│  ├─ layer_manager.js         UI 圖層與 z-index
│  ├─ yjs_sync.js              Yjs、IndexedDB、Firestore 快照同步
│  ├─ board.model.js           多白板、成員與舊資料遷移
│  ├─ auth.js                  Google 登入及使用者 profile
│  ├─ drag.js                  Pointer Events 拖曳
│  ├─ sound.js                 音效播放
│  ├─ settings_v2.js           使用者設定與功能授權
│  ├─ ai.js                    AI 引擎與內容解析
│  ├─ alarm.js                 提醒排程與提示
│  ├─ note.js                  卡片 CRUD、封存與資料操作
│  ├─ group.js                 卡片群組
│  ├─ deal_notifier.js         好物雷達
│  ├─ stock_alert.js           股票報價與價格提醒
│  ├─ robotaxi_card.js         白板有卡片時每小時查詢 The Robotaxi Log，計算奧斯汀近 30 天目擊的無人監督車輛
│  ├─ link_preview.js          網址預覽
│  ├─ board_v2.js              主控制器及主要 DOM 渲染
│  ├─ stamp_v2.js              圖章功能
│  ├─ connect.js               卡片連線
│  ├─ changelog.js             版本公告
│  └─ admin.js                 管理後台邏輯
│
├─ docs/                       架構、roadmap、事故與版本文件
├─ demos/                      獨立 UI／功能原型
├─ scripts/                    修復與部署腳本
├─ tools/                      維護工具
├─ scratch/                    診斷與歷史追蹤腳本
└─ assets/                     圖示、印章、圖片及影片素材
```

`board_v2.js` 和 `style.css` 仍是主要大型檔案。修改共用 UI 或卡片渲染時，通常會同時涉及這兩個檔案。

## 5. 前端啟動與模組依賴

`index.html` 依序載入 Firebase SDK，再載入各個 `PostIt.*` 模組。這些檔案不是 ES module；載入順序就是相依關係的一部分。

簡化後的依賴方向如下：

```text
Firebase SDK
  └─ Firebase / Auth / AdminAccess
       └─ BoardModel
            └─ YjsSync
                 └─ Note / Group / Connect
                      └─ Board UI
                           ├─ AI / Alarm / Sound
                           ├─ StockAlert
                           ├─ DealNotifier
                           ├─ Stamp
                           └─ Changelog
```

實際 script 順序定義在 `index.html` 底部。新增模組時必須同時確認：

1. `window.PostIt` 命名空間已存在。
2. 被依賴的模組先載入。
3. 初始化發生在 Firebase Auth 和目前白板已就緒之後。
4. 白板切換時有清理舊訂閱、計時器與 DOM 狀態。

## 6. 白板與同步資料流

### 6.1 使用者登入與白板初始化

```text
Google 登入
  → auth.js 寫入 users/{uid} profile
  → BoardModel.ensureDefault()
  → 建立或取得 default_{uid}
  → 遷移 v1 / v2 舊資料（如有）
  → 訂閱 members 包含目前 uid 的白板
  → 恢復 localStorage 中的目前白板
  → YjsSync 初始化該白板
  → Board 渲染卡片
```

每名使用者最多建立 10 塊白板。白板文件使用 `ownerId` 和 `members` 表達擁有者及參與者；加入共用白板後，使用者可在自己的白板清單中切換。

### 6.2 卡片寫入

現行卡片操作以 Yjs 為主要資料來源：

```text
UI 操作
  → Note / Group / Connect 更新 Y.Map
  → Yjs observeDeep 通知
  → Board 以快取資料更新 DOM
  → y-indexeddb 儲存本機狀態
  → 防抖後在 Firestore 交易中合併最新雲端快照與本地修改
```

後台直接從白板的 Yjs 快照讀取卡片。缺少快照的舊白板才讀取 `boards/{boardId}/notes`。歸檔、復原及管理員刪除會在同一筆交易更新相關文件。

### 6.3 雲端同步

`yjs_sync.js` 將 Yjs 編碼後的狀態存入 `boards/{boardId}.yjs_state`（Firestore Blob），並監聽同一白板文件的更新。IndexedDB 提供快速本機恢復，Firestore 則負責跨瀏覽器／裝置傳遞快照。

同步相關修改必須特別注意：

- Yjs transaction 與 `observeDeep` 回呼時序
- requestAnimationFrame 防抖後才可取得的最新快取
- Firebase `Timestamp` 等自訂物件不可直接放入 Yjs
- Firestore 單文件約 1 MiB 上限；程式內會追蹤 Yjs 儲存用量
- 切換白板前需停止舊 Firestore listener 並釋放舊 Y.Doc
- UI 暫存資料（例如即時股票報價）不一定都應回寫 Yjs

## 7. 現行 Firestore 資料模型

以下為程式碼目前使用的主要結構；實際欄位會隨功能增加。

```text
users/{uid}
├─ displayName, email, photoURL, lastLogin
├─ lastSeenVersion
├─ dealRadarAuthorized
└─ 舊版集合（僅遷移／相容）
   ├─ postit_notes/{noteId}
   ├─ postit_archived/{archiveId}
   ├─ postit_meta/{docId}
   └─ boards/{legacyBoardId}/...

boards/{boardId}
├─ name, icon, color, order
├─ ownerId
├─ members[]
├─ createdAt
├─ yjs_state                  編碼後的完整 Yjs 狀態
├─ yjs_updatedAt
├─ 遷移版本旗標
├─ notes/{noteId}             相容／遷移／後台用途
├─ archived/{archiveId}       封存卡片
└─ meta/{docId}               例如卡片連線資料

config/admin                  管理員權限設定
```

Yjs 文件內的核心資料為卡片 Map。卡片依類型可包含文字、位置、尺寸、旋轉、圖層、群組、連線、圖片、待辦、股票提醒及功能專用 payload。不要假設所有卡片都有相同欄位。

## 8. 核心功能模組

### 卡片與白板

- `board.model.js`：白板 CRUD、目前白板、成員、加入共用白板、v1/v2 遷移。
- `note.js`：建立、更新、刪除、封存、還原、圖片處理和股票提醒欄位。
- `board_v2.js`：主畫面初始化、事件綁定、編輯器、卡片渲染與設定介面。
- `drag.js`：Pointer Events 拖曳、邊界、座標和圖層。
- `group.js`：多張卡片的群組建立、成員管理和群組移動。
- `connect.js`：卡片之間的視覺連線。
- `stamp_v2.js`：圖章選取及套用。

### AI 與提醒

- `ai.js` 將自然語言解析為結構化卡片資訊，支援 Gemini、MiniMax 與 Ollama fallback。
- API key、AI 引擎及 Ollama 位址存於瀏覽器 localStorage；並非由專案後端代理。
- `alarm.js` 管理提醒時間和觸發 UI；`sound.js` 提供音效。
- AI 回傳 JSON 的解析已包含推理模型 `<think>` 標籤和不完整包裝的容錯。

### 股票與好物雷達

- `stock_alert.js` 呼叫 `https://smart.tdeals.cc` 的股票 API，批次取得報價、公司資料與圖表，並檢查價格條件。
- API token 由使用者設定並存於 localStorage。
- `deal_notifier.js` 輪詢好物雷達 API，建立 `super_deal` 卡片，並依群組容量安排位置。
- 好物雷達顯示同時受本機設定及 Firestore 使用者授權控制。

### 管理後台

`admin.html` + `admin.js` 提供使用者、白板、卡片統計、搜尋、詳情、CSV 匯出、刪除與好物雷達授權。管理員清單由 `config/admin` 取得，權限的最終保障仍必須由 Firestore／Storage Security Rules 執行，不能只依靠前端隱藏按鈕。

## 9. 本機資料與敏感設定

localStorage 目前承載以下類型資料：

- 目前白板 ID
- Gemini／MiniMax API key 與 AI 引擎選擇
- Ollama URL、模型與 fallback 設定
- 股票／好物 API token 與輪詢頻率
- 功能開關、UI 偏好和已讀版本

這些值可被同源 JavaScript 讀取。新增第三方腳本或處理 HTML 字串時，需要把 XSS 視為 API key 洩漏風險。不要將真實 key、token 或使用者資料提交到 Git。

## 10. 部署與版本

```text
git push main
  → GitHub Pages 發佈靜態檔案
  → Cloudflare DNS / post.tommylee.ai
  → 瀏覽器載入帶版本 query string 的 JS/CSS
```

版本更新至少要同步檢查：

- `package.json` 的 `version`
- `js/changelog.js` 的 `CURRENT_VERSION`
- HTML 內 JS／CSS 的 cache-busting query string
- `docs/CHANGELOG.md`

專案的 `scripts/deploy.js` 可協助部署。部署前應確認工作目錄、版本字串與 Git 狀態，避免把未檢查的修改一併發佈。

## 11. 本機開發

```powershell
npm install
npm run dev
# http://localhost:5051
```

`npm run dev` 使用 `http-server`，停用瀏覽器快取並開啟 CORS。若 PowerShell 執行原則阻擋 npm shim，可使用：

```powershell
cmd /c "npx http-server ./ -p 5051 -a localhost -c-1 --cors -o"
```

由於沒有 bundler，通常修改後重新整理即可。測試 Google 登入時，測試主機名稱必須列在 Firebase Authentication Authorized domains。

每次請使用者進行瀏覽器功能測試前，先啟動 localhost 伺服器並確認 `http://localhost:5051` 可連線。

## 12. 驗證策略

執行 `npm ci` 後使用 `npm test` 驗證切板、同步、歷史資料、歸檔與卡片互動。依受影響流程補充下列驗證：

- JavaScript 語法檢查：`node --check js/<file>.js`
- 本機瀏覽器 smoke test
- `demos/` 中的獨立功能原型
- `scratch/test_phase*.js` 等歷史診斷腳本
- Firebase 測試帳號的登入、同步與跨分頁測試
- 修改後執行 `git diff --check`

高風險變更應至少覆蓋：建立／編輯／拖曳卡片、重新整理恢復、切換白板、兩個分頁同步、離線後恢復，以及 Yjs 狀態大小。

## 13. 維護風險與開發原則

1. **大型主控制器**：`board_v2.js` 和 `style.css` 已偏大，新增功能應優先放入責任明確的新模組。
2. **全域依賴**：模組透過 `PostIt.*` 溝通，載入順序錯誤通常只會在執行期出現。
3. **雙重資料路徑**：Yjs 與歷史 Firestore 子集合並存；修改前先確認該流程的真實資料來源。
4. **非即時衍生資料**：股票報價等短生命週期資料應盡量只更新 DOM／本機快取，避免放大 Yjs 快照。
5. **同步時序**：群組、批次新增與好物卡片會經過 Yjs 防抖，立即讀取 DOM 或快取可能取得舊狀態。
6. **單文件容量**：Yjs 快照集中在白板文件，卡片與大型 payload 增長會接近 Firestore 限制。
7. **前端憑證**：使用者提供的 AI 與 API token 位於瀏覽器，必須降低 XSS 與第三方腳本風險。
8. **相容遷移**：不要移除 v1／v2 遷移路徑，除非已確認所有正式資料完成遷移並具備回復方案。
9. **快取版本**：靜態部署後若未更新 query string，使用者可能載入新舊檔案混合版本。
10. **文件優先級**：架構判斷以目前程式碼、近期 Git 歷史及本文件為準；舊 roadmap 和事故文件用於背景脈絡。

## 14. Firebase 專案資訊

| 項目 | 值 |
|---|---|
| Firebase project ID | `tommylee-ai` |
| Auth | Google OAuth |
| Storage bucket | `tommylee-ai.firebasestorage.app` |
| Storage region | US-EAST1 |
| 正式網域 | `post.tommylee.ai` |

Firestore 與 Storage 的實際 Security Rules 不在此 repository 中。本文件只描述前端預期的資料存取方式；部署或調整權限時，必須另外檢查 Firebase Console 中的現行規則。
