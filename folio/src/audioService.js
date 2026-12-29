import { clearAudioChunks, deleteBlob, getBlob, saveAudioChunk, saveBlob, uid } from './db.js';
import { setIcon } from './icons.js';

/**
 * Local-first ink-synced audio recorder & playback controller with:
 * - Crash-safe incremental IndexedDB chunk persistence (#45)
 * - Live recording waveform meter (#45)
 * - Multi-clip support per note (#45)
 */
export class AudioService {
  constructor(callbacks) {
    this.cb = callbacks;
    this.note = null;

    this.capsule = document.getElementById('audioCapsule');
    this.btnRecord = document.getElementById('btnAudioRecord');
    this.btnPlay = document.getElementById('btnAudioPlay');
    this.scrubber = document.getElementById('audioScrubber');
    this.ticksEl = document.getElementById('audioTicks');
    this.waveformCanvas = document.getElementById('audioWaveform');
    this.clipDotsEl = document.getElementById('audioClipDots');
    this.timeEl = document.getElementById('audioTime');
    this.btnTapSeek = document.getElementById('btnAudioTapSeek');
    this.btnSpeed = document.getElementById('btnAudioSpeed');
    this.btnDelete = document.getElementById('btnAudioDelete');

    this.isRecording = false;
    this.mediaRecorder = null;
    this.mediaStream = null;
    this.audioCtx = null;
    this.analyser = null;
    this.waveRaf = null;
    this.recordSessionId = null;
    this.chunkSeq = 0;
    this.chunks = [];
    this.recordStartPerf = 0;
    this.recordTimer = null;

    this.activeClipIndex = 0;
    this.audioEl = new Audio();
    this.objectUrl = null;
    this.isPlaying = false;
    this.tapSeekMode = false;
    this.speedIndex = 0;
    this.speeds = [1, 1.5, 2];
    this.rafId = null;

    this.initIcons();
    this.bindEvents();
  }

  initIcons() {
    setIcon(this.btnRecord, 'mic', 18);
    setIcon(this.btnPlay, 'play', 16);
    setIcon(this.btnTapSeek, 'tapSeek', 16);
    setIcon(this.btnDelete, 'trash', 16);
  }

  bindEvents() {
    this.btnRecord.addEventListener('click', () => {
      if (this.isRecording) this.stopRecording();
      else this.startRecording();
    });

    this.btnPlay.addEventListener('click', () => {
      if (this.isPlaying) this.pause();
      else this.play();
    });

    this.scrubber.addEventListener('input', () => {
      this.seekTo(parseFloat(this.scrubber.value) || 0);
    });

    this.btnTapSeek.addEventListener('click', () => {
      this.tapSeekMode = !this.tapSeekMode;
      this.btnTapSeek.classList.toggle('active', this.tapSeekMode);
      this.cb.onPlaybackUpdate(this.isPlaying ? this.audioEl.currentTime : null, this.tapSeekMode);
    });

    this.btnSpeed.addEventListener('click', () => {
      this.speedIndex = (this.speedIndex + 1) % this.speeds.length;
      const rate = this.speeds[this.speedIndex];
      this.audioEl.playbackRate = rate;
      this.btnSpeed.textContent = `${rate}x`;
    });

    this.btnDelete.addEventListener('click', async () => {
      if (!this.note) return;
      this.pause();
      const clips = this.getClips(this.note);
      if (clips.length > 0) {
        const removed = clips.splice(this.activeClipIndex, 1)[0];
        if (removed?.blobId) await deleteBlob(removed.blobId);
        this.note.audioClips = clips;
        this.note.audioBlobId = clips[0]?.blobId || null;
        this.note.audioDuration = clips[0]?.duration || 0;
        this.activeClipIndex = 0;
      } else if (this.note.audioBlobId) {
        await deleteBlob(this.note.audioBlobId);
        this.note.audioBlobId = null;
        this.note.audioDuration = 0;
      }
      await this.loadNote(this.note);
      this.cb.onNoteAudioChanged(this.note);
    });

    this.audioEl.addEventListener('ended', () => {
      this.isPlaying = false;
      setIcon(this.btnPlay, 'play', 16);
      cancelAnimationFrame(this.rafId);
      this.cb.onPlaybackUpdate(null, this.tapSeekMode);
    });

    this.audioEl.addEventListener('loadedmetadata', () => {
      if (isFinite(this.audioEl.duration) && this.audioEl.duration > 0) {
        this.scrubber.max = String(this.audioEl.duration);
      }
    });
  }

