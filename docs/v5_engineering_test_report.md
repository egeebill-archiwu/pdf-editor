# LINE 影片轉檔工具｜v5.0 工程自測報告（隔離分支 `feat/line-video-v5`）

- **日期**：2027-01-01
- **基準分支 / SHA**：`main` @ `5c1c066c92f1063ad0d84c125ef130a69cc9e859`
- **開發分支**：`feat/line-video-v5`（尚未合併至 `main`，待小緣獨立審查與 Bill 核准後再整合）
- **保留隔離範圍**：既有 `index.html`、`index.css`、14 項 PDF 工具及 `phase0-line-video-test/` 均**零修改**。

---

## 一、變更檔案清單（僅限隔離分支 `feat/line-video-v5`）

| 檔案路徑 | 用途 |
|---|---|
| `pages/line-video.html` | v5.0 極簡四狀態使用者介面（對齊 `LINE影片轉檔_v5.0_完整介面示意.png`） |
| `js/tools/line-video-engine.js` | 自動審查、無損重封裝／重編決策、安全取消、逐封包 SHA-256 校驗與試播驗證引擎 |
| `js/tools/mp4-inspector.js` | 獨立二進位 MP4 / H.264 SPS / AAC ASC 結構與影音同步解析器 |
| `js/lib/mediabunny.min.cjs` | 固定版本 `mediabunny@1.66.8` 本機核心腳本 |
| `js/lib/mediabunny-aac-encoder.min.js` | 固定版本 `@mediabunny/aac-encoder@1.66.8` 本機 WASM AAC 備援 |
| `js/lib/licenses/...` | 完整保留 `MPL-2.0`、`COPYING.LGPLv2.1`、`FFMPEG_LICENSE.md` |
| `docs/v5_engineering_test_report.md` | 本工程自測報告 |

---

## 二、三項審查意見落實確認

1. **未設未經證實之 LINE 容量／片長強制拒絕門檻**：`line-video-engine.js` 不以 5 分鐘或 200/300 MB 作為拒收條件，僅在檔案無法讀取、非有效視訊、無法解碼/編碼音軌，或輸出校驗／瀏覽器試播失敗時進入狀態 D。
2. **禁止對 H.264＋AAC MP4 原封不動輸出**：`chooseStrategy()` 針對已為 FastStart H.264＋AAC MP4 的檔案仍會執行標準相容性重編（確保原始 Flow/PC MP4 經過 WebCodecs H.264 + AAC-LC + BT.709 + 1s GOP 標準化重建）；僅在位元流已嚴格符合條件且唯獨需要容器 FastStart／非碎片化重整時才採無損重封裝。
3. **無損重封裝逐封包內容比對**：`verifyLosslessPackets()` 對輸出 MP4 逐一讀取每個視訊與音訊封包，驗證封包數、位元組長度及 **SHA-256 payload 雜湊 100% 一致**，而非僅比對封包數量。合成影片測試不替代真實 LINE 雙端驗收。

---

## 三、Chrome 實機離線測試結果（`file:///` 協定實測）

於 Windows 環境以 Google Chrome（`--headless=new` 透過 CDP 驅動 `file:///.../pages/line-video.html` 與 `<input type="file">` 實際流程）完成 7 項端到端驗證，全部無未捕捉例外：

| 測試項目 | 實測輸入 | 實測結果 |
|---|---|---|
| **1. `file:///` 初始化與安全上下文** | 直接開啟 `pages/line-video.html` | `protocol: "file:"`、`isSecure: true`、僅顯示狀態 A「拖曳影片至此 / 選擇影片」，無工程元素外露。 |
| **2. 多檔同時選取防護** | 同時選取 2 支 `.mp4` | 顯示明確提示「一次僅能處理一支影片，請選擇單一檔案。」且維持狀態 A，未擅自忽略其餘檔案。 |
| **3. 損壞 / 非影片檔異常（狀態 D）** | `corrupt.mp4`（31 bytes 無效資料） | 自動轉入狀態 B 後彈出狀態 D：「無法轉換為預覽格式」、「目前無法讀取此影片格式」、保留「下載原始檔案」按鈕；點擊「知道了」可重選。 |
| **4. 乾淨 H.264+AAC（`moov` 在檔尾）無損重封裝** | 合成 `tail_moov_clean.mp4`（580,110 B） | 觸發 `lossless-remux`；輸出 578,485 B、`fastStart: true`、`isFragmented: false`；**SHA-256 逐封包比對通過（視訊 90/90、音訊 131/131 完全一致）**；`<video>` 試播 `720×1280, 3.00s` 通過。 |
| **5. 已為 FastStart H.264+AAC MP4 禁止直接放行** | `sample_baseline_720x1280_h264_aac.mp4`（1,646,334 B） | 正確觸發 `reencode`（**未原封不動放行**）；輸出 1,616,146 B、`isMp4: true`、`fastStart: true`、`avc1.640c1f` (High L3.1, 8-bit 4:2:0)、`30fps`、`1.52 Mbps`、8 關鍵幀 (1.00s)、`AAC-LC 44.1kHz 93.2kbps`、`avSync.isSynced: true`；試播 `720×1280, 8.03s` 通過。 |
| **6. HEVC 無音軌影片重編與無音軌保護** | `sample_hevc_noaudio_test.mp4`（1,522,648 B） | 自動轉碼為 `avc1.640c1f` (High L3.1, 8-bit 4:2:0, 720×1280, 30fps, 1.52Mbps, 8 關鍵幀)、`fastStart: true`；**保留原無音軌特性（`audio: null`，未偽造靜音軌）**；試播 `720×1280, 8.00s` 通過。 |
| **7. 轉檔中途取消與狀態隔離** | 執行中點擊「取消」並靜置 2.5 秒 | 立即退回狀態 A，靜置後無舊結果誤跳狀態 C 或狀態 D。 |

### 既有工具回歸驗證
- `git diff main` 確認 `index.html`、`index.css`、既有 14 項 PDF 工具及 `phase0-line-video-test/` **零異動**。
- Headless Chrome 於 `file:///` 實測開啟 `index.html`、`pages/merge.html`、`pages/unlock.html`、`pages/sign.html`、`pages/compress.html`、`phase0-line-video-test/index.html` 均正常渲染。

---

## 四、誠實邊界聲明（最終 LINE 傳送待驗）

- 本開發環境無已登入之電腦版 LINE 測試帳號與私人 Flow / FFmpeg / iPhone 實測影片，故上述測試均以**合成測試片與實際瀏覽器轉檔／試播**完成。
- **「最終 LINE 傳送效果（電腦版 LINE 傳送後，接收端直接顯示影片預覽與正常播放畫面、方向及聲音，無須手機相簿二次處理）」目前標示為：最終傳送待驗**，請小緣審查程式碼與報告後，由 Bill 以實際 Flow 影片進行電腦版 LINE 最終體驗驗收。
