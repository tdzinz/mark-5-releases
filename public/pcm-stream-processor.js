// Biến các gói PCM rời thành luồng liền mạch để ghi âm. Không phát ra loa.

const ms = (n) => (n * sampleRate) / 1000;
const MAX_DELAY = ms(500);
const DELAY_STEP = ms(50);
const MAX_EXTRA = ms(500);

class PcmStreamProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunks = [];
    this.offset = 0;
    this.size = 0;
    this.playing = false;
    this.delay = ms(150);
    this.port.onmessage = ({ data }) => {
      this.chunks.push(data);
      this.size += data.length;
      if (this.size > this.delay + MAX_EXTRA) this.skip(this.size - this.delay);
    };
  }

  skip(count) {
    while (count > 0 && this.chunks.length > 0) {
      const taken = Math.min(this.chunks[0].length - this.offset, count);
      this.offset += taken;
      this.size -= taken;
      count -= taken;
      if (this.offset === this.chunks[0].length) {
        this.chunks.shift();
        this.offset = 0;
      }
    }
  }

  process(_inputs, outputs) {
    const output = outputs[0][0];
    if (!this.playing) {
      if (this.size < this.delay) return true;
      this.playing = true;
    }
    for (let i = 0; i < output.length && this.size > 0; i++) {
      output[i] = this.chunks[0][this.offset] / 32768;
      this.skip(1);
    }
    if (this.size === 0) {
      this.playing = false; // gói đến không đều: đệm thêm để lần sau không hụt nữa
      this.delay = Math.min(MAX_DELAY, this.delay + DELAY_STEP);
    }
    return true;
  }
}

registerProcessor('pcm-stream-processor', PcmStreamProcessor);