  getClips(note) {
    if (!note) return [];
    if (Array.isArray(note.audioClips) && note.audioClips.length > 0) return note.audioClips;
    if (note.audioBlobId) return [{ id: 'clip_legacy', blobId: note.audioBlobId, duration: note.audioDuration || 10 }];
    return [];
  }

  async loadNote(note) {
    if (this.isRecording) await this.stopRecording();
    this.pause();
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }

    this.note = note;
    this.tapSeekMode = false;
    this.btnTapSeek.classList.remove('active');

    const clips = this.getClips(note);
    if (clips.length === 0) {
      this.capsule.classList.add('hidden');
      this.audioEl.src = '';
      this.cb.onPlaybackUpdate(null, false);
      return;
    }

    this.activeClipIndex = Math.min(this.activeClipIndex, clips.length - 1);
    const clip = clips[this.activeClipIndex];
    const rec = await getBlob(clip.blobId);
    if (!rec?.data) {
      this.capsule.classList.add('hidden');
      return;
    }

    const blob = rec.data instanceof Blob ? rec.data : new Blob([rec.data], { type: rec.mimeType || 'audio/webm' });
    this.objectUrl = URL.createObjectURL(blob);
    this.audioEl.src = this.objectUrl;
    this.audioEl.playbackRate = this.speeds[this.speedIndex];

