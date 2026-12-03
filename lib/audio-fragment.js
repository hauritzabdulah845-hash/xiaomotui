'use strict';
/**
 * 智讯云播 · 碎音频切片与二创引擎（零第三方依赖；若系统装有 ffmpeg 可额外直解 MP3/M4A）
 * ─────────────────────────────────────────────────────────────
 * 补齐同行「星辰语音」抗声纹与重复度检测核心链路：
 *   1. 长音频上传落盘 + 按 5–10s（可配）在静音气口自动切分成多条独立可播 .wav 片段；
 *   2. 支持 ±20% 时长抖动，消除等长切片的机械节奏；
 *   3. 支持「碎音频二创」：敏感词过滤 + 片段重组 + 随机微停顿 + 轻微幅度/淡入淡出变换；
 *   4. 纯 Node.js 解析/封装标准 RIFF/WAVE PCM，无 ffmpeg 环境照样可用；有 ffmpeg 时自动兼容更多编码格式。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ALLOWED_EXT = ['wav', 'mp3', 'm4a', 'aac', 'ogg', 'webm'];

let _ffmpegCache = null;
function hasFfmpeg(forceCheck) {
  if (_ffmpegCache !== null && !forceCheck) return _ffmpegCache;
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 2000 });
    _ffmpegCache = true;
  } catch (e) {
    _ffmpegCache = false;
  }
  return _ffmpegCache;
}

function fragmentDir(dataDir) {
  const dir = path.join(String(dataDir || path.join(__dirname, '..', 'data')), 'audio-fragments');
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { /* ignore */ }
  return dir;
}

function fragmentUrl(file) {
  return '/api/live/fragments/' + encodeURIComponent(path.basename(String(file || '')));
}

function safeExt(name) {
  const ext = String(path.extname(String(name || '')) || '').toLowerCase().replace(/^\./, '');
  return ALLOWED_EXT.includes(ext) ? ext : 'wav';
}

/* ------------------------------------------------------------------ */
/* 纯 JS RIFF/WAVE PCM 解析与构建                                      */
/* ------------------------------------------------------------------ */

function parseWav(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;

  let offset = 12;
  let fmt = null;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    const next = bodyStart + size + (size % 2);
    if (bodyStart > buf.length) break;

    if (id === 'fmt ' && size >= 16 && bodyStart + 16 <= buf.length) {
      const audioFormat = buf.readUInt16LE(bodyStart);
      const channels = buf.readUInt16LE(bodyStart + 2);
      const sampleRate = buf.readUInt32LE(bodyStart + 4);
      const byteRate = buf.readUInt32LE(bodyStart + 8);
      const blockAlign = buf.readUInt16LE(bodyStart + 12);
      const bitsPerSample = buf.readUInt16LE(bodyStart + 14);
      fmt = { audioFormat, channels, sampleRate, byteRate, blockAlign, bitsPerSample };
    } else if (id === 'data') {
      dataOffset = bodyStart;
      dataSize = Math.min(size, buf.length - bodyStart);
      break;
    }
    offset = next > offset ? next : (offset + 8);
  }

  if (!fmt || dataOffset < 0 || !fmt.channels || !fmt.sampleRate || !fmt.blockAlign) return null;
  if (fmt.audioFormat !== 1) return null; // 仅支持标准 PCM（16/24/32/8-bit）

  const pcm = buf.subarray(dataOffset, dataOffset + dataSize);
  const alignedSize = pcm.length - (pcm.length % fmt.blockAlign);
  const data = pcm.subarray(0, alignedSize);
  const byteRate = fmt.byteRate || (fmt.sampleRate * fmt.blockAlign);
  const totalMs = byteRate > 0 ? Math.round((data.length / byteRate) * 1000) : 0;

  return Object.assign({}, fmt, {
    byteRate,
    data,
    totalMs,
  });
}

function buildWav(pcmData, fmt) {
  const channels = Number(fmt.channels) || 1;
  const sampleRate = Number(fmt.sampleRate) || 16000;
  const bitsPerSample = Number(fmt.bitsPerSample) || 16;
  const blockAlign = Number(fmt.blockAlign) || (channels * (bitsPerSample / 8));
  const byteRate = sampleRate * blockAlign;
  const dataLen = pcmData.length - (pcmData.length % blockAlign);

  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 4, 'ascii');
  header.writeUInt32LE(36 + dataLen, 4);
  header.write('WAVE', 8, 4, 'ascii');
  header.write('fmt ', 12, 4, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 4, 'ascii');
  header.writeUInt32LE(dataLen, 40);

  return Buffer.concat([header, pcmData.subarray(0, dataLen)]);
}

