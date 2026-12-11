const $ = (id) => document.getElementById(id);
const simd = new Uint8Array([0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,10,1,8,0,65,0,253,15,253,98,11]);
const R = { page: location.pathname, ua: navigator.userAgent, isolated: self.crossOriginIsolated, features: {
  wasm: typeof WebAssembly === 'object', simd: (() => { try { return WebAssembly.validate(simd); } catch { return false; } })(),
  threads: typeof SharedArrayBuffer !== 'undefined' && self.crossOriginIsolated === true, webgpu: !!navigator.gpu, secureContext: isSecureContext,
  getUserMedia: !!navigator.mediaDevices?.getUserMedia, mediaRecorder: typeof MediaRecorder !== 'undefined', cacheApi: 'caches' in self,
  deviceMemoryGB: navigator.deviceMemory ?? 'n/a', cores: navigator.hardwareConcurrency ?? 'n/a', precisePageMemory: typeof performance.measureUserAgentSpecificMemory === 'function' },
  model: null, runs: [] };
const worker = new Worker('./whisper-worker.js', { type: 'module' });
let loaded = false, busy = false;
const show = () => { $('out').textContent = JSON.stringify(R, null, 2); };
const mb = (b) => +(b / 1048576).toFixed(1);
const wait = (type, onProgress) => new Promise((res, rej) => { const h = ({ data }) => {
  if (data.type === 'progress') return onProgress?.(data.files);
  if (data.type === type) { worker.removeEventListener('message', h); res(data); }
  else if (data.type === 'error') { worker.removeEventListener('message', h); rej(new Error(data.message)); } }; worker.addEventListener('message', h); });
async function mem() {
  try {
    if (self.crossOriginIsolated && performance.measureUserAgentSpecificMemory) return { source: 'measureUserAgentSpecificMemory', mb: Math.round((await performance.measureUserAgentSpecificMemory()).bytes / 1048576) };
    if (performance.memory) return { source: 'JS heap only (misses WASM memory)', mb: Math.round(performance.memory.usedJSHeapSize / 1048576) };
  } catch (e) { return { source: 'error', error: String(e) }; }
  return { source: 'unavailable' };
}
$('load').onclick = async () => {
  if (busy) return; busy = true; $('status').textContent = 'Loading model…';
  const cfg = { model: $('model').value, device: $('device').value, dtype: $('dtype').value, threads: +$('threads').value };
  const store0 = (await navigator.storage?.estimate?.())?.usage ?? null, mem0 = await mem();
  try {
    worker.postMessage({ type: 'load', ...cfg });
    let files = {};
    const done = await wait('loaded', (f) => { files = f; $('status').textContent = 'Downloading… ' + mb(Object.values(f).reduce((s, x) => s + x.loaded, 0)) + ' MB'; });
    const store1 = (await navigator.storage?.estimate?.())?.usage ?? null;
    R.model = { ...cfg, loadMs: Math.round(done.ms), downloadedMB: mb(Object.values(done.files).reduce((s, x) => s + x.total, 0)), storageDeltaMB: store0 != null && store1 != null ? mb(store1 - store0) : 'n/a',
      workerIsolated: done.isolated, memBefore: mem0, memAfterLoad: await mem(), note: 'downloadedMB is 0 if cached; use a fresh private window for a clean first-download figure' };
    loaded = true; $('status').textContent = 'Model ready (' + Math.round(done.ms) + ' ms).';
  } catch (e) { R.model = { ...cfg, error: e.message }; $('status').textContent = 'Load failed: ' + e.message; }
  busy = false; show();
};
async function toPCM(blob) {
  const ctx = new AudioContext(); const buf = await ctx.decodeAudioData(await blob.arrayBuffer()); ctx.close();
  const off = new OfflineAudioContext(1, Math.ceil(buf.duration * 16000), 16000); const s = off.createBufferSource(); s.buffer = buf; s.connect(off.destination); s.start();
  return (await off.startRendering()).getChannelData(0);
}
async function transcribe(blob) {
  if (!loaded || busy) { $('status').textContent = loaded ? 'Busy.' : 'Load a model first.'; return; }
  busy = true; $('status').textContent = 'Transcribing…';
  try {
    const pcm = await toPCM(blob), audioSec = pcm.length / 16000;
    worker.postMessage({ type: 'transcribe', audio: pcm }, [pcm.buffer]);
    const r = await wait('result');
    R.runs.push({ audioSec: +audioSec.toFixed(1), ms: Math.round(r.ms), realTimeFactor: +(r.ms / 1000 / audioSec).toFixed(2), memAfter: await mem(), text: r.text });
    $('text').value = r.text; $('status').textContent = 'Done: ' + Math.round(r.ms) + ' ms for ' + audioSec.toFixed(1) + ' s of audio.';
  } catch (e) { R.runs.push({ error: e.message }); $('status').textContent = 'Failed: ' + e.message; }
  busy = false; show();
}
let rec, chunks, stream;
$('rec').onclick = async () => {
  if (rec?.state === 'recording') { rec.stop(); return; }
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e) { $('status').textContent = 'Microphone error: ' + e.name; return; }
  chunks = []; rec = new MediaRecorder(stream); rec.ondataavailable = (e) => chunks.push(e.data);
  rec.onstop = () => { stream.getTracks().forEach((t) => t.stop()); $('rec').textContent = 'Record'; transcribe(new Blob(chunks, { type: rec.mimeType })); };
  rec.start(); $('rec').textContent = 'Stop and transcribe';
};
$('file').onchange = (e) => e.target.files[0] && transcribe(e.target.files[0]);
$('copy').onclick = () => navigator.clipboard.writeText(JSON.stringify(R, null, 2));
show();