    const dur = clip.duration || 10;
    this.scrubber.max = String(dur);
    this.scrubber.value = '0';
    this.timeEl.textContent = formatTime(0);
    this.renderClipDots(clips);
    this.renderStrokeTicks(note, dur);
    this.capsule.classList.remove('hidden');
    if (this.waveformCanvas) this.waveformCanvas.classList.add('hidden');
  }

  renderClipDots(clips) {
    if (!this.clipDotsEl) return;
    this.clipDotsEl.innerHTML = '';
    if (clips.length <= 1) return;
    clips.forEach((c, idx) => {
      const btn = document.createElement('button');
      btn.className = 'clip-dot' + (idx === this.activeClipIndex ? ' active' : '');
      btn.textContent = `${idx + 1}`;
      btn.addEventListener('click', () => {
        this.activeClipIndex = idx;
        this.loadNote(this.note);
      });
      this.clipDotsEl.appendChild(btn);
    });
  }

  renderStrokeTicks(note, dur) {
    this.ticksEl.innerHTML = '';
    if (!note || !dur) return;
    const seen = new Set();
    for (const page of note.pages) {
      for (const s of page.strokes) {
        if (!s.audio) continue;
        const pct = Math.max(0, Math.min(99, Math.round((s.audio.tStart / dur) * 100)));
        if (seen.has(pct)) continue;
        seen.add(pct);
        const tick = document.createElement('span');
        tick.className = 'audio-tick';
        tick.style.left = `${pct}%`;
        this.ticksEl.appendChild(tick);
      }
    }
  }

  getRecordingStamp() {
    if (!this.isRecording) return null;
    return { t: (performance.now() - this.recordStartPerf) / 1000 };
  }

  async startRecording() {
    if (!this.note || this.isRecording) return;
    try {
      this.pause();
      this.mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const candidates = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'];
      const mimeType = candidates.find((m) => window.MediaRecorder?.isTypeSupported?.(m)) || '';
      this.chunks = [];
      this.recordSessionId = uid('rec');
      this.chunkSeq = 0;

      this.mediaRecorder = new MediaRecorder(this.mediaStream, mimeType ? { mimeType } : undefined);
      this.mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          this.chunks.push(e.data);
          // Incremental crash-safe IndexedDB persistence (#45)
          saveAudioChunk(this.recordSessionId, this.chunkSeq++, e.data).catch(() => {});
        }
      };

      // Live waveform level analyser
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC && this.waveformCanvas) {
          this.audioCtx = new AC();
          const src = this.audioCtx.createMediaStreamSource(this.mediaStream);
          this.analyser = this.audioCtx.createAnalyser();
          this.analyser.fftSize = 64;
          src.connect(this.analyser);
          this.waveformCanvas.classList.remove('hidden');
          this.drawLiveWaveform();
        }
      } catch (_) {}

      this.isRecording = true;
      this.recordStartPerf = performance.now();
      this.btnRecord.classList.add('recording');
      setIcon(this.btnRecord, 'micStop', 16);

      this.capsule.classList.remove('hidden');
      this.btnPlay.disabled = true;
      this.scrubber.disabled = true;
      this.recordTimer = setInterval(() => {
        const sec = (performance.now() - this.recordStartPerf) / 1000;
        this.timeEl.textContent = formatTime(sec);
      }, 250);

      this.mediaRecorder.start(500);
    } catch (err) {
      console.error('Microphone unavailable:', err);
      this.cb.onErrorToast();
    }
  }

  drawLiveWaveform() {
    if (!this.analyser || !this.waveformCanvas) return;
    const ctx = this.waveformCanvas.getContext('2d');
    const data = new Uint8Array(this.analyser.frequencyBinCount);
    const tick = () => {
      if (!this.isRecording) return;
      this.analyser.getByteFrequencyData(data);
      const w = this.waveformCanvas.width;
      const h = this.waveformCanvas.height;
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = '#ef4444';
      const bars = 14;
      const step = w / bars;
      for (let i = 0; i < bars; i++) {
        const v = data[i % data.length] / 255;
        const bh = Math.max(3, v * h);
        ctx.fillRect(i * step + 1, (h - bh) * 0.5, step - 2, bh);
      }
      this.waveRaf = requestAnimationFrame(tick);
    };
    this.waveRaf = requestAnimationFrame(tick);
  }

  stopRecording() {
    if (!this.isRecording || !this.mediaRecorder) return Promise.resolve();
    return new Promise((resolve) => {
      clearInterval(this.recordTimer);
      cancelAnimationFrame(this.waveRaf);
      this.isRecording = false;
      this.btnRecord.classList.remove('recording');
      setIcon(this.btnRecord, 'mic', 18);
      this.btnPlay.disabled = false;
      this.scrubber.disabled = false;
      if (this.waveformCanvas) this.waveformCanvas.classList.add('hidden');
      this.audioCtx?.close?.().catch(() => {});
      this.audioCtx = null;
      this.analyser = null;

      const sessionId = this.recordSessionId;
      const duration = Math.max(0.5, (performance.now() - this.recordStartPerf) / 1000);
      this.mediaRecorder.onstop = async () => {
        const mimeType = this.mediaRecorder.mimeType || 'audio/webm';
        const blob = new Blob(this.chunks, { type: mimeType });
        this.mediaStream?.getTracks().forEach((t) => t.stop());
        this.mediaStream = null;
        if (sessionId) await clearAudioChunks(sessionId).catch(() => {});

        if (this.note) {
          const blobId = uid('aud');
          await saveBlob(blobId, 'audio', mimeType, blob, { duration });
          const clips = this.getClips(this.note).slice();
          clips.push({ id: uid('clip'), blobId, duration, createdAt: Date.now() });
          this.note.audioClips = clips;
          this.note.audioBlobId = clips[0].blobId;
          this.note.audioDuration = clips[0].duration;
          this.activeClipIndex = clips.length - 1;
          await this.loadNote(this.note);
          this.cb.onNoteAudioChanged(this.note);
        }
        resolve();
      };
      this.mediaRecorder.stop();
    });
  }

  play() {
    if (!this.audioEl.src) return;
    this.audioEl.play().then(() => {
      this.isPlaying = true;
      setIcon(this.btnPlay, 'pause', 16);
      this.tickLoop();
    }).catch(() => {});
  }

  pause() {
    if (!this.isPlaying) return;
    this.audioEl.pause();
    this.isPlaying = false;
    setIcon(this.btnPlay, 'play', 16);
    cancelAnimationFrame(this.rafId);
    this.cb.onPlaybackUpdate(null, this.tapSeekMode);
  }

  seekTo(seconds) {
    if (!this.audioEl.src) return;
    this.audioEl.currentTime = Math.max(0, seconds);
    this.scrubber.value = String(this.audioEl.currentTime);
    this.timeEl.textContent = formatTime(this.audioEl.currentTime);
    if (!this.isPlaying) this.play();
    else this.cb.onPlaybackUpdate(this.audioEl.currentTime, this.tapSeekMode);
  }

  tickLoop() {
    if (!this.isPlaying) return;
    const t = this.audioEl.currentTime;
    this.scrubber.value = String(t);
    this.timeEl.textContent = formatTime(t);
    this.cb.onPlaybackUpdate(t, this.tapSeekMode);
    this.rafId = requestAnimationFrame(() => this.tickLoop());
  }
}

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}
