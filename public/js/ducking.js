/* ==========================================================================
   智讯云播 · 浏览器实时声学工具：
   1) LiveDucking — 真人插话自动压低/避让 AI 声音（Web Audio API 实时人声 VAD）
   2) LiveAudioTools — 浏览器侧 AudioContext.decodeAudioData 任意格式转 16kHz Mono WAV
      （MP3 / M4A / OGG / WEBM / AAC 无需服务端安装 ffmpeg 即可自动转 WAV 切片）
   ========================================================================== */
(function (global) {
  'use strict';

  function clamp(n, lo, hi) {
    n = Number(n);
    if (!Number.isFinite(n)) return lo;
    return Math.max(lo, Math.min(hi, n));
  }

  function createController(opts) {
    const o = opts || {};
    let audioEl = o.audioEl || null;
    let enabled = false;
    let ducked = false;
    let thresholdDb = clamp(o.thresholdDb != null ? o.thresholdDb : -34, -60, -10);
    let duckVolume = clamp(o.duckVolume != null ? o.duckVolume : 0.08, 0, 0.8);
    let holdMs = clamp(o.holdMs != null ? o.holdMs : 1200, 200, 5000);
    let pauseSpeech = o.pauseSpeech !== false;

    let stream = null;
    let ctx = null;
    let analyser = null;
    let dataArr = null;
    let timer = null;
    let lastVoiceAt = 0;
    let lastDb = -100;
    let rampTimer = null;

    const onLevel = typeof o.onLevel === 'function' ? o.onLevel : function () {};
    const onState = typeof o.onState === 'function' ? o.onState : function () {};

    function applyVolume(target) {
      if (!audioEl) return;
      if (rampTimer) { clearInterval(rampTimer); rampTimer = null; }
      const startVol = typeof audioEl.volume === 'number' ? audioEl.volume : 1;
      const steps = 6;
      let step = 0;
      rampTimer = setInterval(function () {
        step++;
        const next = startVol + ((target - startVol) * step) / steps;
        try { audioEl.volume = clamp(next, 0, 1); } catch (e) { /* ignore */ }
        if (step >= steps) { clearInterval(rampTimer); rampTimer = null; }
      }, 25);
    }

    function setDuckState(active) {
      if (ducked === active) return;
      ducked = active;
      applyVolume(active ? duckVolume : 1);
      if (pauseSpeech && 'speechSynthesis' in global) {
        try {
          if (active) global.speechSynthesis.pause();
          else global.speechSynthesis.resume();
        } catch (e) { /* ignore */ }
      }
      onState({ enabled, ducked, db: lastDb, thresholdDb, duckVolume });
    }

    function sample() {
      if (!enabled || !analyser || !dataArr) return;
      analyser.getByteTimeDomainData(dataArr);
      let sum = 0;
      for (let i = 0; i < dataArr.length; i++) {
        const norm = (dataArr[i] - 128) / 128;
        sum += norm * norm;
      }
      const rms = Math.sqrt(sum / dataArr.length);
      const db = rms > 1e-6 ? Math.max(-96, Math.round(20 * Math.log10(rms))) : -96;
      const pct = Math.max(0, Math.min(100, Math.round(((db + 60) / 54) * 100)));
      lastDb = db;
      const now = Date.now();
      if (db >= thresholdDb) {
        lastVoiceAt = now;
        if (!ducked) setDuckState(true);
      } else if (ducked && now - lastVoiceAt >= holdMs) {
        setDuckState(false);
      }
      onLevel({ rms, pct, db, ducked, thresholdDb, active: enabled });
    }

    async function start() {
      if (enabled) return { ok: true };
      if (!global.navigator || !global.navigator.mediaDevices || !global.navigator.mediaDevices.getUserMedia) {
        throw new Error('当前浏览器不支持麦克风接入');
      }
      stream = await global.navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) throw new Error('当前浏览器不支持 Web Audio API');
      ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        try { await ctx.resume(); } catch (e) { /* ignore */ }
      }
      const src = ctx.createMediaStreamSource(stream);
      analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      src.connect(analyser);
      dataArr = new Uint8Array(analyser.fftSize);
      enabled = true;
      ducked = false;
      timer = setInterval(sample, 60);
      onState({ enabled: true, ducked: false, db: -96, thresholdDb, duckVolume });
      return { ok: true };
    }

    function stop() {
      enabled = false;
      if (timer) { clearInterval(timer); timer = null; }
      if (rampTimer) { clearInterval(rampTimer); rampTimer = null; }
      setDuckState(false);
      if (stream) {
        try { stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { /* ignore */ }
        stream = null;
      }
      if (ctx) {
        try { ctx.close(); } catch (e) { /* ignore */ }
        ctx = null;
      }
      analyser = null;
      dataArr = null;
      onState({ enabled: false, ducked: false, db: -96, thresholdDb, duckVolume });
    }

    return {
      start: start,
      stop: stop,
      attachAudio: function (el) { audioEl = el; },
      isEnabled: function () { return enabled; },
      isDucked: function () { return ducked; },
      setThresholdDb: function (db) { thresholdDb = clamp(db, -60, -10); },
      setDuckVolume: function (v) {
        duckVolume = clamp(v, 0, 0.8);
        if (ducked) applyVolume(duckVolume);
      },
      setHoldMs: function (ms) { holdMs = clamp(ms, 200, 5000); },
      getState: function () { return { enabled, ducked, db: lastDb, thresholdDb, duckVolume, holdMs }; },
    };
  }

  /* ---- 任意音频转 16kHz 单声道 16-bit WAV Base64（不依赖服务端 ffmpeg） ---- */
  function encodeMonoWav(samples, sampleRate) {
    const numSamples = samples.length;
    const buffer = new ArrayBuffer(44 + numSamples * 2);
    const view = new DataView(buffer);
    function writeStr(offset, str) {
      for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    }
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + numSamples * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, numSamples * 2, true);
    let offset = 44;
    for (let i = 0; i < numSamples; i++) {
      const s = clamp(samples[i], -1, 1);
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
    return new Uint8Array(buffer);
  }

  function bytesToBase64(bytes) {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return global.btoa(bin);
  }

  async function fileToWavBase64(file, targetRate) {
    const rate = clamp(targetRate || 16000, 8000, 48000);
    const ab = await file.arrayBuffer();
    const AudioCtx = global.AudioContext || global.webkitAudioContext;
    if (!AudioCtx) {
      return {
        base64: bytesToBase64(new Uint8Array(ab)),
        filename: file.name || 'upload.wav',
        durationSec: 0,
      };
    }
    const tmpCtx = new AudioCtx();
    try {
      const decoded = await tmpCtx.decodeAudioData(ab.slice(0));
      const len = Math.max(1, Math.ceil(decoded.duration * rate));
      const OfflineCtx = global.OfflineAudioContext || global.webkitOfflineAudioContext;
      let mono;
      if (OfflineCtx) {
        const off = new OfflineCtx(1, len, rate);
        const src = off.createBufferSource();
        src.buffer = decoded;
        src.connect(off.destination);
        src.start(0);
        const rendered = await off.startRendering();
        mono = rendered.getChannelData(0);
      } else {
        const ch0 = decoded.getChannelData(0);
        const ratio = decoded.sampleRate / rate;
        mono = new Float32Array(Math.max(1, Math.floor(ch0.length / ratio)));
        for (let i = 0; i < mono.length; i++) mono[i] = ch0[Math.min(ch0.length - 1, Math.floor(i * ratio))];
      }
      const wavBytes = encodeMonoWav(mono, rate);
      const baseName = String(file.name || 'audio').replace(/\.[^.]+$/, '') + '.wav';
      return {
        base64: bytesToBase64(wavBytes),
        filename: baseName,
        durationSec: Math.round(decoded.duration * 10) / 10,
      };
    } finally {
      try { tmpCtx.close(); } catch (e) { /* ignore */ }
    }
  }

  global.LiveDucking = { createController: createController };
  global.LiveAudioTools = { fileToWavBase64: fileToWavBase64 };
})(window);
