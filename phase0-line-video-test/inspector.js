/**
 * MP4 / ISOBMFF + H.264 SPS + AAC ASC 二進位結構與影音實測解析器
 * 用於 Phase 0 驗證輸出檔案實際參數，不以預設參數替代實測。
 */
(function (global) {
  'use strict';

  const BITSTREAM_PROFILE_NAMES = {
    66: 'Baseline',
    77: 'Main',
    88: 'Extended',
    100: 'High',
    110: 'High 10',
    122: 'High 4:2:2',
    244: 'High 4:4:4'
  };

  const CHROMA_NAMES = {
    0: 'Monochrome',
    1: '4:2:0 (yuv420p)',
    2: '4:2:2 (yuv422p)',
    3: '4:4:4 (yuv444p)'
  };

  const COLOR_PRIMARIES = {
    1: 'BT.709',
    4: 'BT.470M',
    5: 'BT.601 PAL',
    6: 'BT.601 NTSC',
    9: 'BT.2020',
    12: 'Display P3'
  };

  const TRANSFER_CHARS = {
    1: 'BT.709',
    6: 'BT.601',
    13: 'sRGB',
    14: 'BT.2020 10-bit',
    16: 'PQ (SMPTE ST 2084)',
    18: 'HLG'
  };

  const MATRIX_COEFFS = {
    0: 'RGB / Identity',
    1: 'BT.709',
    5: 'BT.601 PAL',
    6: 'BT.601 NTSC',
    9: 'BT.2020 NCL'
  };

  const AAC_SAMPLE_RATES = [
    96000, 88200, 64000, 48000, 44100, 32000,
    24000, 22050, 16000, 12000, 11025, 8000, 7350
  ];

  const AAC_OBJECT_TYPES = {
    1: 'AAC Main',
    2: 'AAC-LC',
    3: 'AAC-SSR',
    4: 'AAC-LTP',
    5: 'HE-AAC (SBR)',
    29: 'HE-AAC v2 (PS)'
  };

  function readAscii(u8, offset, len) {
    let s = '';
    for (let i = 0; i < len && offset + i < u8.length; i++) {
      s += String.fromCharCode(u8[offset + i]);
    }
    return s;
  }

  function readU16(u8, offset) {
    return (u8[offset] << 8) | u8[offset + 1];
  }

  function readU32(u8, offset) {
    return (
      (u8[offset] * 0x1000000) +
      ((u8[offset + 1] << 16) | (u8[offset + 2] << 8) | u8[offset + 3])
    );
  }

  function readU64(u8, offset) {
    const hi = readU32(u8, offset);
    const lo = readU32(u8, offset + 4);
    return hi * 4294967296 + lo;
  }

  // 解析 ISOBMFF Box 樹狀結構
  function parseBoxes(u8, start, end) {
    const boxes = [];
    let pos = start;
    while (pos + 8 <= end) {
      let size = readU32(u8, pos);
      const type = readAscii(u8, pos + 4, 4);
      let headerSize = 8;
      if (size === 1) {
        if (pos + 16 > end) break;
        size = readU64(u8, pos + 8);
        headerSize = 16;
      } else if (size === 0) {
        size = end - pos;
      }
      if (size < headerSize || pos + size > end) break;
      boxes.push({
        type,
        offset: pos,
        size,
        headerSize,
        dataStart: pos + headerSize,
        dataEnd: pos + size
      });
      pos += size;
    }
    return boxes;
  }

  // Exp-Golomb 位元串流讀取器（用於解析 H.264 SPS）
  class BitReader {
    constructor(bytes) {
      this.bytes = bytes;
      this.bitPos = 0;
    }
    bitsLeft() {
      return this.bytes.length * 8 - this.bitPos;
    }
    readBit() {
      if (this.bitPos >= this.bytes.length * 8) return 0;
      const b = (this.bytes[this.bitPos >> 3] >> (7 - (this.bitPos & 7))) & 1;
      this.bitPos++;
      return b;
    }
    readBits(n) {
      let val = 0;
      for (let i = 0; i < n; i++) {
        val = (val * 2) + this.readBit();
      }
      return val;
    }
    readUE() {
      let zeros = 0;
      while (this.bitsLeft() > 0 && this.readBit() === 0) {
        zeros++;
        if (zeros > 31) return 0;
      }
      if (zeros === 0) return 0;
      return ((1 << zeros) - 1) + this.readBits(zeros);
    }
    readSE() {
      const ue = this.readUE();
      return (ue & 1) ? ((ue + 1) >> 1) : -(ue >> 1);
    }
  }

  // 去除 H.264 emulation_prevention_three_byte (0x00 0x00 0x03 -> 0x00 0x00)
  function removeEmulationPrevention(nalu) {
    const out = [];
    for (let i = 0; i < nalu.length; i++) {
      if (i + 2 < nalu.length && nalu[i] === 0 && nalu[i + 1] === 0 && nalu[i + 2] === 3) {
        out.push(0, 0);
        i += 2;
      } else {
        out.push(nalu[i]);
      }
    }
    return new Uint8Array(out);
  }

  function parseH264SPS(spsBytes) {
    try {
      const rbsp = removeEmulationPrevention(spsBytes);
      const br = new BitReader(rbsp);
      const nalHeader = br.readBits(8);
      const nalType = nalHeader & 0x1F;
      if (nalType !== 7) return null;

      const profileIdc = br.readBits(8);
      const constraintFlags = br.readBits(8);
      const levelIdc = br.readBits(8);
      br.readUE(); // seq_parameter_set_id

      let chromaFormatIdc = 1;
      let bitDepthLuma = 8;
      let bitDepthChroma = 8;

      if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profileIdc)) {
        chromaFormatIdc = br.readUE();
        if (chromaFormatIdc === 3) {
          br.readBit(); // separate_colour_plane_flag
        }
        bitDepthLuma = br.readUE() + 8;
        bitDepthChroma = br.readUE() + 8;
        br.readBit(); // qpprime_y_zero_transform_bypass_flag
        const seqScalingMatrixPresent = br.readBit();
        if (seqScalingMatrixPresent) {
          const count = chromaFormatIdc !== 3 ? 8 : 12;
          for (let i = 0; i < count; i++) {
            const listPresent = br.readBit();
            if (listPresent) {
              const sizeOfScalingList = i < 6 ? 16 : 64;
              let lastScale = 8, nextScale = 8;
              for (let j = 0; j < sizeOfScalingList; j++) {
                if (nextScale !== 0) {
                  const delta = br.readSE();
                  nextScale = (lastScale + delta + 256) % 256;
                }
                lastScale = nextScale === 0 ? lastScale : nextScale;
              }
            }
          }
        }
      }

      br.readUE(); // log2_max_frame_num_minus4
      const picOrderCntType = br.readUE();
      if (picOrderCntType === 0) {
        br.readUE();
      } else if (picOrderCntType === 1) {
        br.readBit();
        br.readSE();
        br.readSE();
        const numRefFramesInPocCycle = br.readUE();
        for (let i = 0; i < numRefFramesInPocCycle; i++) br.readSE();
      }

      br.readUE(); // max_num_ref_frames
      br.readBit(); // gaps_in_frame_num_value_allowed_flag
      br.readUE(); // pic_width_in_mbs_minus1
      br.readUE(); // pic_height_in_map_units_minus1
      const frameMbsOnly = br.readBit();
      if (!frameMbsOnly) br.readBit();
      br.readBit(); // direct_8x8_inference_flag
      const frameCropping = br.readBit();
      if (frameCropping) {
        br.readUE(); br.readUE(); br.readUE(); br.readUE();
      }

      let vui = null;
      const vuiPresent = br.readBit();
      if (vuiPresent && br.bitsLeft() > 0) {
        vui = {};
        const aspectPresent = br.readBit();
        if (aspectPresent) {
          const aspectIdc = br.readBits(8);
          if (aspectIdc === 255) {
            br.readBits(16); br.readBits(16);
          }
        }
        if (br.readBit()) br.readBit(); // overscan
        const videoSignalTypePresent = br.readBit();
        if (videoSignalTypePresent) {
          br.readBits(3); // video_format
          vui.fullRange = br.readBit() === 1;
          const colourDescPresent = br.readBit();
          if (colourDescPresent) {
            vui.colourPrimaries = br.readBits(8);
            vui.transferCharacteristics = br.readBits(8);
            vui.matrixCoefficients = br.readBits(8);
          }
        }
      }

      return {
        profileIdc,
        profileName: BITSTREAM_PROFILE_NAMES[profileIdc] || `Profile ${profileIdc}`,
        constraintFlags,
        levelIdc,
        levelFormatted: (levelIdc / 10).toFixed(1),
        chromaFormatIdc,
        chromaName: CHROMA_NAMES[chromaFormatIdc] || `Chroma ${chromaFormatIdc}`,
        bitDepthLuma,
        bitDepthChroma,
        vui
      };
    } catch (e) {
      return null;
    }
  }

  function parseAACAudioSpecificConfig(ascBytes) {
    if (!ascBytes || ascBytes.length < 2) return null;
    const b0 = ascBytes[0];
    const b1 = ascBytes[1];
    let audioObjectType = (b0 >> 3) & 0x1F;
    let freqIdx = ((b0 & 0x07) << 1) | ((b1 >> 7) & 0x01);
    let channelConfig = (b1 >> 3) & 0x0F;
    return {
      audioObjectType,
      objectTypeName: AAC_OBJECT_TYPES[audioObjectType] || `AOT ${audioObjectType}`,
      sampleRate: AAC_SAMPLE_RATES[freqIdx] || null,
      channels: channelConfig
    };
  }

  function inspectMp4Structure(buffer) {
    const u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const topBoxes = parseBoxes(u8, 0, u8.length);
    const result = {
      isIsobmff: false,
      majorBrand: null,
      minorVersion: null,
      compatibleBrands: [],
      topBoxOrder: topBoxes.map(b => b.type),
      moovOffset: null,
      mdatOffset: null,
      fastStart: false,
      isFragmented: false,
      moofCount: 0,
      hasMvex: false,
      tracks: []
    };

    const ftyp = topBoxes.find(b => b.type === 'ftyp');
    if (ftyp && ftyp.size >= 16) {
      result.isIsobmff = true;
      result.majorBrand = readAscii(u8, ftyp.dataStart, 4);
      result.minorVersion = readU32(u8, ftyp.dataStart + 4);
      for (let p = ftyp.dataStart + 8; p + 4 <= ftyp.dataEnd; p += 4) {
        result.compatibleBrands.push(readAscii(u8, p, 4));
      }
    }

    const moov = topBoxes.find(b => b.type === 'moov');
    const mdat = topBoxes.find(b => b.type === 'mdat');
    const moofs = topBoxes.filter(b => b.type === 'moof');
    result.moovOffset = moov ? moov.offset : null;
    result.mdatOffset = mdat ? mdat.offset : null;
    result.moofCount = moofs.length;

    if (moov) {
      const moovChildren = parseBoxes(u8, moov.dataStart, moov.dataEnd);
      result.hasMvex = moovChildren.some(b => b.type === 'mvex');
      result.isFragmented = result.moofCount > 0 || result.hasMvex;
      result.fastStart = Boolean(moov && mdat && moov.offset < mdat.offset && !result.isFragmented);

      for (const trak of moovChildren.filter(b => b.type === 'trak')) {
        const trackInfo = parseTrackBox(u8, trak);
        result.tracks.push(trackInfo);
      }
    } else {
      result.isFragmented = result.moofCount > 0;
    }

    return result;
  }

  function parseTrackBox(u8, trakBox) {
    const trakChildren = parseBoxes(u8, trakBox.dataStart, trakBox.dataEnd);
    const tkhd = trakChildren.find(b => b.type === 'tkhd');
    const edts = trakChildren.find(b => b.type === 'edts');
    const mdia = trakChildren.find(b => b.type === 'mdia');

    const info = {
      handlerType: null,
      timescale: null,
      durationUnits: null,
      durationSec: null,
      hasEditList: Boolean(edts),
      sampleCount: 0,
      syncSampleCount: null,
      keyframeIntervalsSec: [],
      avgKeyframeIntervalSec: null,
      maxKeyframeIntervalSec: null,
      totalSampleBytes: 0,
      avcC: null,
      sps: null,
      colr: null,
      aacConfig: null,
      codecBoxType: null,
      tkhdMatrixRotation: 0
    };

    if (tkhd && tkhd.size >= 84) {
      const version = u8[tkhd.dataStart];
      const matrixOffset = tkhd.dataStart + (version === 1 ? 52 : 40);
      if (matrixOffset + 36 <= tkhd.dataEnd) {
        const a = (readU32(u8, matrixOffset) << 0) / 65536;
        const b = (readU32(u8, matrixOffset + 4) << 0) / 65536;
        const angle = Math.round(Math.atan2(b, a) * 180 / Math.PI);
        info.tkhdMatrixRotation = ((angle % 360) + 360) % 360;
      }
    }

    if (!mdia) return info;
    const mdiaChildren = parseBoxes(u8, mdia.dataStart, mdia.dataEnd);
    const mdhd = mdiaChildren.find(b => b.type === 'mdhd');
    const hdlr = mdiaChildren.find(b => b.type === 'hdlr');
    const minf = mdiaChildren.find(b => b.type === 'minf');

    if (mdhd && mdhd.size >= 32) {
      const version = u8[mdhd.dataStart];
      if (version === 1 && mdhd.size >= 44) {
        info.timescale = readU32(u8, mdhd.dataStart + 20);
        info.durationUnits = readU64(u8, mdhd.dataStart + 24);
      } else {
        info.timescale = readU32(u8, mdhd.dataStart + 12);
        info.durationUnits = readU32(u8, mdhd.dataStart + 16);
      }
      if (info.timescale > 0) {
        info.durationSec = info.durationUnits / info.timescale;
      }
    }

    if (hdlr && hdlr.dataStart + 12 <= hdlr.dataEnd) {
      info.handlerType = readAscii(u8, hdlr.dataStart + 8, 4); // vide / soun
    }

    if (!minf) return info;
    const minfChildren = parseBoxes(u8, minf.dataStart, minf.dataEnd);
    const stbl = minfChildren.find(b => b.type === 'stbl');
    if (!stbl) return info;

    const stblChildren = parseBoxes(u8, stbl.dataStart, stbl.dataEnd);

    // stsd
    const stsd = stblChildren.find(b => b.type === 'stsd');
    if (stsd && stsd.dataStart + 8 <= stsd.dataEnd) {
      const entryCount = readU32(u8, stsd.dataStart + 4);
      if (entryCount > 0) {
        const entries = parseBoxes(u8, stsd.dataStart + 8, stsd.dataEnd);
        if (entries.length > 0) {
          const entry = entries[0];
          info.codecBoxType = entry.type;
          if (info.handlerType === 'vide' && entry.dataStart + 78 <= entry.dataEnd) {
            const subBoxes = parseBoxes(u8, entry.dataStart + 78, entry.dataEnd);
            const avcC = subBoxes.find(b => b.type === 'avcC');
            if (avcC && avcC.dataStart + 7 <= avcC.dataEnd) {
              const profileInd = u8[avcC.dataStart + 1];
              const profileCompat = u8[avcC.dataStart + 2];
              const levelInd = u8[avcC.dataStart + 3];
              const numSps = u8[avcC.dataStart + 5] & 0x1F;
              let spsInfo = null;
              let spsOffset = avcC.dataStart + 6;
              if (numSps > 0 && spsOffset + 2 <= avcC.dataEnd) {
                const spsLen = readU16(u8, spsOffset);
                spsOffset += 2;
                if (spsOffset + spsLen <= avcC.dataEnd) {
                  spsInfo = parseH264SPS(u8.subarray(spsOffset, spsOffset + spsLen));
                }
              }
              info.avcC = {
                profileIndication: profileInd,
                profileName: BITSTREAM_PROFILE_NAMES[profileInd] || `Profile ${profileInd}`,
                profileCompat,
                levelIndication: levelInd,
                levelFormatted: (levelInd / 10).toFixed(1),
                codecString: `avc1.${profileInd.toString(16).padStart(2, '0')}${profileCompat.toString(16).padStart(2, '0')}${levelInd.toString(16).padStart(2, '0')}`
              };
              info.sps = spsInfo;
            }
            const colr = subBoxes.find(b => b.type === 'colr');
            if (colr && colr.dataStart + 10 <= colr.dataEnd) {
              const colorType = readAscii(u8, colr.dataStart, 4);
              if (colorType === 'nclx' || colorType === 'nclc') {
                const primaries = readU16(u8, colr.dataStart + 4);
                const transfer = readU16(u8, colr.dataStart + 6);
                const matrix = readU16(u8, colr.dataStart + 8);
                const fullRange = colorType === 'nclx' && colr.dataStart + 10 < colr.dataEnd
                  ? (u8[colr.dataStart + 10] & 0x80) !== 0
                  : null;
                info.colr = {
                  colorType,
                  primaries,
                  primariesName: COLOR_PRIMARIES[primaries] || `Code ${primaries}`,
                  transfer,
                  transferName: TRANSFER_CHARS[transfer] || `Code ${transfer}`,
                  matrix,
                  matrixName: MATRIX_COEFFS[matrix] || `Code ${matrix}`,
                  fullRange
                };
              }
            }
          } else if (info.handlerType === 'soun' && entry.dataStart + 28 <= entry.dataEnd) {
            const subBoxes = parseBoxes(u8, entry.dataStart + 28, entry.dataEnd);
            const esds = subBoxes.find(b => b.type === 'esds');
            if (esds) {
              for (let p = esds.dataStart + 4; p + 4 < esds.dataEnd; p++) {
                if (u8[p] === 0x05) {
                  let lenBytePos = p + 1;
                  while (lenBytePos < esds.dataEnd && (u8[lenBytePos] & 0x80)) lenBytePos++;
                  const ascStart = lenBytePos + 1;
                  if (ascStart + 2 <= esds.dataEnd) {
                    info.aacConfig = parseAACAudioSpecificConfig(u8.subarray(ascStart, esds.dataEnd));
                    break;
                  }
                }
              }
            }
          }
        }
      }
    }

    // stts
    const sampleDeltas = [];
    const stts = stblChildren.find(b => b.type === 'stts');
    if (stts && stts.dataStart + 8 <= stts.dataEnd) {
      const count = readU32(u8, stts.dataStart + 4);
      let p = stts.dataStart + 8;
      for (let i = 0; i < count && p + 8 <= stts.dataEnd; i++) {
        const sampleCount = readU32(u8, p);
        const sampleDelta = readU32(u8, p + 4);
        sampleDeltas.push({ count: sampleCount, delta: sampleDelta });
        info.sampleCount += sampleCount;
        p += 8;
      }
    }

    // stsz
    const stsz = stblChildren.find(b => b.type === 'stsz');
    if (stsz && stsz.dataStart + 12 <= stsz.dataEnd) {
      const sampleSize = readU32(u8, stsz.dataStart + 4);
      const count = readU32(u8, stsz.dataStart + 8);
      if (sampleSize > 0) {
        info.totalSampleBytes = sampleSize * count;
      } else {
        let sum = 0;
        let p = stsz.dataStart + 12;
        for (let i = 0; i < count && p + 4 <= stsz.dataEnd; i++) {
          sum += readU32(u8, p);
          p += 4;
        }
        info.totalSampleBytes = sum;
      }
    }

    // stss
    const stss = stblChildren.find(b => b.type === 'stss');
    if (stss && stss.dataStart + 8 <= stss.dataEnd && info.timescale > 0 && sampleDeltas.length > 0) {
      const count = readU32(u8, stss.dataStart + 4);
      info.syncSampleCount = count;
      const keyTimes = [];
      const syncIndices = [];
      let p = stss.dataStart + 8;
      for (let i = 0; i < count && p + 4 <= stss.dataEnd; i++) {
        syncIndices.push(readU32(u8, p));
        p += 4;
      }
      let curIdx = 1;
      let curTicks = 0;
      let syncPtr = 0;
      for (const run of sampleDeltas) {
        const runEnd = curIdx + run.count;
        while (syncPtr < syncIndices.length && syncIndices[syncPtr] < runEnd) {
          const offsetSamples = syncIndices[syncPtr] - curIdx;
          const ticks = curTicks + offsetSamples * run.delta;
          keyTimes.push(ticks / info.timescale);
          syncPtr++;
        }
        curIdx = runEnd;
        curTicks += run.count * run.delta;
      }
      if (keyTimes.length > 1) {
        for (let i = 1; i < keyTimes.length; i++) {
          info.keyframeIntervalsSec.push(keyTimes[i] - keyTimes[i - 1]);
        }
        const sum = info.keyframeIntervalsSec.reduce((a, b) => a + b, 0);
        info.avgKeyframeIntervalSec = sum / info.keyframeIntervalsSec.length;
        info.maxKeyframeIntervalSec = Math.max(...info.keyframeIntervalsSec);
      } else if (keyTimes.length === 1 && info.durationSec) {
        info.avgKeyframeIntervalSec = info.durationSec;
        info.maxKeyframeIntervalSec = info.durationSec;
      }
    }

    return info;
  }

  /**
   * 完整實測分析：結合二進位 ISOBMFF 解析與 Mediabunny 封包掃描
   */
  async function analyzeMediaBlob(blobOrFile, MediabunnyLib) {
    const buffer = await blobOrFile.arrayBuffer();
    const u8 = new Uint8Array(buffer);
    const mp4 = inspectMp4Structure(u8);

    const report = {
      fileName: blobOrFile.name || 'output.mp4',
      fileSize: blobOrFile.size,
      isMp4: mp4.isIsobmff,
      majorBrand: mp4.majorBrand,
      compatibleBrands: mp4.compatibleBrands,
      fastStart: mp4.fastStart,
      isFragmented: mp4.isFragmented,
      moovOffset: mp4.moovOffset,
      mdatOffset: mp4.mdatOffset,
      moofCount: mp4.moofCount,
      topBoxes: mp4.topBoxOrder,
      durationSec: null,
      video: null,
      audio: null,
      avSync: null,
      parseError: null
    };

    const mb = MediabunnyLib || global.Mediabunny;
    if (!mb) {
      report.parseError = 'Mediabunny 未載入';
      return report;
    }

    const input = new mb.Input({
      formats: mb.ALL_FORMATS,
      source: new mb.BlobSource(blobOrFile)
    });

    try {
      const format = await input.getFormat();
      report.containerName = format?.name || format?.mimeType || '未知容器';
      report.durationSec = await input.computeDuration();

      const vTrack = await input.getPrimaryVideoTrack();
      if (vTrack) {
        const stats = await vTrack.computePacketStats();
        const mp4VideoTrack = mp4.tracks.find(t => t.handlerType === 'vide');
        const decCfg = await vTrack.getDecoderConfig().catch(() => null);
        const firstPacket = await (new mb.EncodedPacketSink(vTrack)).getFirstPacket().catch(() => null);

        const vStart = firstPacket ? firstPacket.timestamp : null;
        const vDur = await vTrack.computeDuration().catch(() => report.durationSec);

        const sps = mp4VideoTrack?.sps || null;
        const colr = mp4VideoTrack?.colr || null;
        const avcC = mp4VideoTrack?.avcC || null;

        let colorSummary = '未標記 / 未知';
        if (sps?.vui?.colourPrimaries) {
          colorSummary = `${COLOR_PRIMARIES[sps.vui.colourPrimaries] || sps.vui.colourPrimaries} / ${TRANSFER_CHARS[sps.vui.transferCharacteristics] || sps.vui.transferCharacteristics} / ${MATRIX_COEFFS[sps.vui.matrixCoefficients] || sps.vui.matrixCoefficients} (${sps.vui.fullRange ? 'Full' : 'TV/Limited'}) [VUI]`;
        } else if (colr) {
          colorSummary = `${colr.primariesName} / ${colr.transferName} / ${colr.matrixName} (${colr.fullRange ? 'Full' : 'TV/Limited'}) [colr]`;
        } else if (decCfg?.colorSpace?.primaries) {
          colorSummary = `${decCfg.colorSpace.primaries} / ${decCfg.colorSpace.transfer} / ${decCfg.colorSpace.matrix}`;
        }

        let keyCount = mp4VideoTrack?.syncSampleCount;
        let avgKeyInt = mp4VideoTrack?.avgKeyframeIntervalSec;
        let maxKeyInt = mp4VideoTrack?.maxKeyframeIntervalSec;

        if ((keyCount === null || keyCount === undefined) && mb.EncodedPacketSink) {
          const sink = new mb.EncodedPacketSink(vTrack);
          let kt = [];
          for await (const pkt of sink.packets(undefined, undefined, { metadataOnly: true })) {
            if (pkt.type === 'key') kt.push(pkt.timestamp);
          }
          keyCount = kt.length;
          if (kt.length > 1) {
            const ints = [];
            for (let i = 1; i < kt.length; i++) ints.push(kt[i] - kt[i - 1]);
            avgKeyInt = ints.reduce((a, b) => a + b, 0) / ints.length;
            maxKeyInt = Math.max(...ints);
          } else if (kt.length === 1 && vDur) {
            avgKeyInt = vDur;
            maxKeyInt = vDur;
          }
        }

        report.video = {
          codec: vTrack.codec,
          fullCodecString: decCfg?.codec || avcC?.codecString || null,
          profile: avcC?.profileName || sps?.profileName || '未偵測',
          level: avcC?.levelFormatted || sps?.levelFormatted || '未偵測',
          chroma: sps?.chromaName || '未偵測',
          bitDepth: sps ? `${sps.bitDepthLuma}-bit` : '未偵測',
          codedWidth: vTrack.codedWidth,
          codedHeight: vTrack.codedHeight,
          displayWidth: vTrack.displayWidth,
          displayHeight: vTrack.displayHeight,
          rotation: vTrack.rotation || 0,
          fps: stats?.averagePacketRate || null,
          bitrateBps: stats?.averageBitrate || (mp4VideoTrack && vDur ? (mp4VideoTrack.totalSampleBytes * 8) / vDur : null),
          packetCount: stats?.packetCount || mp4VideoTrack?.sampleCount || null,
          durationSec: vDur,
          startTimeSec: vStart,
          keyframeCount: keyCount,
          avgKeyframeIntervalSec: avgKeyInt,
          maxKeyframeIntervalSec: maxKeyInt,
          colorSummary,
          hasEditList: mp4VideoTrack?.hasEditList || false
        };
      }

      const aTrack = await input.getPrimaryAudioTrack();
      if (aTrack) {
        const aStats = await aTrack.computePacketStats();
        const mp4AudioTrack = mp4.tracks.find(t => t.handlerType === 'soun');
        const aDecCfg = await aTrack.getDecoderConfig().catch(() => null);
        const firstAPkt = await (new mb.EncodedPacketSink(aTrack)).getFirstPacket().catch(() => null);
        const aStart = firstAPkt ? firstAPkt.timestamp : null;
        const aDur = await aTrack.computeDuration().catch(() => report.durationSec);

        report.audio = {
          codec: aTrack.codec,
          fullCodecString: aDecCfg?.codec || null,
          objectType: mp4AudioTrack?.aacConfig?.objectTypeName || (aTrack.codec === 'aac' ? 'AAC' : aTrack.codec),
          sampleRate: aTrack.sampleRate || mp4AudioTrack?.aacConfig?.sampleRate || null,
          channels: aTrack.numberOfChannels || mp4AudioTrack?.aacConfig?.channels || null,
          bitrateBps: aStats?.averageBitrate || (mp4AudioTrack && aDur ? (mp4AudioTrack.totalSampleBytes * 8) / aDur : null),
          durationSec: aDur,
          startTimeSec: aStart,
          hasEditList: mp4AudioTrack?.hasEditList || false
        };
      }

      if (report.video && report.audio) {
        const startDeltaMs = (report.video.startTimeSec !== null && report.audio.startTimeSec !== null)
          ? Math.round((report.video.startTimeSec - report.audio.startTimeSec) * 1000)
          : null;
        const durationDeltaMs = (report.video.durationSec !== null && report.audio.durationSec !== null)
          ? Math.round((report.video.durationSec - report.audio.durationSec) * 1000)
          : null;
        const endDeltaMs = (startDeltaMs !== null && durationDeltaMs !== null)
          ? startDeltaMs + durationDeltaMs
          : null;

        report.avSync = {
          hasBoth: true,
          startDeltaMs,
          durationDeltaMs,
          endDeltaMs,
          isSynced: startDeltaMs !== null && Math.abs(startDeltaMs) <= 100 && durationDeltaMs !== null && Math.abs(durationDeltaMs) <= 350
        };
      } else if (report.video && !report.audio) {
        report.avSync = {
          hasBoth: false,
          note: '無音軌（僅有視訊軌）'
        };
      }
    } catch (e) {
      report.parseError = e.message || String(e);
    } finally {
      if (typeof input.dispose === 'function') input.dispose();
    }

    return report;
  }

  global.LineVideoInspector = {
    inspectMp4Structure,
    analyzeMediaBlob
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = global.LineVideoInspector;
  }
})(typeof window !== 'undefined' ? window : globalThis);
