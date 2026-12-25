import { AppError } from '@/shared/utils.js';

const translations = new Map<string, string>();
let translating = 0;

/** Translates a bounded excerpt for the paper-library API using the configured local model. */
export async function translatePaperExcerpt(
  source: string,
  target: 'zh-CN' | 'zh-TW',
  signal: AbortSignal,
): Promise<string> {
  const endpoint = process.env.CLOUDCLI_PDF_TRANSLATION_URL;
  const model = process.env.CLOUDCLI_PDF_TRANSLATION_MODEL;
  if (!endpoint || !model) {
    throw new AppError('PDF translation is unavailable.', { statusCode: 503, code: 'PDF_TRANSLATION_UNAVAILABLE' });
  }
  const key = JSON.stringify([endpoint, model, target, source]);
  const cached = translations.get(key);
  if (cached) return cached;
  if (translating >= 2) {
    throw new AppError('PDF translation is busy.', { statusCode: 503, code: 'PDF_TRANSLATION_BUSY' });
  }

  translating++;
  try {
    const language = target === 'zh-TW' ? '繁体中文' : '简体中文';
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: `请将以下文本翻译成${language}，只输出译文：\n\n${source}` }],
        temperature: 0,
        max_tokens: 1024,
      }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Model request failed');
    }
    const result = await response.json() as {
      choices?: { finish_reason?: string; message?: { content?: unknown } }[];
    };
    const choice = result.choices?.[0];
    const translation = typeof choice?.message?.content === 'string' ? choice.message.content.trim() : '';
    if (!translation || translation.length > 4000 || choice?.finish_reason === 'length') {
      throw new Error('Model returned an incomplete translation');
    }
    if (translations.size >= 128) translations.delete(translations.keys().next().value!);
    translations.set(key, translation);
    return translation;
  } catch {
    throw new AppError('PDF translation failed.', { statusCode: 502, code: 'PDF_TRANSLATION_FAILED' });
  } finally {
    translating--;
  }
}
