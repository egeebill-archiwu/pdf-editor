/**
 * utils.js — PDF 編輯器共用工具函式
 */

// ── 檔案大小格式化 ──
function formatFileSize(bytes) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

// ── 下載 Blob ──
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a   = document.createElement('a');
  a.href     = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 100);
}

// ── ArrayBuffer → Uint8Array ──
function toUint8Array(buffer) {
  return new Uint8Array(buffer);
}

// ── 讀取 File 為 ArrayBuffer ──
function readFileAsArrayBuffer(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload  = e => resolve(e.target.result);
    reader.onerror = () => reject(new Error('檔案讀取失敗'));
    reader.readAsArrayBuffer(file);
  });
}

// ── 讀取 File 為 DataURL ──
function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload  = e => resolve(e.target.result);
    reader.onerror = () => reject(new Error('檔案讀取失敗'));
    reader.readAsDataURL(file);
  });
}

// ── 建立 File Item DOM ──
function createFileItem(file, onRemove) {
  const item = document.createElement('div');
  item.className = 'file-item';
  item.innerHTML = `
    <span class="file-item__icon">📄</span>
    <span class="file-item__name" title="${file.name}">${file.name}</span>
    <span class="file-item__size">${formatFileSize(file.size)}</span>
    <button class="file-item__remove" title="移除" aria-label="移除 ${file.name}">✕</button>
  `;
  item.querySelector('.file-item__remove').addEventListener('click', () => {
    item.style.animation = 'fadeInUp 0.2s ease reverse';
    setTimeout(() => { item.remove(); onRemove && onRemove(); }, 180);
  });
  return item;
}

// ── 設定拖曳上傳區 ──
function setupDropzone(dropzone, input, onFiles) {
  // Click to open file dialog
  dropzone.addEventListener('click', (e) => {
    if (e.target.closest('button, a')) return;
    input.click();
  });

  // Drag events
  ['dragenter', 'dragover'].forEach(evt => {
    dropzone.addEventListener(evt, e => {
      e.preventDefault();
      dropzone.classList.add('drag-over');
    });
  });

  ['dragleave', 'drop'].forEach(evt => {
    dropzone.addEventListener(evt, e => {
      e.preventDefault();
      dropzone.classList.remove('drag-over');
    });
  });

  dropzone.addEventListener('drop', e => {
    const files = [...e.dataTransfer.files].filter(f => f.type === 'application/pdf');
    if (files.length) onFiles(files);
    else showToast('請上傳 PDF 格式的檔案', 'error');
  });

  // Input change
  input.addEventListener('change', () => {
    const files = [...input.files];
    if (files.length) onFiles(files);
    input.value = ''; // reset so same file can be re-selected
  });
}

// ── 更新進度條 ──
function setProgress(fillEl, textEl, percent, message) {
  fillEl.style.width = percent + '%';
  if (textEl) textEl.textContent = message || (Math.round(percent) + '%');
}

// ── Toast 通知 ──
let toastTimeout;
function showToast(message, type = 'info') {
  let toast = document.getElementById('__toast__');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = '__toast__';
    toast.style.cssText = `
      position: fixed; bottom: 24px; left: 50%;
      transform: translateX(-50%) translateY(80px);
      background: #1e293b; color: #f1f5f9;
      padding: 12px 20px; border-radius: 10px;
      font-size: 0.875rem; font-weight: 500;
      box-shadow: 0 8px 32px rgba(0,0,0,0.4);
      border: 1px solid rgba(255,255,255,0.08);
      z-index: 9999; transition: transform 0.3s ease;
      max-width: 360px; text-align: center;
      font-family: 'Inter', 'Noto Sans TC', sans-serif;
    `;
    document.body.appendChild(toast);
  }

  const colors = { info: '#5F83C6', error: '#ef4444', success: '#8FBC5D' };
  toast.style.borderColor = (colors[type] || colors.info) + '55';
  toast.textContent = message;
  toast.style.transform = 'translateX(-50%) translateY(0)';

  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => {
    toast.style.transform = 'translateX(-50%) translateY(80px)';
  }, 3000);
}

// ── 顯示/隱藏進度與完成 ──
function showProcessing(container) {
  const prog = container.querySelector('.progress-wrap');
  const succ = container.querySelector('.success-wrap');
  if (prog) prog.style.display = 'block';
  if (succ) succ.style.display = 'none';
}

function showSuccess(container) {
  const prog = container.querySelector('.progress-wrap');
  const succ = container.querySelector('.success-wrap');
  if (prog) prog.style.display = 'none';
  if (succ) { succ.style.display = 'block'; }
}

// ── 頁面縮圖渲染（使用 PDF.js） ──
async function renderPageThumb(pdfDoc, pageNum, width = 180) {
  const page   = await pdfDoc.getPage(pageNum);
  const vp0    = page.getViewport({ scale: 1 });
  const scale  = width / vp0.width;
  const vp     = page.getViewport({ scale });

  const canvas  = document.createElement('canvas');
  canvas.width  = vp.width;
  canvas.height = vp.height;

  await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
  return canvas;
}

// ── 步驟導引更新 ──
function setStep(steps, active) {
  steps.forEach((step, i) => {
    step.classList.remove('active', 'done');
    if (i < active)      step.classList.add('done');
    else if (i === active) step.classList.add('active');
  });
}