/** 读取某个采样点的归一化幅度 [-1, 1] */
function readNormalizedSample(data, byteOffset, bitsPerSample) {
  if (bitsPerSample === 16) return data.readInt16LE(byteOffset) / 32768;
  if (bitsPerSample === 8) return (data.readUInt8(byteOffset) - 128) / 128;
  if (bitsPerSample === 32) return data.readInt32LE(byteOffset) / 2147483648;
  if (bitsPerSample === 24) {
    const b0 = data[byteOffset];
    const b1 = data[byteOffset + 1];
    const b2 = data[byteOffset + 2];
    let val = b0 | (b1 << 8) | (b2 << 16);
    if (val & 0x800000) val |= ~0xffffff;
    return val / 8388608;
  }
  return 0;
}

/** 写入缩放后的 16-bit PCM（微调音量与边缘 12ms 淡入淡出，消除切片喀嚓声） */
function transformPcm16(pcm, fmt, opts) {
  if (fmt.bitsPerSample !== 16) return Buffer.from(pcm);
  const o = opts || {};
  const gain = Number.isFinite(Number(o.gain)) ? Number(o.gain) : 1;
  const fadeSamples = Math.min(
    Math.floor((pcm.length / fmt.blockAlign) / 4),
    Math.round((Number(o.fadeMs) || 12) * fmt.sampleRate / 1000)
  );
  const totalFrames = Math.floor(pcm.length / fmt.blockAlign);
  const out = Buffer.from(pcm);
  for (let f = 0; f < totalFrames; f++) {
    let mult = gain;
    if (fadeSamples > 0) {
      if (f < fadeSamples) mult *= f / fadeSamples;
      else if (f >= totalFrames - fadeSamples) mult *= (totalFrames - 1 - f) / fadeSamples;
    }
    for (let ch = 0; ch < fmt.channels; ch++) {
      const pos = f * fmt.blockAlign + ch * 2;
      const v = Math.round(out.readInt16LE(pos) * mult);
      out.writeInt16LE(Math.max(-32768, Math.min(32767, v)), pos);
    }
  }
  return out;
}

/**
 * 在目标切分点附近搜索能量最低的静音气口帧，避免生硬切在字中间。
 */
function findLowestEnergyOffset(wav, targetByte, searchRadiusBytes) {
  const frameMs = 50;
  const frameSamples = Math.max(1, Math.round(wav.sampleRate * frameMs / 1000));
  const bytesPerSample = Math.max(1, Math.round(wav.bitsPerSample / 8));
  const frameBytes = frameSamples * wav.blockAlign;
  const lo = Math.max(0, Math.floor((targetByte - searchRadiusBytes) / wav.blockAlign) * wav.blockAlign);
  const hi = Math.min(wav.data.length - frameBytes, Math.floor((targetByte + searchRadiusBytes) / wav.blockAlign) * wav.blockAlign);
  if (hi <= lo) return Math.min(wav.data.length, Math.max(0, Math.floor(targetByte / wav.blockAlign) * wav.blockAlign));

  let bestPos = Math.floor(targetByte / wav.blockAlign) * wav.blockAlign;
  let bestRms = Infinity;
  const stride = Math.max(wav.blockAlign, Math.floor(frameBytes / 2 / wav.blockAlign) * wav.blockAlign);

  for (let pos = lo; pos <= hi; pos += stride) {
    let sum = 0;
    let cnt = 0;
    const sampleStep = Math.max(1, Math.floor(frameSamples / 20));
    for (let s = 0; s < frameSamples; s += sampleStep) {
      const byteOff = pos + s * wav.blockAlign;
      if (byteOff + bytesPerSample > wav.data.length) break;
      const amp = readNormalizedSample(wav.data, byteOff, wav.bitsPerSample);
      sum += amp * amp;
      cnt++;
    }
    const rms = cnt ? Math.sqrt(sum / cnt) : 1;
    if (rms < bestRms) {
      bestRms = rms;
      bestPos = pos + Math.floor(frameBytes / 2 / wav.blockAlign) * wav.blockAlign;
    }
  }
  return Math.min(wav.data.length, Math.max(0, bestPos - (bestPos % wav.blockAlign)));
}

