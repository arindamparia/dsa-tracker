import { AI_CONFIG, AIProvider } from "./ai-config.mjs";

const getFeatureConfig = (featureKey) =>
  AI_CONFIG[featureKey] || {
    provider: AIProvider.GEMINI,
    model: "gemini-flash-lite-latest",
  };

const DEFAULT_TIMEOUT_MS = 18000;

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

function resolveProvider(env, provider) {
  if (provider === AIProvider.GEMINI || provider === "google") {
    return {
      provider: AIProvider.GEMINI,
      baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      apiKey: env?.GEMINI_API_KEY || "",
    };
  }
  if (provider === AIProvider.OPENROUTER) {
    return {
      provider: AIProvider.OPENROUTER,
      baseURL: "https://openrouter.ai/api/v1/chat/completions",
      apiKey: env?.OPENROUTER_API_KEY || "",
    };
  }
  return {
    provider: AIProvider.OPENAI,
    baseURL: "https://api.openai.com/v1/chat/completions",
    apiKey: env?.OPENAI_API_KEY || "",
  };
}

function buildCandidates(config, forceProvider = null) {
  if (forceProvider) {
    return [{
      provider: forceProvider,
      model: forceProvider === AIProvider.GEMINI ? "gemini-flash-lite-latest" : "gpt-4o-mini",
    }];
  }
  const primary = { provider: config.provider, model: config.model };
  const chain = Array.isArray(config.fallbackChain) ? config.fallbackChain : [];
  const seen = new Set();
  const result = [];
  for (const c of [primary, ...chain]) {
    if (!c?.provider || !c?.model) continue;
    const key = `${c.provider}:${c.model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(c);
  }
  return result;
}

export const callAI = async (env, featureKey, messages, options = {}, forceProvider = null) => {
  const { _isFallback, timeoutMs = DEFAULT_TIMEOUT_MS, maxAttempts, ...providerOptions } = options;
  const config = getFeatureConfig(featureKey);
  const candidates = buildCandidates(config, forceProvider);

  let lastError = null;

  for (let idx = 0; idx < candidates.length; idx++) {
    const { provider, model } = candidates[idx];
    const resolved = resolveProvider(env, provider);

    if (!resolved.apiKey) {
      lastError = Object.assign(new Error(`API key missing for provider: ${provider}`), { status: 503 });
      continue;
    }

    const payload = {
      model,
      messages,
      ...providerOptions,
    };

    if (resolved.provider === AIProvider.OPENAI && payload.max_tokens !== undefined) {
      payload.max_completion_tokens = payload.max_tokens;
      delete payload.max_tokens;
    }

    const attempts = maxAttempts ?? (candidates.length > 1 ? 1 : 2);
    const hasMoreCandidates = idx < candidates.length - 1;

    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const response = await fetch(resolved.baseURL, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${resolved.apiKey}`,
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (!response.ok) {
          const errSnippet = (await response.text().catch(() => "")).slice(0, 180);
          console.warn(
            JSON.stringify({
              level: "warn",
              message: "ai candidate failed",
              featureKey,
              provider: resolved.provider,
              model,
              status: response.status,
              detail: errSnippet,
            })
          );

          const isRetryable = response.status === 429 || response.status >= 500;
          if (isRetryable && attempt < attempts - 1) {
            await new Promise((res) => setTimeout(res, Math.pow(2, attempt) * 1000));
            continue;
          }

          lastError = Object.assign(new Error("AI service returned an error."), {
            status: response.status,
            provider: resolved.provider,
            model,
          });
          if (hasMoreCandidates) break;
          throw lastError;
        }

        return response;
      } catch (err) {
        let e = err;
        if (e?.name === "TimeoutError" || e?.name === "AbortError") {
          e = Object.assign(new Error("AI service timed out."), { status: 504 });
        }
        console.warn(
          JSON.stringify({
            level: "warn",
            message: "ai candidate exception",
            featureKey,
            provider: resolved.provider,
            model,
            status: e?.status || 0,
            error: e?.message,
          })
        );
        lastError = e;

        if (attempt < attempts - 1 && (!e.status || e.status >= 500 || e.status === 429)) {
          await new Promise((res) => setTimeout(res, Math.pow(2, attempt) * 1000));
          continue;
        }
        if (hasMoreCandidates) break;
        throw e;
      }
    }
  }

  throw lastError || Object.assign(new Error("No AI provider available."), { status: 503 });
};
