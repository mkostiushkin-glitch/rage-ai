import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { models } from './model-catalog.js';

const files = new Map([
  [models.smol135.id, ['bartowski/SmolLM2-135M-Instruct-GGUF', 'SmolLM2-135M-Instruct-Q4_K_M.gguf']],
  [models.smolClassic.id, ['MaziyarPanahi/SmolLM-135M-Instruct-GGUF', 'SmolLM-135M-Instruct.Q4_K_M.gguf']],
  [models.falconTiny.id, ['tiiuae/Falcon-H1-Tiny-90M-Instruct-GGUF', 'Falcon-H1-Tiny-90M-Instruct-Q4_K_M.gguf']]
]);
let llama;
let loaded;
let loadedId;

export const compactIds = [...files.keys()];

async function getFile(id, cache, progress) {
  const [repo, file] = files.get(id);
  await mkdir(cache, { recursive: true });
  const dest = path.join(cache, file);
  try { if ((await stat(dest)).size > 0) return dest; } catch {}
  const temp = dest + '.part';
  try {
    const response = await fetch(`https://huggingface.co/${repo}/resolve/main/${file}`, { signal: AbortSignal.timeout(600000) });
    if (!response.ok || !response.body) throw new Error(`Не удалось загрузить модель (${response.status}).`);
    const total = Number(response.headers.get('content-length')) || 0;
    let bytes = 0, last = 0;
    const stream = Readable.fromWeb(response.body);
    stream.on('data', chunk => {
      bytes += chunk.length;
      if (total && Date.now() - last > 1000) {
        last = Date.now();
        progress(Math.min(100, Math.round(bytes / total * 100)));
      }
    });
    await pipeline(stream, createWriteStream(temp));
    await rename(temp, dest);
    return dest;
  } catch (error) { await rm(temp, { force: true }); throw error; }
}

export async function generateCompact(id, messages, cache, progress, onText, signal) {
  if (!files.has(id)) throw new Error('Эта модель требует больше памяти.');
  const { getLlama, LlamaChatSession } = await import('node-llama-cpp');
  if (!llama) llama = await getLlama({ gpu: false, maxThreads: 1, build: 'never', skipDownload: true, logLevel: 'error' });
  const file = await getFile(id, cache, progress);
  if (signal.aborted) return;
  if (!loaded || loadedId !== id) {
    if (loaded) await loaded.dispose();
    loaded = undefined;
    loadedId = undefined;
    loaded = await llama.loadModel({ modelPath: file, gpuLayers: 0 });
    loadedId = id;
  }
  if (signal.aborted) return;
  const context = await loaded.createContext({ contextSize: 512, batchSize: 32, threads: 1 });
  try {
    const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
    const session = new LlamaChatSession({ contextSequence: context.getSequence(), ...(system ? { systemPrompt: system.slice(0, 400) } : {}) });
    const dialogue = messages.filter(m => m.role !== 'system');
    const last = dialogue.at(-1);
    if (!last || last.role !== 'user') throw new Error('Последнее сообщение должно быть от пользователя.');
    const history = session.getChatHistory();
    for (const m of dialogue.slice(-4, -1)) {
      if (m.role === 'user') history.push({ type: 'user', text: m.content.slice(-250) });
      else if (m.role === 'assistant') history.push({ type: 'model', response: [m.content.slice(-250)] });
    }
    session.setChatHistory(history);
    await session.prompt(last.content.slice(-800), { maxTokens: 80, temperature: 0, signal, onTextChunk: onText });
  } finally { await context.dispose(); }
}