/**
 * 生成带静音气口对齐 + ±20% 抖动的切分范围列表。
 */
function planSilenceAwareChunks(wav, opts) {
  const o = opts || {};
  const chunkSec = Math.min(120, Math.max(3, Number(o.chunkSec) || 8));
  const rnd = typeof o.rnd === 'function' ? o.rnd : Math.random;
  const totalMs = wav.totalMs;
  if (!totalMs || totalMs < 1500) {
    return totalMs > 0 ? [{ index: 0, startByte: 0, endByte: wav.data.length, startMs: 0, endMs: totalMs, durMs: totalMs }] : [];
  }

  const out = [];
  let cursorByte = 0;
  let idx = 0;
  const searchRadiusBytes = Math.round(1.2 * wav.byteRate);
  const minChunkBytes = Math.round(2.0 * wav.byteRate);

  while (cursorByte < wav.data.length - minChunkBytes && out.length < 2000) {
    const jitter = 0.8 + 0.4 * Math.min(0.999999, Math.max(0, rnd()));
    const rawEnd = cursorByte + Math.round(chunkSec * jitter * wav.byteRate);
    let endByte;
    if (rawEnd >= wav.data.length - minChunkBytes) {
      endByte = wav.data.length;
    } else {
      endByte = findLowestEnergyOffset(wav, rawEnd, searchRadiusBytes);
      if (endByte <= cursorByte + minChunkBytes) {
        endByte = Math.min(wav.data.length, cursorByte + Math.floor((chunkSec * wav.byteRate) / wav.blockAlign) * wav.blockAlign);
      }
    }
    endByte = Math.min(wav.data.length, endByte - (endByte % wav.blockAlign));
    if (endByte <= cursorByte) break;
    const startMs = Math.round((cursorByte / wav.byteRate) * 1000);
    const endMs = Math.round((endByte / wav.byteRate) * 1000);
    out.push({
      index: idx++,
      startByte: cursorByte,
      endByte,
      startMs,
      endMs,
      durMs: Math.max(500, endMs - startMs),
    });
    cursorByte = endByte;
  }

  // 不足 2s 的残余合并到最后一段或单独忽略
  if (cursorByte < wav.data.length && out.length) {
    const last = out[out.length - 1];
    last.endByte = wav.data.length;
    last.endMs = totalMs;
    last.durMs = Math.max(500, last.endMs - last.startMs);
  }
  return out;
}

/** 借系统 ffmpeg 将非 wav 文件转码成统一 16kHz 单声道 WAV */
function transcodeToWav(inPath, outPath) {
  execFileSync('ffmpeg', ['-y', '-i', inPath, '-ac', '1', '-ar', '16000', '-f', 'wav', outPath], {
    stdio: 'ignore',
    timeout: 120000,
  });
}

/* ------------------------------------------------------------------ */
/* 对外主流程：上传并切片 / 二创重组                                   */
/* ------------------------------------------------------------------ */

/**
 * 把上传的音频（base64 dataURL 或 Buffer）切分成多条碎音频落盘。
 */
