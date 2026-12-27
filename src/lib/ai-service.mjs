import { AI_CONFIG, AIProvider } from "./ai-config.mjs";

const getFeatureConfig = (featureKey) =>
  AI_CONFIG[featureKey] || { provider: AIProvider.OPENAI, model: "gpt-4o-mini" };

const DEFAULT_TIMEOUT_MS = 12000;

export const parseAIJson = (raw) => {
  const text = String(raw ?? "").trim();
  try {
    return JSON.parse(text);
  } catch { /* try to salvage below */ }
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) return JSON.parse(fenced[1].trim());
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start !== -1 && end > start) return JSON.parse(text.slice(start, end + 1));
  throw new SyntaxError("No JSON object in AI response");
};

export const callAI = async (env, featureKey, messages, options = {}, forceProvider = null) => {
  const { _isFallback, timeoutMs = DEFAULT_TIMEOUT_MS, maxAttempts, ...providerOptions } = options;
  const config = getFeatureConfig(featureKey);
  const provider = forceProvider || config.provider;
  const model = forceProvider === AIProvider.OPENAI ? "gpt-5.4-mini" : config.model;

  let baseURL = "";
  let apiKey = "";

  if (provider === AIProvider.GEMINI || provider === "google") {
    baseURL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
    apiKey = env.GEMINI_API_KEY;
  } else if (provider === AIProvider.OPENROUTER) {
    baseURL = "https://openrouter.ai/api/v1/chat/completions";
    apiKey = env.OPENROUTER_API_KEY;
  } else {
    baseURL = "https://api.openai.com/v1/chat/completions";
    apiKey = env.OPENAI_API_KEY;
  }

  if (!apiKey) {
    if ((provider === AIProvider.GEMINI || provider === "google") && !_isFallback) {
      return callAI(
        env,
        featureKey,
        messages,
        { ...providerOptions, timeoutMs, maxAttempts, _isFallback: true },
        AIProvider.OPENAI
      );
    }
    const error = new Error(`API key missing for provider: ${provider}`);
    error.status = 503;
    throw error;
  }

  const payload = {
    model,
    messages,
    ...providerOptions,
  };

  if (provider === AIProvider.OPENAI && payload.max_tokens !== undefined) {
    payload.max_completion_tokens = payload.max_tokens;
    delete payload.max_tokens;
  }

  const canFallback = provider === AIProvider.GEMINI && !_isFallback;
  const fallback = () =>
    callAI(
      env,
      featureKey,
      messages,
      { ...providerOptions, timeoutMs, maxAttempts, _isFallback: true },
      AIProvider.OPENAI
    );
  const MAX_RETRIES = maxAttempts ?? (canFallback || _isFallback ? 1 : 2);
  let attempt = 0;

  while (attempt < MAX_RETRIES) {
    try {
      const response = await fetch(baseURL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!response.ok) {
        const isRetryable = response.status === 429 || response.status >= 500;
        if (isRetryable && attempt < MAX_RETRIES - 1) {
          await new Promise((res) => setTimeout(res, Math.pow(2, attempt) * 1000));
          attempt++;
          continue;
        }
        if (canFallback) return await fallback();
        const error = new Error("AI service returned an error.");
        error.status = response.status;
        throw error;
      }

      return response;
    } catch (err) {
      let e = err;
      if (e?.name === "TimeoutError" || e?.name === "AbortError") {
        e = new Error("AI service timed out.");
        e.status = 504;
      }
      if (attempt < MAX_RETRIES - 1 && (!e.status || e.status >= 500 || e.status === 429)) {
        await new Promise((res) => setTimeout(res, Math.pow(2, attempt) * 1000));
        attempt++;
        continue;
      }
      if (canFallback) return await fallback();
      throw e;
    }
  }
};
