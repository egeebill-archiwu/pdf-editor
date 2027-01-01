# Phase 0 可行性驗證與施工報告

> 狀態：**Phase 0 獨立離線測試環境已建置完成（待真人 LINE 實測與審查核准）**  
> 邊界確認：既有 `index.html`、`index.css` 與 14 項 PDF 工具**完全未修改**。

---

## 一、交付物清單（全部獨立隔離於 `phase0-line-video-test/`）

| 項目 | 路徑 | 說明 |
|---|---|---|
| **獨立離線測試頁** | [index.html](file:///c:/Users/user/OneDrive/桌面/PDF編輯器/phase0-line-video-test/index.html) | 雙擊 `file:///` 開啟即用，包含環境偵測、A/B/C/D 對照表、4 種獨立轉檔/封裝模式、輸出二進位實測校驗及實測紀錄匯出。 |
| **MP4 / H.264 / AAC 解析器** | [inspector.js](file:///c:/Users/user/OneDrive/桌面/PDF編輯器/phase0-line-video-test/inspector.js) | 實測解析 `ftyp` Brand、`moov`/`mdat`/`moof` 偏移、H.264 SPS（Profile、Level、Bit Depth、Chroma、VUI/colr）、關鍵幀間隔、位元率與影音同步。 |
| **固定版本核心套件** | [mediabunny.min.cjs](file:///c:/Users/user/OneDrive/桌面/PDF編輯器/phase0-line-video-test/lib/mediabunny.min.cjs) | `mediabunny@1.66.8`（767,577 bytes）。 |
| **固定版本 AAC 備援** | [mediabunny-aac-encoder.min.js](file:///c:/Users/user/OneDrive/桌面/PDF編輯器/phase0-line-video-test/lib/mediabunny-aac-encoder.min.js) | `@mediabunny/aac-encoder@1.66.8`（1,133,730 bytes，內嵌 WASM）。 |
| **完整授權文件** | `licenses/mediabunny/LICENSE`、`licenses/aac-encoder/*` | 完整保留 `MPL-2.0`、`COPYING.LGPLv2.1` 與 `FFMPEG_LICENSE.md`。 |
| **Phase 0 測試樣本** | [sample_baseline_720x1280_h264_aac.mp4](file:///c:/Users/user/OneDrive/桌面/PDF編輯器/phase0-line-video-test/samples/sample_baseline_720x1280_h264_aac.mp4)<br>[sample_hevc_noaudio_test.mp4](file:///c:/Users/user/OneDrive/桌面/PDF編輯器/phase0-line-video-test/samples/sample_hevc_noaudio_test.mp4) | ① 研究基線規格測試樣本（720×1280, H.264 High L4.0, 30fps, 1.54Mbps, BT.709, AAC-LC 44.1kHz ~97kbps, FastStart）<br>② 模擬問題樣本（HEVC 無音軌、moov 在檔尾）。 |

---

## 二、本機環境實測結果（Windows / Chrome 159 `file:///` 實測）

透過實際於本機 `file:///` 協定載入測試頁，已取得以下**實測數據**：

1. **安全上下文與 Worker 支援**：
   - `window.isSecureContext` = **`true`**（確認於 `file:///` 可直接調用 WebCodecs API）。
   - `new Worker(URL.createObjectURL(blob))` = **正常運作**（實測回傳 `SUCCESS:pong`）。
2. **H.264 編解碼能力**：
   - 解碼：`avc1.640028`（H.264）**支援**；HEVC 解碼 **支援**。
   - 編碼：`avc1.640028`（High L4.0）、`avc1.64001f`（High L3.1）、`avc1.4d0028`（Main L4.0）、`avc1.42001f`（Baseline L3.1）皆回報**支援**。
3. **AAC-LC 編碼能力與重要發現**：
   - Windows 原生 `AudioEncoder`（`mp4a.40.2`, 44.1kHz, 2ch）：
     - `97000 bps`（精確 97kbps）→ **不支援（拒絕）**。
     - `96000 bps`（96kbps）→ **支援**。
     - `128000 bps`（128kbps）→ **支援**。
   - 測試頁內已實作：若原生不支援 97kbps，會於日誌明確提示改用最接近的 `96kbps`（或選用 `@mediabunny/aac-encoder` WASM 備援），並**嚴格禁止在未提示的情況下靜默捨棄音軌**。

---

## 三、合成測試樣本實測結構（`inspector.js` 實測輸出）

| 實測指標 | `sample_baseline_720x1280_h264_aac.mp4` | `sample_hevc_noaudio_test.mp4` |
|---|---|---|
| 檔案大小 / 片長 | 1.57 MB (1,644,112 B) / 8.00 s | 1.45 MB (1,522,648 B) / 8.00 s |
| MP4 Brand | `isom` `[isom, iso2, avc1, mp41]` | `isom` `[isom, iso2, mp41]` |
| FastStart / 碎片化 | **是** (`moov=32 < mdat=9965`) / 非碎片化 | **否** (`moov=1516266 > mdat=36`) / 非碎片化 |
| 視訊 Codec / String | `avc` (`avc1.640028`) | `hevc` (`hev1.1.6.L93.90`) |
| Profile / Level | **High / Level 4.0** | 未偵測（HEVC） |
| 色彩抽樣 / 色彩資訊 | `4:2:0 (yuv420p)` 8-bit / `BT.709 / BT.709 / BT.709 (TV/Limited) [VUI]` | 未標記 |
| 解析度 / 幀率 / 位元率 | 720×1280 / 30.00 fps / 1.54 Mbps | 720×1280 / 30.00 fps / 1.52 Mbps |
| 關鍵幀間隔 | 8 個（平均 1.00 s / 最大 1.00 s） | 1 個（8.00 s） |
| 音訊與同步 | `AAC-LC` 44100Hz 2ch ~97.2 kbps；起點差 23ms、長度差 0ms | **無音軌** |

---

## 四、無法於瀏覽器離線控制或驗證之參數清單

1. **MP4 Major Brand (`ftyp`)**：`Mediabunny` 非碎片化 AVC 封裝固定寫入 `isom`（相容 `isom, avc1, mp41`），無法於封裝設定直接改為 `mp42`。
2. **硬體編碼器內部 GOP / VUI / 嚴格 CBR**：WebCodecs 僅接受目標位元率與色彩提示，是否寫入完整 SPS VUI 欄位、B-frame 結構與實際平均位元率取決於系統 GPU 編碼器驅動實作，須以轉檔後的實測校驗表為準。
3. **Windows 原生 AAC 位元率粒度**：如上方實測，Windows 原生 AAC 拒絕 `97000 bps` 並支援 `96000 bps`。
4. **LINE 預覽與接收端播放結果**：本機瀏覽器無法模擬電腦版 LINE 客戶端快取、傳送入口判定與接收端手機實際播放表現，必須進行真人實測。

---

## 五、請進行真人實測與審查步驟（驗收前尚不宣稱相容）

請開啟獨立測試頁 [phase0-line-video-test/index.html](file:///c:/Users/user/OneDrive/桌面/PDF編輯器/phase0-line-video-test/index.html) 並依序執行：

1. **優先測試（釐清成因）**：將昨日 **對照組 C（LINE 成功下載樣本）** 不經轉檔直接透過電腦版 LINE 傳送，確認是否顯示影片預覽，並記錄電腦版 LINE 版本、OS 與傳送入口。
2. **對照組結構比對**：依序將對照組 **A（原始賀卡）**、**B（FFmpeg 失敗）**、**C（成功下載）**（以及若有 **D（電腦版直接成功樣本）**）載入「第 2 區」，檢視並排結構差異。
3. **分別測試模式**：
   - 使用「模式 1｜純無損重新封裝」測試 H.264+AAC 檔案（確認不重編、僅修正 FastStart）。
   - 使用「模式 2｜精確成功樣本模擬（重編）」分別測試對照組 A、B 與 `samples/` 中的樣本，確認「① 轉檔成功」及「② 格式檢查通過」後下載 MP4。
4. **LINE 雙端實測（狀態 ③ 驗收）**：將輸出檔直接由**電腦版 LINE** 傳送（**不經手機相簿二次處理**），檢查電腦版聊天室與接收端手機是否均能正常顯示縮圖預覽、完整畫面與聲音同步播放，並於第 5 區匯出實測紀錄回傳給我。

### 📉 若所有測試樣本仍無法顯示影片預覽之應對方向
若實測結果顯示即使完全符合基線規格仍變成檔案框，代表阻礙可能來自**電腦版 LINE 用戶端本身限制、快取損壞、特定版本 Bug 或 `ftyp` Brand / `elst` 細部盒結構差異**；屆時將依據您匯出的對照組比對 JSON 數據，提供實證報告並研擬：
- 針對電腦版 LINE 傳送入口與客戶端環境（如快取重設／版本差異）之具體診斷；
- 或評估於純前端追加輕量級 `ftyp` (`mp42`) 二進位後處理修正，再進行驗證（絕不憑空宣稱有效）。
