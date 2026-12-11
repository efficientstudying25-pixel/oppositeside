import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.web.min.js';
env.allowLocalModels = false;
let asr = null;
self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'load') {
      env.backends.onnx.wasm.numThreads = data.threads;
      const files = {}, t0 = performance.now();
      asr = await pipeline('automatic-speech-recognition', data.model, {
        device: data.device, dtype: data.dtype,
        progress_callback: (p) => { if (p.file && p.total) { files[p.file] = { loaded: p.loaded, total: p.total }; self.postMessage({ type: 'progress', files }); } },
      });
      self.postMessage({ type: 'loaded', ms: performance.now() - t0, files, isolated: self.crossOriginIsolated });
    } else if (data.type === 'transcribe') {
      const t0 = performance.now();
      const out = await asr(data.audio, { chunk_length_s: 30 });
      self.postMessage({ type: 'result', ms: performance.now() - t0, text: out.text });
    }
  } catch (e) { self.postMessage({ type: 'error', message: String(e?.message || e) }); }
};
