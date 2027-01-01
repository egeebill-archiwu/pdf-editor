/**
 * LINE 影片轉檔核心引擎（v5.0 正式架構）
 * 100% 瀏覽器本機執行（Mediabunny 1.66.8 + WebCodecs + AAC WASM 備援 + MP4 二進位實測解析）。
 * 嚴格遵守：
 * - 不以副檔名或未經驗證的容量/片長規則強制拒收
 * - 絕不將原片未經處理/校驗原封不動輸出
 * - 無損重封裝必須逐封包比對 SHA-256 內容雜湊（不僅比對數量）
 * - 有音軌時嚴禁靜默捨棄；無音軌時不任意新增靜音軌
 * - 輸出後重新解析完整結構並實測瀏覽器可解碼預覽
 */
(function (global) {
  'use strict';

  class CancelledError extends Error {
    constructor() {
      super('已取消處理');
      this.name = 'CancelledError';
    }
  }

  class FriendlyConvertError extends Error {
    constructor(userMessage, technicalDetail) {
      super(userMessage);
      this.name = 'FriendlyConvertError';
      this.userMessage = userMessage;
      this.technicalDetail = technicalDetail || userMessage;
    }
  }

  let aacFallbackRegistered = false;

  async function sha256Hex(u8) {
    if (global.crypto && global.crypto.subtle) {
      const buf = await global.crypto.subtle.digest('SHA-256', u8);
      const arr = new Uint8Array(buf);
      let hex = '';
      for (let i = 0; i < arr.length; i++) {
        hex += arr[i].toString(16).padStart(2, '0');
      }
      return hex;
    }
    throw new FriendlyConvertError('目前無法驗證無損轉檔的完整性', '缺少 Web Crypto SHA-256，禁止以非 SHA-256 雜湊代替');
  }

  function calcTargetDimensions(dispW, dispH) {
    const isPortrait = dispH >= dispW;
    const capW = isPortrait ? 720 : 1280;
    const capH = isPortrait ? 1280 : 720;
    let w = dispW;
    let h = dispH;
    // 只縮不放（不任意升頻）
    if (w > capW || h > capH) {
      const ratio = Math.min(capW / w, capH / h);
      w = Math.round(w * ratio);
      h = Math.round(h * ratio);
    }
    w = Math.max(2, w - (w % 2));
    h = Math.max(2, h - (h % 2));
    return { width: w, height: h };
  }

  /**
   * 依據實測資料決定轉檔策略（不得將 H.264+AAC MP4 原封不動直接放行）
   */
  function chooseStrategy(srcReport) {
    const v = srcReport.video;
    const a = srcReport.audio;

    if (!v) {
      throw new FriendlyConvertError('目前無法讀取此影片格式', '檔案未包含可識別的視訊軌道');
    }

    const safeProfiles = ['Baseline', 'Main', 'High'];
    const levelNum = parseFloat(v.level);
    const hasCleanVideoStream = (
      v.codec === 'avc' &&
      safeProfiles.includes(v.profile) &&
      !isNaN(levelNum) && levelNum <= 4.1 &&
      v.bitDepth === '8-bit' &&
      v.chroma === '4:2:0 (yuv420p)' &&
      (v.rotation || 0) === 0 &&
      v.codedWidth % 2 === 0 &&
      v.codedHeight % 2 === 0 &&
      v.displayWidth <= 1920 &&
      v.displayHeight <= 1920 &&
      (v.fps || 30) <= 30.5 &&
      v.avgKeyframeIntervalSec != null && v.avgKeyframeIntervalSec <= 1.5 &&
      typeof v.colorSummary === 'string' && v.colorSummary.includes('BT.709')
    );

    const hasCleanAudioStream = (
      !a || (
        a.codec === 'aac' &&
        a.objectType === 'AAC-LC' &&
        (a.sampleRate === 44100 || a.sampleRate === 48000) &&
        (a.channels || 2) <= 2 &&
        (!srcReport.avSync || !srcReport.avSync.hasBoth || srcReport.avSync.isSynced)
      )
    );

    const needsContainerRebuild = !srcReport.isMp4 || !srcReport.fastStart || srcReport.isFragmented;

    // 只有當媒體串流已完全符合嚴格基線，且僅缺容器 FastStart/非碎片化/MP4 封裝時，才採無損重封裝。
    // 若來源已是 FastStart H.264+AAC MP4（如原始 Flow 產出檔），依實證規範絕不原封不動輸出，一律執行標準相容性重編。
    if (hasCleanVideoStream && hasCleanAudioStream && needsContainerRebuild) {
      return {
        mode: 'lossless-remux',
        reason: '影音位元流已完全符合標準，僅需重整為非碎片化 FastStart MP4'
      };
    }

    return {
      mode: 'reencode',
      reason: '需標準化視訊/音訊編碼、關鍵幀與封裝結構'
    };
  }

  async function pickVideoEncoderConfig(outW, outH, outFps, targetBitrate) {
    if (typeof VideoEncoder === 'undefined') {
      throw new FriendlyConvertError('目前的瀏覽器無法進行影片轉檔', '缺少 WebCodecs VideoEncoder');
    }
    const candidates = [
      'avc1.640028', // H.264 High Level 4.0
      'avc1.64001f', // H.264 High Level 3.1
      'avc1.4d0028', // H.264 Main Level 4.0
      'avc1.4d001f', // H.264 Main Level 3.1
      'avc1.42001f'  // H.264 Baseline Level 3.1
    ];
    for (const codec of candidates) {
      try {
        const res = await VideoEncoder.isConfigSupported({
          codec,
          width: outW,
          height: outH,
          bitrate: targetBitrate,
          framerate: outFps,
          avc: { format: 'avc' }
        });
        if (res && res.supported) {
          return {
            codec,
            width: outW,
            height: outH,
            bitrate: targetBitrate,
            framerate: outFps,
            avc: { format: 'avc' }
          };
        }
      } catch (_) {}
    }
    throw new FriendlyConvertError('目前裝置不支援標準影片編碼', '無法找到可用的 H.264 VideoEncoder 設定');
  }

  async function pickAudioEncoderPlan(mb, mbAac) {
    const bitrates = [96000, 128000];
    if (typeof AudioEncoder !== 'undefined') {
      for (const br of bitrates) {
        try {
          const sup = await AudioEncoder.isConfigSupported({
            codec: 'mp4a.40.2',
            sampleRate: 44100,
            numberOfChannels: 2,
            bitrate: br
          });
          if (sup && sup.supported) {
            return { type: 'native', bitrate: br, sampleRate: 44100, channels: 2 };
          }
        } catch (_) {}
      }
    }
    if (mbAac && typeof mbAac.registerAacEncoder === 'function') {
      if (!aacFallbackRegistered) {
        mbAac.registerAacEncoder();
        aacFallbackRegistered = true;
      }
      const canWasm = await mb.canEncodeAudio('aac').catch(() => false);
      if (canWasm) {
        return { type: 'wasm', bitrate: 96000, sampleRate: 44100, channels: 2 };
      }
    }
    throw new FriendlyConvertError(
      '目前的瀏覽器無法處理這支影片的聲音格式',
      '原生 AudioEncoder 與本機 AAC WASM 備援皆不可用，為保護音軌不予轉檔'
    );
  }

  async function resampleAudioBuffer(audioBuf, targetRate, targetChannels) {
    const outCh = Math.min(2, Math.max(1, targetChannels || audioBuf.numberOfChannels || 2));
    if (audioBuf.sampleRate === targetRate && audioBuf.numberOfChannels === outCh) {
      return audioBuf;
    }
    const len = Math.max(1, Math.ceil(audioBuf.duration * targetRate));
    const offline = new OfflineAudioContext(outCh, len, targetRate);
    const src = offline.createBufferSource();
    src.buffer = audioBuf;
    src.connect(offline.destination);
    src.start(0);
    return await offline.startRendering();
  }

  async function runLosslessRemux(file, srcReport, mb, checkCancelled, onProgress) {
    const input = new mb.Input({ formats: mb.ALL_FORMATS, source: new mb.BlobSource(file) });
    const sourceVideoDigests = [];
    const sourceAudioDigests = [];

    try {
      const vTrack = await input.getPrimaryVideoTrack();
      const aTrack = await input.getPrimaryAudioTrack();
      const decVideoCfg = await vTrack.getDecoderConfig();
      const decAudioCfg = aTrack ? await aTrack.getDecoderConfig() : null;

      const output = new mb.Output({
        format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }),
        target: new mb.BufferTarget()
      });

      const vOut = new mb.EncodedVideoPacketSource('avc');
      output.addVideoTrack(vOut, { rotation: vTrack.rotation || 0 });

      let aOut = null;
      if (aTrack) {
        aOut = new mb.EncodedAudioPacketSource('aac');
        output.addAudioTrack(aOut);
      }

      await output.start();
      checkCancelled();

      const totalV = srcReport.video.packetCount || 1;
      const vSink = new mb.EncodedPacketSink(vTrack);
      let firstV = true;
      let vIdx = 0;

      for await (const pkt of vSink.packets()) {
        checkCancelled();
        const bytes = pkt.data;
        const hash = await sha256Hex(bytes);
        sourceVideoDigests.push({ len: bytes.byteLength, hash });
        await vOut.add(pkt, firstV ? { decoderConfig: decVideoCfg } : undefined);
        firstV = false;
        vIdx++;
        if (vIdx % 10 === 0 || vIdx === totalV) {
          onProgress(15 + Math.round((vIdx / totalV) * 50), '正在最佳化影片封裝…');
        }
      }

      if (aTrack && aOut) {
        const aSink = new mb.EncodedPacketSink(aTrack);
        let firstA = true;
        for await (const apkt of aSink.packets()) {
          checkCancelled();
          const bytes = apkt.data;
          const hash = await sha256Hex(bytes);
          sourceAudioDigests.push({ len: bytes.byteLength, hash });
          await aOut.add(apkt, firstA ? { decoderConfig: decAudioCfg } : undefined);
          firstA = false;
        }
      }

      checkCancelled();
      onProgress(78, '正在寫入標準 MP4 格式…');
      await output.finalize();
      checkCancelled();

      return {
        blob: new Blob([output.target.buffer], { type: 'video/mp4' }),
        mode: 'lossless-remux',
        sourceVideoDigests,
        sourceAudioDigests
      };
    } finally {
      input.dispose();
    }
  }

  async function runReencode(file, srcReport, mb, mbAac, checkCancelled, onProgress) {
    const { width: outW, height: outH } = calcTargetDimensions(
      srcReport.video.displayWidth,
      srcReport.video.displayHeight
    );
    const srcFps = srcReport.video.fps || 30;
    const outFps = Math.max(1, Math.min(30, srcFps));
    const pixelScale = (outW * outH * outFps) / (720 * 1280 * 30);
    const targetBitrate = Math.round(Math.max(450000, Math.min(2000000, 1530000 * Math.max(0.35, pixelScale))));

    const vConfig = await pickVideoEncoderConfig(outW, outH, outFps, targetBitrate);
    const hasSrcAudio = Boolean(srcReport.audio);
    const audioPlan = hasSrcAudio ? await pickAudioEncoderPlan(mb, mbAac) : null;

    const input = new mb.Input({ formats: mb.ALL_FORMATS, source: new mb.BlobSource(file) });
    let encoder = null;
    let aEnc = null;

    try {
      const vTrack = await input.getPrimaryVideoTrack();
      const aTrack = hasSrcAudio ? await input.getPrimaryAudioTrack() : null;

      // 確認瀏覽器確實能解碼此影片與音訊
      const canDecV = await vTrack.canDecode().catch(() => false);
      if (!canDecV) {
        throw new FriendlyConvertError('目前無法讀取此影片格式', '瀏覽器不支援解碼此來源視訊軌');
      }
      if (aTrack) {
        const canDecA = await aTrack.canDecode().catch(() => false);
        if (!canDecA) {
          throw new FriendlyConvertError('目前無法讀取這支影片的聲音格式', '瀏覽器不支援解碼此來源音訊軌');
        }
      }

      const duration = srcReport.video.durationSec || srcReport.durationSec || await input.computeDuration();
      if (!duration || !isFinite(duration) || duration <= 0) {
        throw new FriendlyConvertError('目前無法讀取此影片格式', '影片長度無效或檔案已損壞');
      }

      const output = new mb.Output({
        format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }),
        target: new mb.BufferTarget()
      });

      const vOut = new mb.EncodedVideoPacketSource('avc');
      output.addVideoTrack(vOut, { rotation: 0 });

      let aOutSampleSource = null;
      let aOutPacketSource = null;
      if (hasSrcAudio) {
        if (audioPlan.type === 'wasm') {
          aOutSampleSource = new mb.AudioBufferSource({ codec: 'aac', bitrate: audioPlan.bitrate });
          output.addAudioTrack(aOutSampleSource);
        } else {
          aOutPacketSource = new mb.EncodedAudioPacketSource('aac');
          output.addAudioTrack(aOutPacketSource);
        }
      }

      await output.start();
      checkCancelled();

      const canvas = document.createElement('canvas');
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext('2d');

      const encodedQueue = [];
      let encError = null;
      encoder = new VideoEncoder({
        output: (chunk, meta) => {
          const pkt = mb.EncodedPacket.fromEncodedChunk(chunk);
          const clonedMeta = meta ? { ...meta } : {};
          if (clonedMeta.decoderConfig) {
            clonedMeta.decoderConfig = {
              ...clonedMeta.decoderConfig,
              colorSpace: {
                primaries: 'bt709',
                transfer: 'bt709',
                matrix: 'bt709',
                fullRange: false
              }
            };
          }
          encodedQueue.push({ pkt, meta: clonedMeta });
        },
        error: (e) => { encError = e; }
      });

      encoder.configure(vConfig);

      const vSink = new mb.VideoSampleSink(vTrack);
      const frameStepUs = Math.round(1e6 / outFps);
      const keyEveryFrames = Math.max(1, Math.round(outFps)); // 約 1 秒一個關鍵幀
      const totalTargetFrames = Math.max(1, Math.round(duration * outFps));
      const startTime = Math.max(0, srcReport.video.startTimeSec || 0);

      const timestamps = [];
      for (let i = 0; i < totalTargetFrames; i++) {
        timestamps.push(startTime + i / outFps);
      }

      let frameIdx = 0;
      for await (const sample of vSink.samplesAtTimestamps(timestamps)) {
        checkCancelled();
        if (encError) throw encError;
        if (!sample) {
          frameIdx++;
          continue;
        }
        try {
          ctx.clearRect(0, 0, outW, outH);
          sample.drawWithFit(ctx, { fit: 'contain' });
        } finally {
          sample.close();
        }

        const tsUs = frameIdx * frameStepUs;
        const vf = new VideoFrame(canvas, { timestamp: tsUs, duration: frameStepUs });
        try {
          encoder.encode(vf, { keyFrame: (frameIdx % keyEveryFrames === 0) });
        } finally {
          vf.close();
        }

        while (encoder.encodeQueueSize > 8) {
          checkCancelled();
          await new Promise(r => setTimeout(r, 10));
        }
        while (encodedQueue.length > 0) {
          const item = encodedQueue.shift();
          await vOut.add(item.pkt, item.meta);
        }

        frameIdx++;
        if (frameIdx % 4 === 0 || frameIdx === timestamps.length) {
          onProgress(12 + Math.round((frameIdx / timestamps.length) * (hasSrcAudio ? 56 : 70)), '正在轉檔…');
        }
      }

      checkCancelled();
      await encoder.flush();
      encoder.close();
      encoder = null;
      if (encError) throw encError;
      while (encodedQueue.length > 0) {
        const item = encodedQueue.shift();
        await vOut.add(item.pkt, item.meta);
      }

      if (hasSrcAudio && aTrack) {
        onProgress(72, '正在處理聲音軌道…');
        const aBufSink = new mb.AudioBufferSink(aTrack);
        let decodedAudioChunks = 0;

        if (audioPlan.type === 'wasm' && aOutSampleSource) {
          for await (const wrapped of aBufSink.buffers()) {
            checkCancelled();
            const resampled = await resampleAudioBuffer(wrapped.buffer, 44100, 2);
            await aOutSampleSource.add(resampled);
            decodedAudioChunks++;
          }
        } else if (aOutPacketSource) {
          const aQueue = [];
          let aErr = null;
          aEnc = new AudioEncoder({
            output: (chunk, meta) => aQueue.push({ pkt: mb.EncodedPacket.fromEncodedChunk(chunk), meta }),
            error: (e) => { aErr = e; }
          });
          aEnc.configure({
            codec: 'mp4a.40.2',
            sampleRate: 44100,
            numberOfChannels: 2,
            bitrate: audioPlan.bitrate
          });

          let totalEncodedFrames = 0;
          for await (const wrapped of aBufSink.buffers()) {
            checkCancelled();
            if (aErr) throw aErr;
            const resampled = await resampleAudioBuffer(wrapped.buffer, 44100, 2);
            const len = resampled.length;
            const chCount = resampled.numberOfChannels;
            const planar = new Float32Array(len * chCount);
            for (let c = 0; c < chCount; c++) {
              planar.set(resampled.getChannelData(c), c * len);
            }
            const ad = new AudioData({
              format: 'f32-planar',
              sampleRate: 44100,
              numberOfFrames: len,
              numberOfChannels: chCount,
              timestamp: Math.round((totalEncodedFrames / 44100) * 1e6),
              data: planar
            });
            try {
              aEnc.encode(ad);
            } finally {
              ad.close();
            }
            totalEncodedFrames += len;
            decodedAudioChunks++;
          }

          checkCancelled();
          await aEnc.flush();
          aEnc.close();
          aEnc = null;
          if (aErr) throw aErr;
          for (const item of aQueue) {
            await aOutPacketSource.add(item.pkt, item.meta);
          }
        }

        if (decodedAudioChunks === 0) {
          throw new FriendlyConvertError('目前無法讀取這支影片的聲音內容', '來源音訊軌無法解碼出樣本');
        }
      }

      checkCancelled();
      onProgress(86, '正在封裝檔案…');
      await output.finalize();
      checkCancelled();

      return {
        blob: new Blob([output.target.buffer], { type: 'video/mp4' }),
        mode: 'reencode',
        targetConfig: { width: outW, height: outH, fps: outFps, videoCodec: vConfig.codec, audioPlan }
      };
    } finally {
      if (encoder && encoder.state !== 'closed') {
        try { encoder.close(); } catch (_) {}
      }
      if (aEnc && aEnc.state !== 'closed') {
        try { aEnc.close(); } catch (_) {}
      }
      input.dispose();
    }
  }

  /**
   * 審查意見 3：無損封裝逐封包 SHA-256 內容比對驗證（不僅比對數量）
   */
  async function verifyLosslessPackets(outBlob, sourceVideoDigests, sourceAudioDigests, mb) {
    const input = new mb.Input({ formats: mb.ALL_FORMATS, source: new mb.BlobSource(outBlob) });
    try {
      const vTrack = await input.getPrimaryVideoTrack();
      const aTrack = await input.getPrimaryAudioTrack();
      if (!vTrack) throw new Error('輸出缺少視訊軌');

      const outVideoDigests = [];
      const vSink = new mb.EncodedPacketSink(vTrack);
      for await (const pkt of vSink.packets()) {
        outVideoDigests.push({ len: pkt.data.byteLength, hash: await sha256Hex(pkt.data) });
      }
      if (outVideoDigests.length !== sourceVideoDigests.length) {
        throw new Error(`無損視訊封包數不一致 (${outVideoDigests.length} vs ${sourceVideoDigests.length})`);
      }
      for (let i = 0; i < outVideoDigests.length; i++) {
        if (outVideoDigests[i].len !== sourceVideoDigests[i].len || outVideoDigests[i].hash !== sourceVideoDigests[i].hash) {
          throw new Error(`無損視訊第 ${i} 個封包位元內容不一致，疑似發生重編或毀損`);
        }
      }

      const outAudioDigests = [];
      if (aTrack) {
        const aSink = new mb.EncodedPacketSink(aTrack);
        for await (const pkt of aSink.packets()) {
          outAudioDigests.push({ len: pkt.data.byteLength, hash: await sha256Hex(pkt.data) });
        }
      }
      if (outAudioDigests.length !== sourceAudioDigests.length) {
        throw new Error(`無損音訊封包數不一致 (${outAudioDigests.length} vs ${sourceAudioDigests.length})`);
      }
      for (let i = 0; i < outAudioDigests.length; i++) {
        if (outAudioDigests[i].len !== sourceAudioDigests[i].len || outAudioDigests[i].hash !== sourceAudioDigests[i].hash) {
          throw new Error(`無損音訊第 ${i} 個封包位元內容不一致`);
        }
      }

      return {
        verified: true,
        videoPacketsMatched: outVideoDigests.length,
        audioPacketsMatched: outAudioDigests.length
      };
    } finally {
      input.dispose();
    }
  }

  /**
   * 實際瀏覽器試播驗證（檢查影片確實可被 <video> 解碼畫面）
   */
  function verifyBrowserPlayback(blob, checkCancelled) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const vid = document.createElement('video');
      vid.muted = true;
      vid.playsInline = true;
      vid.preload = 'auto';

      let settled = false;
      const cleanup = () => {
        vid.removeAttribute('src');
        vid.load();
        URL.revokeObjectURL(url);
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new FriendlyConvertError('轉檔後的影片無法正常預覽', '瀏覽器試播載入逾時'));
      }, 6000);

      vid.onloadeddata = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const ok = vid.videoWidth > 0 && vid.videoHeight > 0 && isFinite(vid.duration) && vid.duration > 0 && !vid.error;
        const info = { videoWidth: vid.videoWidth, videoHeight: vid.videoHeight, duration: vid.duration };
        cleanup();
        try { checkCancelled(); } catch (e) { reject(e); return; }
        if (ok) resolve(info);
        else reject(new FriendlyConvertError('轉檔後的影片無法正常預覽', '試播解析尺寸或長度無效'));
      };

      vid.onerror = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const errMsg = vid.error ? `MediaError ${vid.error.code}` : '未知播放錯誤';
        cleanup();
        reject(new FriendlyConvertError('轉檔後的影片無法正常預覽', errMsg));
      };

      vid.src = url;
    });
  }

  /**
   * 全面輸出檔案實測校驗
   */
  async function verifyOutput(srcReport, runResult, mb, inspector, checkCancelled) {
    const outReport = await inspector.analyzeMediaBlob(runResult.blob, mb);
    checkCancelled();

    if (outReport.parseError) {
      throw new FriendlyConvertError('無法驗證輸出影片格式', outReport.parseError);
    }
    if (!outReport.isMp4 || !outReport.fastStart || outReport.isFragmented) {
      throw new FriendlyConvertError('輸出檔案封裝結構不符合標準 MP4', `fastStart=${outReport.fastStart}, fragmented=${outReport.isFragmented}`);
    }

    const v = outReport.video;
    if (!v || v.codec !== 'avc' || v.bitDepth !== '8-bit' || v.chroma !== '4:2:0 (yuv420p)') {
      throw new FriendlyConvertError('輸出視訊編碼驗證未通過', `實際輸出：${v ? `${v.codec} ${v.bitDepth} ${v.chroma}` : '無視訊'}`);
    }
    if (v.codedWidth % 2 !== 0 || v.codedHeight % 2 !== 0 || (v.rotation || 0) !== 0) {
      throw new FriendlyConvertError('輸出畫面尺寸或方向驗證未通過', `${v.codedWidth}×${v.codedHeight}, rotation=${v.rotation}`);
    }
    if (!v.fps || v.fps <= 0 || !v.keyframeCount || v.keyframeCount < 1) {
      throw new FriendlyConvertError('輸出影片幀率或關鍵幀異常', `fps=${v.fps}, keyframes=${v.keyframeCount}`);
    }

    // 比對實際時間長度，不將可載入首幀的截斷影片視為合格。
    const allowedVideoDelta = Math.max(0.12, 2 / v.fps);
    if (!Number.isFinite(srcReport.video.durationSec) || !Number.isFinite(v.durationSec) ||
        Math.abs(v.durationSec - srcReport.video.durationSec) > allowedVideoDelta) {
      throw new FriendlyConvertError('轉檔後影片長度與原片不一致', `來源 ${srcReport.video.durationSec}s / 輸出 ${v.durationSec}s`);
    }
    if (!['Baseline', 'Main', 'High'].includes(v.profile) || !Number.isFinite(parseFloat(v.level)) ||
        parseFloat(v.level) > 4.1 || v.fps > 30.5) {
      throw new FriendlyConvertError('輸出影片未符合本機標準化設定', `profile=${v.profile}, level=${v.level}, fps=${v.fps}`);
    }
    if (runResult.mode === 'reencode') {
      const target = runResult.targetConfig;
      if (!target || v.displayWidth !== target.width || v.displayHeight !== target.height ||
          Math.abs(v.fps - target.fps) > 0.5) {
        throw new FriendlyConvertError('輸出尺寸或幀率與轉檔設定不一致', '實際輸出未達標準化目標');
      }
      if (v.durationSec > 1.5 && (!Number.isFinite(v.maxKeyframeIntervalSec) ||
          v.maxKeyframeIntervalSec > 1.5)) {
        throw new FriendlyConvertError('輸出影片關鍵幀驗證未通過', `max GOP=${v.maxKeyframeIntervalSec}`);
      }
    }

    // 音軌完整性驗證：有原音軌時必須存在且為 AAC
    if (srcReport.audio) {
      if (!outReport.audio || outReport.audio.codec !== 'aac') {
        throw new FriendlyConvertError('音訊保留驗證失敗，已中止輸出', `預期 AAC，實際為 ${outReport.audio ? outReport.audio.codec : '無音軌'}`);
      }
      const a = outReport.audio;
      if (a.objectType !== 'AAC-LC' || ![44100, 48000].includes(a.sampleRate) ||
          !Number.isInteger(a.channels) || a.channels < 1 || a.channels > 2) {
        throw new FriendlyConvertError('輸出聲音格式驗證未通過', `${a.objectType}, ${a.sampleRate}Hz, ${a.channels}ch`);
      }
      if (!Number.isFinite(srcReport.audio.durationSec) || !Number.isFinite(a.durationSec) ||
          Math.abs(a.durationSec - srcReport.audio.durationSec) > 0.35) {
        throw new FriendlyConvertError('轉檔後聲音長度與原片不一致', `來源 ${srcReport.audio.durationSec}s / 輸出 ${a.durationSec}s`);
      }
      if (runResult.mode === 'reencode' &&
          (a.sampleRate !== runResult.targetConfig.audioPlan?.sampleRate ||
           a.channels !== runResult.targetConfig.audioPlan?.channels)) {
        throw new FriendlyConvertError('輸出聲音格式與轉檔設定不一致', '實際取樣率或聲道未達目標');
      }
      if (!outReport.avSync || !outReport.avSync.hasBoth || !outReport.avSync.isSynced) {
        throw new FriendlyConvertError('聲音與畫面同步驗證異常', `起點差 ${outReport.avSync?.startDeltaMs}ms, 長度差 ${outReport.avSync?.durationDeltaMs}ms`);
      }
    } else if (outReport.audio) {
      throw new FriendlyConvertError('輸出檔案產生非預期的音訊軌', '原始無音訊但輸出含音訊');
    }

    let losslessVerify = null;
    if (runResult.mode === 'lossless-remux') {
      losslessVerify = await verifyLosslessPackets(
        runResult.blob,
        runResult.sourceVideoDigests,
        runResult.sourceAudioDigests,
        mb
      );
    }

    const playbackInfo = await verifyBrowserPlayback(runResult.blob, checkCancelled);

    return {
      outReport,
      losslessVerify,
      playbackInfo
    };
  }

  /**
   * 單一公開入口：自動分析、決策、轉換、實測校驗並回傳成果
   */
  async function processVideoFile(file, options) {
    const mb = global.Mediabunny;
    const mbAac = global.MediabunnyAacEncoder;
    const inspector = global.LineVideoInspector;
    const isCancelled = (options && options.isCancelled) || (() => false);
    const onProgress = (options && options.onProgress) || (() => {});

    const checkCancelled = () => {
      if (isCancelled()) throw new CancelledError();
    };

    if (!mb || !inspector) {
      throw new FriendlyConvertError('系統尚未載入完成，請重新整理頁面後再試', '缺少 Mediabunny 或 Inspector');
    }

    checkCancelled();
    onProgress(null, '正在檢查影片…');

    let srcReport;
    try {
      srcReport = await inspector.analyzeMediaBlob(file, mb);
    } catch (e) {
      throw new FriendlyConvertError('目前無法讀取此影片格式', e.message || String(e));
    }

    checkCancelled();
    if (srcReport.parseError && !srcReport.video) {
      throw new FriendlyConvertError('目前無法讀取此影片格式', srcReport.parseError);
    }
    if (!srcReport.video) {
      throw new FriendlyConvertError('這不是可處理的影片檔案', '檔案內不含視訊軌道');
    }

    const strategy = chooseStrategy(srcReport);
    let runResult;

    try {
      if (strategy.mode === 'lossless-remux') {
        runResult = await runLosslessRemux(file, srcReport, mb, checkCancelled, onProgress);
      } else {
        runResult = await runReencode(file, srcReport, mb, mbAac, checkCancelled, onProgress);
      }
    } catch (err) {
      if (err instanceof CancelledError || err instanceof FriendlyConvertError) throw err;
      throw new FriendlyConvertError('影片轉換過程中發生錯誤', err && err.message ? err.message : String(err));
    }

    checkCancelled();
    onProgress(92, '正在驗證影片品質與格式…');

    const verification = await verifyOutput(srcReport, runResult, mb, inspector, checkCancelled);
    checkCancelled();
    onProgress(100, '完成');

    const baseName = (file.name || 'video').replace(/\.[^.]+$/, '');
    return {
      outputBlob: runResult.blob,
      outputFileName: `${baseName}_LINE.mp4`,
      strategy,
      srcReport,
      outReport: verification.outReport,
      losslessVerify: verification.losslessVerify,
      playbackInfo: verification.playbackInfo
    };
  }

  global.LineVideoEngine = {
    processVideoFile,
    chooseStrategy,
    CancelledError,
    FriendlyConvertError
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = global.LineVideoEngine;
  }
})(typeof window !== 'undefined' ? window : globalThis);
