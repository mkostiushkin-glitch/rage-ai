import express from 'express';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { models } from './model-catalog.js';
import { compactIds, generateCompact } from './compact-engine.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const cache = process.env.RAGE_MODEL_CACHE || path.join(root, '.model-cache');
const memoryLimit = process.constrainedMemory?.() || 0;
const compactOnly = Boolean(memoryLimit && memoryLimit < 768 * 1024 ** 2);
const catalog = new Map(Object.values(models).map(model => [model.id, model]));
let generator;
let loadedId;
let generating = false;
let ocrWorker;
let recognizing = false;

// Custom models added in Rage can also be loaded from the existing catalog.
async function findModel(id) {
  if (catalog.has(id)) return catalog.get(id);
  const url = process.env.SUPABASE_URL || 'https://pzjxykbwaqifhyqtnehn.supabase.co';
  const key = process.env.SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_m84-5fc_KANORHnapldsOQ_j9VW_GeM';
  const response = await fetch(`${url}/rest/v1/rpc/rage_list_models`, {
    method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json' }, body: '{}'
  });
  if (!response.ok) throw new Error('Каталог моделей недоступен.');
  const entries = await response.json();
  const entry = Array.isArray(entries) && entries.find(item => item.repository === id);
  return entry ? { id: entry.repository, name: entry.model_name } : null;
}

function plainPrompt(messages) {
  return messages.map(item => {
    const label = item.role === 'system' ? 'Инструкции' : item.role === 'user' ? 'Пользователь' : 'Rage';
    return `${label}: ${item.content}`;
  }).join('\n\n') + '\n\nRage:';
}

app.get('/api/capabilities', (_req, res) => res.json({ compactOnly, compactIds }));

app.post('/api/chat', express.json({ limit: '512kb' }), async (req, res) => {
  const { model, messages } = req.body || {};
  if (typeof model !== 'string' || !Array.isArray(messages) || !messages.length || messages.length > 12 ||
      messages.some(m => !m || !['system', 'user', 'assistant'].includes(m.role) || typeof m.content !== 'string')) {
    return res.status(400).type('text').send('Некорректный запрос.');
  }
  if (compactOnly && !compactIds.includes(model))
    return res.status(503).type('text').send('На бесплатном сервере доступны только компактные модели. Выбери SmolLM2 135M, SmolLM 135M или Falcon H1 Tiny 90M.');
  if (generating) return res.status(429).type('text').send('Сервер отвечает другому пользователю. Повтори запрос чуть позже.');
  generating = true;
  const abort = new AbortController();
  let stopping;
  res.on('close', () => { abort.abort(); stopping?.interrupt(); });
  let lastProgressAt = 0;
  let heartbeat;
  try {
    const selected = await findModel(model);
    if (!selected) return res.status(404).type('text').send('Модель отсутствует в каталоге.');
    res.status(200).type('application/x-ndjson');
    res.setHeader('Cache-Control', 'no-store');
    res.flushHeaders();
    const send = (type, text = '') => {
      if (!res.destroyed) res.write(JSON.stringify({ type, text }) + '\n');
    };
    heartbeat = setInterval(() => send('ping'), 10000);
    if (compactOnly) {
      send('progress', `Сервер загружает ${selected.name}…`);
      await generateCompact(model, messages, cache, percent => send('progress', `Сервер загружает ${selected.name} · ${percent}%`), part => send('part', part), abort.signal);
      if (!abort.signal.aborted) { send('done'); res.end(); }
      return;
    }
    const { pipeline, TextStreamer, InterruptableStoppingCriteria, env } = await import('@huggingface/transformers');
    env.cacheDir = cache;
    stopping = new InterruptableStoppingCriteria();
    if (!generator || loadedId !== model) {
      if (generator) await generator.dispose?.();
      generator = undefined;
      loadedId = undefined;
      send('progress', `Сервер загружает ${selected.name}…`);
      generator = await pipeline('text-generation', model, {
        device: process.env.RAGE_DEVICE || 'cpu',
        dtype: process.env.RAGE_DTYPE || 'q4',
        session_options: {
          intraOpNumThreads: 1,
          interOpNumThreads: 1,
          enableCpuMemArena: false,
          enableMemPattern: false,
          graphOptimizationLevel: 'basic'
        },
        progress_callback: info => {
          if (info.status === 'progress' && Number.isFinite(info.progress) && Date.now() - lastProgressAt > 1000) {
            lastProgressAt = Date.now();
            send('progress', `Сервер загружает ${selected.name} · ${Math.round(info.progress)}%`);
          }
        }
      });
      loadedId = model;
    }
    if (stopping.interrupted) return;
    const input = generator.tokenizer?.chat_template ? messages : plainPrompt(messages);
    const streamer = new TextStreamer(generator.tokenizer, {
      skip_prompt: true, skip_special_tokens: true,
      callback_function: part => send('part', part)
    });
    await generator(input, { max_new_tokens: 96, do_sample: false, repetition_penalty: 1.15, no_repeat_ngram_size: 3, stopping_criteria: stopping, streamer });
    send('done');
    res.end();
  } catch (error) {
    if (res.headersSent) {
      if (!res.destroyed) res.end(JSON.stringify({ type: 'error', text: String(error?.message || error) }) + '\n');
    } else res.status(503).type('text').send(String(error?.message || error));
  } finally { clearInterval(heartbeat); generating = false; }
});

app.post('/api/ocr', express.raw({ type: ['image/png', 'image/jpeg', 'image/webp', 'image/bmp', 'image/tiff'], limit: '10mb' }), async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).type('text').send('Неподдерживаемое изображение.');
  if (recognizing) return res.status(429).type('text').send('Распознавание занято. Повтори позже.');
  recognizing = true;
  try {
    if (!ocrWorker) {
      const { createWorker } = await import('tesseract.js');
      ocrWorker = await createWorker('rus+eng');
    }
    const result = await ocrWorker.recognize(req.body);
    res.json({ text: result.data.text });
  } catch (error) { res.status(503).type('text').send(String(error?.message || error)); }
  finally { recognizing = false; }
});

app.get('/', (_req, res) => res.sendFile(path.join(root, 'index.html')));
for (const file of ['model-catalog.js', 'manifest.webmanifest', 'service-worker-v13.js']) {
  app.get(`/${file}`, (_req, res) => res.sendFile(path.join(root, file)));
}
app.use('/icons', express.static(path.join(root, 'icons')));
app.listen(Number(process.env.PORT || 3000), '0.0.0.0');
