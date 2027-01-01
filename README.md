# 個人專屬 PDF 工具箱 & LINE 影片轉檔（Phase 0 研究驗證）

100% 純網頁本機執行（Client-side Only），無後端伺服器、不連外部 API、不上傳使用者檔案。

## 🔗 線上連結（GitHub Pages）

- **首頁總覽**：https://egeebill-archiwu.github.io/pdf-editor/
- **Phase 0｜LINE 影片轉檔獨立測試頁**：https://egeebill-archiwu.github.io/pdf-editor/phase0-line-video-test/

## 📂 重點審查文件（供技術審查）

- **v4.1 執行計畫書**：[docs/implementation_plan_v4_1.md](docs/implementation_plan_v4_1.md)
- **Phase 0 可行性驗證報告**：[docs/phase0_feasibility_report.md](docs/phase0_feasibility_report.md)
- **Phase 0 測試頁原始碼**：[phase0-line-video-test/index.html](phase0-line-video-test/index.html)
- **MP4 / H.264 / AAC 二進位結構實測解析器**：[phase0-line-video-test/inspector.js](phase0-line-video-test/inspector.js)
- **固定版本依賴與授權**：
  - `mediabunny@1.66.8`（`MPL-2.0`）：[phase0-line-video-test/licenses/mediabunny/LICENSE](phase0-line-video-test/licenses/mediabunny/LICENSE)
  - `@mediabunny/aac-encoder@1.66.8`（`MPL-2.0` / `LGPLv2.1`）：[phase0-line-video-test/licenses/aac-encoder/LICENSE](phase0-line-video-test/licenses/aac-encoder/LICENSE)

## 🛠️ 目前功能清單

- **既有 14 項 PDF 工具**（`pages/`）：合併、拆分、提取、移除、整理、旋轉、PDF 轉 JPG、JPG 轉 PDF、壓縮、頁碼、浮水印、加密、解鎖、簽名
- **Phase 0 獨立驗證區**（`phase0-line-video-test/`）：用於對照組 A/B/C/D 結構分析、純無損重封裝與重新編碼實測、輸出檔二進位校驗（尚待真人電腦版 LINE 實測與正式整合核准）
