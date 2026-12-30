// AudioWorkletProcessor: thu âm micro ở bất kỳ tần số lấy mẫu nào,
// lấy mẫu lại về đúng PCM 16-bit, 16 kHz, mono, phát gói đúng 100 ms (1600 mẫu) liên tục kể cả khi tắt mic.
// KHÔNG BAO GIỜ truyền tín hiệu đầu vào ra đầu ra loa.

const TARGET_SAMPLE_RATE = 16000;
const CHUNK_SAMPLES = 1600; // 100 ms ở 16 kHz

class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.muted = false;
    this.buffer = new Int16Array(CHUNK_SAMPLES);
    this.bufferIndex = 0;
    this.sumSquares = 0;
    this.resampleOffset = 0;
    this.prevSample = 0;

    this.port.onmessage = (event) => {
      const data = event.data;
      if (data && data.type === 'setMuted') {
        this.muted = Boolean(data.muted);
      }
    };
  }

  flushChunk() {
    const out = this.buffer;
    const rms = Math.sqrt(this.sumSquares / CHUNK_SAMPLES);
    // Đưa ra mức độ lớn cảm nhận mượt trong [0, 1]
    const level = this.muted ? 0 : Math.min(1, rms * 3.8);

    this.port.postMessage(
      {
        type: 'pcm',
        pcmBuffer: out.buffer,
        level,
        muted: this.muted,
      },
      [out.buffer]
    );

    this.buffer = new Int16Array(CHUNK_SAMPLES);
    this.bufferIndex = 0;
    this.sumSquares = 0;
  }

  pushSample(floatSample) {
    let clamped = 0;
    if (!this.muted) {
      clamped = Math.max(-1, Math.min(1, floatSample));
      this.sumSquares += clamped * clamped;
      this.buffer[this.bufferIndex] =
        clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    } else {
      this.buffer[this.bufferIndex] = 0;
    }

    this.bufferIndex += 1;
    if (this.bufferIndex >= CHUNK_SAMPLES) {
      this.flushChunk();
    }
  }

  process(inputs, outputs) {
    // Khóa im lặng tuyệt đối ở đầu ra của worklet
    for (let o = 0; o < outputs.length; o++) {
      const outChannels = outputs[o];
      for (let c = 0; c < outChannels.length; c++) {
        outChannels[c].fill(0);
      }
    }

    const input = inputs[0];
    const channelData = input && input.length > 0 ? input[0] : null;
    const frameCount = channelData ? channelData.length : 128;

    const ratio = sampleRate / TARGET_SAMPLE_RATE;

    if (Math.abs(ratio - 1) < 0.0001) {
      for (let i = 0; i < frameCount; i++) {
        const s = channelData ? channelData[i] : 0;
        this.pushSample(s);
      }
    } else {
      let pos = this.resampleOffset;
      while (pos < frameCount) {
        const idx = Math.floor(pos);
        const frac = pos - idx;
        const s0 = idx === 0 && pos < 0 ? this.prevSample : (channelData ? channelData[idx] : 0);
        const nextIdx = idx + 1;
        const s1 =
          nextIdx < frameCount
            ? (channelData ? channelData[nextIdx] : 0)
            : s0;
        const interpolated = s0 + (s1 - s0) * frac;
        this.pushSample(interpolated);
        pos += ratio;
      }
      this.resampleOffset = pos - frameCount;
      this.prevSample = channelData && frameCount > 0 ? channelData[frameCount - 1] : 0;
    }

    return true;
  }
}

registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
