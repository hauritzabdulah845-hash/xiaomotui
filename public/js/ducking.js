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

  /* ---- 现场音效垫音板（零外部资源，纯 Web Audio API 合成直播间高频音效） ---- */
  var sharedFxCtx = null;
  function getFxCtx() {
    var AudioCtx = global.AudioContext || global.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedFxCtx || sharedFxCtx.state === 'closed') sharedFxCtx = new AudioCtx();
    if (sharedFxCtx.state === 'suspended') {
      try { sharedFxCtx.resume(); } catch (e) { /* ignore */ }
    }
    return sharedFxCtx;
  }

  function playSoundEffect(fxId, vol) {
    var ctx = getFxCtx();
    if (!ctx) return false;
    var master = clamp(vol != null ? vol : 0.75, 0.05, 1);
    var now = ctx.currentTime;
    var id = String(fxId || 'ding');

    function tone(freq, startOffset, dur, type, gainPeak) {
      var osc = ctx.createOscillator();
      var g = ctx.createGain();
      osc.type = type || 'sine';
      osc.frequency.setValueAtTime(freq, now + startOffset);
      g.gain.setValueAtTime(0.0001, now + startOffset);
      g.gain.exponentialRampToValueAtTime(Math.max(0.001, (gainPeak || 0.35) * master), now + startOffset + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + dur);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + dur + 0.02);
    }

    if (id === 'ding') {
      // 上链接清脆叮咚
      tone(1046.5, 0, 0.35, 'sine', 0.45);
      tone(1318.5, 0.11, 0.55, 'triangle', 0.4);
    } else if (id === 'countdown') {
      // 3-2-1 倒计时
      tone(660, 0, 0.14, 'triangle', 0.36);
      tone(660, 0.42, 0.14, 'triangle', 0.36);
      tone(660, 0.84, 0.14, 'triangle', 0.36);
      tone(1320, 1.26, 0.55, 'sine', 0.5);
    } else if (id === 'rush') {
      // 抢购促单双响铃
      for (var i = 0; i < 4; i++) tone(i % 2 === 0 ? 1174.6 : 1567.9, i * 0.12, 0.18, 'triangle', 0.38);
    } else if (id === 'bell') {
      // 敲黑板重点提醒
      tone(880, 0, 0.65, 'sine', 0.45);
      tone(1760, 0, 0.35, 'sine', 0.18);
    } else if (id === 'applause') {
      // 掌声欢呼（滤波噪声鼓掌 + 明亮三和弦）
      var len = Math.floor(ctx.sampleRate * 1.1);
      var buf = ctx.createBuffer(1, len, ctx.sampleRate);
      var ch = buf.getChannelData(0);
      for (var k = 0; k < len; k++) {
        var env = Math.sin((k / len) * Math.PI) * (0.65 + 0.35 * Math.sin(k * 0.035));
        ch[k] = (Math.random() * 2 - 1) * env;
      }
      var src = ctx.createBufferSource();
      src.buffer = buf;
      var bpf = ctx.createBiquadFilter();
      bpf.type = 'bandpass';
      bpf.frequency.setValueAtTime(1400, now);
      bpf.Q.setValueAtTime(0.8, now);
      var ng = ctx.createGain();
      ng.gain.setValueAtTime(0.45 * master, now);
      ng.gain.exponentialRampToValueAtTime(0.01, now + 1.08);
      src.connect(bpf);
      bpf.connect(ng);
      ng.connect(ctx.destination);
      src.start(now);
      tone(523.25, 0.05, 0.45, 'triangle', 0.18);
      tone(659.25, 0.12, 0.45, 'triangle', 0.16);
      tone(783.99, 0.2, 0.55, 'triangle', 0.16);
    } else {
      tone(987.77, 0, 0.32, 'sine', 0.4);
    }
    return true;
  }

  /* ---- 直播间 BGM 双轨混音器（内置三套免版权氛围流 + 本地音频文件循环 + 讲话自动避让） ---- */
  function createBgmMixer(opts) {
    var o = opts || {};
    var enabled = false;
    var preset = o.preset || 'warm';
    var baseVolume = clamp(o.volume != null ? o.volume : 0.22, 0, 0.8);
    var duckOpt = o.duckRatio != null ? o.duckRatio : o.duckGain;
    var duckRatio = clamp(duckOpt != null ? duckOpt : 0.22, 0.05, 0.8);
    var speechActive = false;

    var ctx = null;
    var masterGain = null;
    var loopTimer = null;
    var customAudio = null;
    var customUrl = '';
    var step = 0;

    function targetGain() {
      if (!enabled) return 0;
      return speechActive ? baseVolume * duckRatio : baseVolume;
    }

    function syncGain() {
      var gVal = targetGain();
      if (customAudio) {
        try { customAudio.volume = clamp(gVal, 0, 1); } catch (e) { /* ignore */ }
      }
      if (ctx && masterGain) {
        try {
          masterGain.gain.cancelScheduledValues(ctx.currentTime);
          masterGain.gain.linearRampToValueAtTime(Math.max(0.0001, gVal), ctx.currentTime + 0.18);
        } catch (e) { /* ignore */ }
      }
    }

    function playChordStep() {
      if (!enabled || !ctx || !masterGain || preset === 'custom') return;
      var chords = preset === 'upbeat'
        ? [[261.6, 329.6, 392.0], [293.7, 349.2, 440.0], [329.6, 392.0, 493.9], [246.9, 392.0, 493.9]]
        : (preset === 'lounge'
          ? [[220.0, 261.6, 329.6, 392.0], [174.6, 220.0, 261.6, 349.2], [196.0, 246.9, 293.7, 392.0]]
          : [[261.6, 329.6, 392.0, 493.9], [220.0, 261.6, 329.6, 392.0], [174.6, 220.0, 261.6, 329.6], [196.0, 246.9, 293.7, 392.0]]);
      var notes = chords[step % chords.length];
      step++;
      var now = ctx.currentTime;
      var dur = preset === 'upbeat' ? 1.15 : 2.1;
      for (var i = 0; i < notes.length; i++) {
        var osc = ctx.createOscillator();
        var g = ctx.createGain();
        osc.type = preset === 'upbeat' ? 'triangle' : 'sine';
        osc.frequency.setValueAtTime(notes[i], now);
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime(0.18 / notes.length, now + 0.18);
        g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
        osc.connect(g);
        g.connect(masterGain);
        osc.start(now);
        osc.stop(now + dur + 0.05);
      }
    }

    function start(nextPreset) {
      if (nextPreset) preset = nextPreset;
      enabled = true;
      if (preset === 'custom' && customAudio) {
        if (loopTimer) { clearInterval(loopTimer); loopTimer = null; }
        syncGain();
        try { customAudio.play().catch(function () {}); } catch (e) { /* ignore */ }
        return { ok: true, preset: preset };
      }
      if (customAudio) { try { customAudio.pause(); } catch (e) { /* ignore */ } }
      var AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) return { ok: false };
      if (!ctx || ctx.state === 'closed') {
        ctx = new AudioCtx();
        masterGain = ctx.createGain();
        masterGain.gain.setValueAtTime(0.0001, ctx.currentTime);
        masterGain.connect(ctx.destination);
      }
      if (ctx.state === 'suspended') {
        try { ctx.resume(); } catch (e) { /* ignore */ }
      }
      syncGain();
      if (loopTimer) clearInterval(loopTimer);
      playChordStep();
      loopTimer = setInterval(playChordStep, preset === 'upbeat' ? 1200 : 2200);
      return { ok: true, preset: preset };
    }

    function stop() {
      enabled = false;
      if (loopTimer) { clearInterval(loopTimer); loopTimer = null; }
      if (customAudio) { try { customAudio.pause(); } catch (e) { /* ignore */ } }
      if (ctx && masterGain) {
        try { masterGain.gain.linearRampToValueAtTime(0.0001, ctx.currentTime + 0.12); } catch (e) { /* ignore */ }
      }
    }

    function loadCustomFile(file) {
      if (!file) return { ok: false };
      if (customUrl) { try { URL.revokeObjectURL(customUrl); } catch (e) { /* ignore */ } }
      customUrl = URL.createObjectURL(file);
      customAudio = new Audio(customUrl);
      customAudio.loop = true;
      customAudio.setAttribute('playsinline', '');
      preset = 'custom';
      if (enabled) start('custom');
      return { ok: true, name: file.name || 'custom-bgm' };
    }

    return {
      start: start,
      stop: stop,
      isEnabled: function () { return enabled; },
      setVolume: function (v) { baseVolume = clamp(v, 0, 0.8); syncGain(); },
      setDuckRatio: function (r) { duckRatio = clamp(r, 0.05, 0.8); syncGain(); },
      setPreset: function (p) { preset = p || 'warm'; if (enabled) start(preset); },
      setSpeechActive: function (active) {
        speechActive = !!active;
        if (enabled) syncGain();
      },
      loadCustomFile: loadCustomFile,
      getState: function () { return { enabled: enabled, preset: preset, volume: baseVolume, speechActive: speechActive, hasCustom: !!customAudio }; },
    };
  }

  global.LiveDucking = { createController: createController };
  global.LiveAudioTools = {
    fileToWavBase64: fileToWavBase64,
    playSoundEffect: playSoundEffect,
    createBgmMixer: createBgmMixer,
  };
})(window);