function sliceUploadedAudio(arg) {
  const a = arg || {};
  const dataDir = a.dataDir || path.join(__dirname, '..', 'data');
  const dir = a.outDir ? String(a.outDir) : fragmentDir(dataDir);
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { /* ignore */ }
  const kind = ['host', 'aux', 'remix'].includes(a.kind || a.role) ? (a.kind || a.role) : 'host';
  const poolId = a.poolId || ('pool_' + Date.now() + '_' + crypto.randomBytes(3).toString('hex'));
  const poolName = String(a.name || '实录碎音频').trim() || '实录碎音频';
  const chunkSec = Math.min(120, Math.max(3, Number(a.chunkSec) || 8));

  let buf = Buffer.isBuffer(a.buffer) ? a.buffer : null;
  let ext = a.ext ? safeExt('x.' + a.ext) : '';
  if (!buf && a.dataUrl) {
    let s = String(a.dataUrl).trim();
    const m = s.match(/^data:audio\/([a-zA-Z0-9.+-]+);base64,/);
    if (m) {
      if (!ext) ext = safeExt('x.' + m[1].replace('mpeg', 'mp3').replace('x-wav', 'wav'));
      s = s.slice(m[0].length);
    }
    buf = Buffer.from(s, 'base64');
  }
  if (!buf || !buf.length) return { ok: false, reason: '音频内容为空', error: '音频内容为空' };
  if (!ext) ext = buf.toString('ascii', 0, 4) === 'RIFF' ? 'wav' : safeExt(a.filename || 'audio.wav');

  let wavBuf = buf;
  let tmpFiles = [];
  try {
    if (ext !== 'wav' || buf.toString('ascii', 0, 4) !== 'RIFF') {
      if (!hasFfmpeg()) {
        return {
          ok: false,
          needsClientDecode: true,
          reason: '当前服务器未安装 ffmpeg，请上传 WAV 文件或在浏览器端自动转码后再上传。',
          error: '当前服务器未安装 ffmpeg，请上传 WAV 文件或在浏览器端自动转码后再上传。',
        };
      }
      const tmpIn = path.join(dir, 'tmp-' + crypto.randomBytes(4).toString('hex') + '.' + ext);
      const tmpWav = path.join(dir, 'tmp-' + crypto.randomBytes(4).toString('hex') + '.wav');
      tmpFiles.push(tmpIn, tmpWav);
      fs.writeFileSync(tmpIn, buf);
      transcodeToWav(tmpIn, tmpWav);
      wavBuf = fs.readFileSync(tmpWav);
    }

    const wav = parseWav(wavBuf);
    if (!wav || !wav.data.length) {
      return { ok: false, reason: '未能解析有效的 PCM WAV 音频（请确认非损坏文件或加密格式）', error: '未能解析有效的 PCM WAV 音频' };
    }

    const ranges = planSilenceAwareChunks(wav, { chunkSec, rnd: a.rnd });
    if (!ranges.length) return { ok: false, reason: '音频过短（至少需 1.5 秒）', error: '音频过短（至少需 1.5 秒）' };

    const texts = Array.isArray(a.texts) ? a.texts : [];
    const clips = [];
    for (const r of ranges) {
      const slicePcm = transformPcm16(wav.data.subarray(r.startByte, r.endByte), wav, { fadeMs: 12, gain: 1 });
      const file = 'frag-' + poolId + '-' + String(r.index + 1).padStart(3, '0') + '.wav';
      const fp = path.join(dir, file);
      fs.writeFileSync(fp, buildWav(slicePcm, wav));
      const durSec = Math.round((r.durMs / 1000) * 10) / 10;
      clips.push({
        id: 'fg_' + crypto.randomBytes(4).toString('hex'),
        poolId,
        poolName,
        kind,
        index: r.index,
        file,
        name: '片段 ' + (r.index + 1),
        url: fragmentUrl(file),
        durMs: r.durMs,
        durSec,
        bytes: slicePcm.length + 44,
        text: String(texts[r.index] || (poolName + ' · 片段 ' + (r.index + 1))),
        createdAt: new Date().toISOString(),
      });
    }

    const totalSec = Math.round((wav.totalMs / 1000) * 10) / 10;
    return {
      ok: true,
      poolId,
      poolName,
      sourceName: String(a.filename || poolName),
      kind,
      totalMs: wav.totalMs,
      totalSec,
      count: clips.length,
      clipCount: clips.length,
      clips,
      slices: clips,
    };
  } finally {
    for (const tf of tmpFiles) {
      try { if (fs.existsSync(tf)) fs.unlinkSync(tf); } catch (e) { /* ignore */ }
    }
  }
}

/**
 * 碎音频二创（erchuang）：
 *   1. 按过滤词 skipWords 跳过包含违禁词/口误词的片段；
 *   2. 将有效片段按打乱或交错顺序两两拼接，中间插入 180–420ms 随机停顿并微调增益；
 *   3. 产出指纹完全不同的新 WAV 片段池，供「7 · 碎音频二创模式」播放。
 */
function createRemixPool(arg) {
  const a = arg || {};
  const dataDir = a.dataDir || path.join(__dirname, '..', 'data');
  const srcDir = a.srcDir ? String(a.srcDir) : fragmentDir(dataDir);
  const outDir = a.outDir ? String(a.outDir) : srcDir;
  try { fs.mkdirSync(outDir, { recursive: true }); } catch (e) { /* ignore */ }
  const rnd = typeof a.rnd === 'function' ? a.rnd : Math.random;
  const skipWords = Array.isArray(a.skipWords)
    ? a.skipWords.map((w) => String(w || '').trim()).filter(Boolean)
    : String(a.skipWords || '').split(/[\n,;；，]+/).map((w) => w.trim()).filter(Boolean);

  const inputClips = Array.isArray(a.clips) ? a.clips : (Array.isArray(a.srcSlices) ? a.srcSlices : []);
  const source = inputClips.filter((c) => {
    if (!c || !c.file) return false;
    const txt = String(c.text || '');
    for (const w of skipWords) if (txt.includes(w)) return false;
    return fs.existsSync(path.join(srcDir, path.basename(c.file)));
  });

  if (!source.length) return { ok: false, reason: '没有满足过滤条件的可二创碎音频片段', error: '没有满足过滤条件的可二创碎音频片段' };

  const poolId = a.poolId || ('remix_' + Date.now() + '_' + crypto.randomBytes(3).toString('hex'));
  const poolName = String(a.name || '二创重组音频').trim() || '二创重组音频';
  const maxSlices = Math.min(500, Math.max(1, Number(a.maxSlices) || 500));

  // 复制并打乱顺序（首尾保持可读或全部重组）
  const ordered = source.slice();
  if (a.shuffle !== false && ordered.length > 2) {
    for (let i = ordered.length - 1; i > 0; i--) {
      const j = Math.floor(Math.min(0.999999, Math.max(0, rnd())) * (i + 1));
      [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
    }
  }

  const outClips = [];
  const step = ordered.length >= 2 ? 2 : 1;
  let totalMs = 0;
  for (let i = 0; i < ordered.length && outClips.length < maxSlices; i += step) {
    const c1 = ordered[i];
    const c2 = ordered[i + 1] || null;
    const w1 = parseWav(fs.readFileSync(path.join(srcDir, path.basename(c1.file))));
    if (!w1) continue;

    const gain = 0.93 + 0.12 * Math.min(0.999999, Math.max(0, rnd()));
    const p1 = transformPcm16(w1.data, w1, { fadeMs: 15, gain });
    const parts = [p1];
    let durMs = w1.totalMs;
    let label = c1.text || c1.poolName || '片段';

    if (c2) {
      const w2 = parseWav(fs.readFileSync(path.join(srcDir, path.basename(c2.file))));
      if (w2 && w2.sampleRate === w1.sampleRate && w2.channels === w1.channels && w2.bitsPerSample === w1.bitsPerSample) {
        const pauseMs = Math.round(180 + 260 * Math.min(0.999999, Math.max(0, rnd())));
        const silenceBytes = Math.floor((pauseMs / 1000) * w1.byteRate / w1.blockAlign) * w1.blockAlign;
        const silence = Buffer.alloc(silenceBytes);
        if (w1.bitsPerSample === 8) silence.fill(128);
        const p2 = transformPcm16(w2.data, w2, { fadeMs: 15, gain: gain * 0.98 });
        parts.push(silence, p2);
        durMs += pauseMs + w2.totalMs;
        label += ' + ' + (c2.text || '片段');
      }
    }

    const mergedPcm = Buffer.concat(parts);
    const file = 'remix-' + poolId + '-' + String(outClips.length + 1).padStart(3, '0') + '.wav';
    fs.writeFileSync(path.join(outDir, file), buildWav(mergedPcm, w1));
    totalMs += durMs;
    outClips.push({
      id: 'rx_' + crypto.randomBytes(4).toString('hex'),
      poolId,
      poolName,
      kind: 'remix',
      index: outClips.length,
      file,
      name: '二创片段 ' + (outClips.length + 1),
      url: fragmentUrl(file),
      durMs,
      durSec: Math.round((durMs / 1000) * 10) / 10,
      bytes: mergedPcm.length + 44,
      text: label.slice(0, 80),
      createdAt: new Date().toISOString(),
    });
  }

  if (!outClips.length) return { ok: false, reason: '二创重组未能生成有效音频（请检查源片段格式一致）', error: '二创重组未能生成有效音频' };
  const totalSec = Math.round((totalMs / 1000) * 10) / 10;
  return {
    ok: true,
    poolId,
    poolName,
    kind: 'remix',
    skippedCount: Math.max(0, inputClips.length - source.length),
    totalMs,
    totalSec,
    count: outClips.length,
    clipCount: outClips.length,
    clips: outClips,
    slices: outClips,
  };
}

module.exports = {
  ALLOWED_EXT,
  hasFfmpeg,
  fragmentDir,
  fragmentUrl,
  safeExt,
  parseWav,
  parseWavBuffer: parseWav,
  buildWav,
  planSilenceAwareChunks,
  sliceUploadedAudio,
  createRemixPool,
};
