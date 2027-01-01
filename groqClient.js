/**
 * Groq AI client for Vanta AI (OpenAI-compatible REST API via native fetch).
 * Auto-discovers permitted chat models on your Groq account via /openai/v1/models
 * so model restrictions or deprecations never leave Vanta stuck on HTTP 404.
 */

import { formatChannelLinks } from './faqEngine.js';

const GROQ_CHAT_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_MODELS_ENDPOINT = 'https://api.groq.com/openai/v1/models';
export const DEFAULT_GROQ_MODEL = 'llama-3.3-70b-versatile';

export const PREFERRED_CHAT_MODELS = [
    'llama-3.3-70b-versatile',
    'meta-llama/llama-4-maverick-17b-128e-instruct',
    'meta-llama/llama-4-scout-17b-16e-instruct',
    'openai/gpt-oss-120b',
    'qwen/qwen3-32b',
    'llama-3.1-8b-instant',
    'openai/gpt-oss-20b',
    'gemma2-9b-it',
];

const NON_CHAT_MODEL_PATTERN = /(whisper|tts|playai|orpheus|guard|safeguard|embed|vision-preview)/i;

let cachedResolvedModel = null;
let cachedAvailableModels = [];
const modelCooldowns = new Map();

const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60000;
const LOW_TPM_THRESHOLD = 2200;
const LOW_TPM_COOLDOWN_MS = 25000;

export function getActiveGroqModel(fallback = DEFAULT_GROQ_MODEL) {
    return cachedResolvedModel || fallback;
}

export function getAvailableGroqModels() {
    return cachedAvailableModels;
}

export function resetGroqClientState() {
    cachedResolvedModel = null;
    cachedAvailableModels = [];
    modelCooldowns.clear();
}

function isModelCoolingDown(modelId, now = Date.now()) {
    const until = modelCooldowns.get(modelId);
    if (!until) return false;
    if (now >= until) {
        modelCooldowns.delete(modelId);
        return false;
    }
    return true;
}

function parseRetryAfterMs(errText = '', headers = null) {
    const headerVal = headers?.get?.('retry-after');
    if (headerVal) {
        const secs = parseFloat(headerVal);
        if (!Number.isNaN(secs) && secs > 0) {
            return Math.min(Math.max(Math.ceil(secs * 1000) + 500, 5000), 120000);
        }
    }
    const secMatch = String(errText).match(/try\s+again\s+in\s+([\d.]+)\s*s\b/i);
    if (secMatch) {
        return Math.min(Math.max(Math.ceil(parseFloat(secMatch[1]) * 1000) + 500, 5000), 120000);
    }
    const msMatch = String(errText).match(/try\s+again\s+in\s+([\d.]+)\s*ms\b/i);
    if (msMatch) {
        return Math.min(Math.max(Math.ceil(parseFloat(msMatch[1])) + 500, 5000), 120000);
    }
    return DEFAULT_RATE_LIMIT_COOLDOWN_MS;
}

/**
 * Queries Groq /openai/v1/models and returns permitted chat models in priority order.
 */
export async function fetchAvailableGroqChatModels(apiKey, timeoutMs = 6000) {
    if (!apiKey) return [];

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const res = await fetch(GROQ_MODELS_ENDPOINT, {
            method: 'GET',
            headers: { 'Authorization': `Bearer ${apiKey}` },
            signal: controller.signal,
        });
        if (!res.ok) return [];

        const data = await res.json().catch(() => null);
        const ids = Array.isArray(data?.data)
            ? data.data
                .filter((m) => m?.id && m.active !== false && !NON_CHAT_MODEL_PATTERN.test(m.id))
                .map((m) => m.id)
            : [];

        const ordered = [];
        for (const pref of PREFERRED_CHAT_MODELS) {
            if (ids.includes(pref)) ordered.push(pref);
        }
        for (const id of ids) {
            if (!ordered.includes(id)) ordered.push(id);
        }

        cachedAvailableModels = ordered;
        return ordered;
    } catch {
        return [];
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Resolves the best active chat model for the given API key and caches it.
 */
export async function resolveBestGroqModel(apiKey, preferred = DEFAULT_GROQ_MODEL) {
    const available = await fetchAvailableGroqChatModels(apiKey);
    if (available.length === 0) {
        return { resolved: preferred, available: [] };
    }
    const chosen = available.includes(preferred) ? preferred : available[0];
    cachedResolvedModel = chosen;
    return { resolved: chosen, available };
}

/**
 * Ensures AI replies strip any hidden reasoning tags, start cleanly with `Hey <@userId>, `,
 * and render channel mentions as clickable `<#channelId>` links (never in backticks).
 */
export function formatAiResponse(rawText, userId, channelMentions = {}) {
    if (!rawText) return '';

    let text = String(rawText)
        .replace(/<think>[\s\S]*?<\/think>\s*/gi, '')
        .trim();

    // Unwrap accidental markdown wrappers or backticks around Discord channel links or #slugs
    text = text.replace(/[`*_~]+((?:<#\d+>|#[a-z0-9-]+))[`*_~]+/gi, '$1');
    text = formatChannelLinks(text, channelMentions);

    // Collapse redundant duplicate channel mentions like "<#123> ( <#123> )" or "<#123> <#123>"
    text = text.replace(/(<#\d+>)[*_`~\s]*\([*_`~\s]*\1[*_`~\s]*\)/g, '$1');
    text = text.replace(/(<#\d+>)(?:\s*\1)+/g, '$1');

    // Normalize leading greeting so we never double-prefix `Hey <@userId>,`
    const userMentionPattern = new RegExp(`^hey\\s*,?\\s*<@!?${userId}>[,:\\s-]*`, 'i');
    if (userMentionPattern.test(text)) {
        text = text.replace(userMentionPattern, '').trim();
    } else {
        text = text.replace(/^hey\s+@?[^,<>\n:]{1,40}[,:]\s*/i, '').trim();
    }

    return `Hey <@${userId}>, ${text}`;
}

async function callGroqChatOnce({ apiKey, model, systemPrompt, history, userMessage, timeoutMs }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const messages = [
            { role: 'system', content: systemPrompt },
            ...history.slice(-4),
            { role: 'user', content: userMessage },
        ];

        const isReasoningModel = /(gpt-oss|qwen3)/i.test(model);
        const body = {
            model,
            messages,
            temperature: 0.25,
            max_tokens: isReasoningModel ? 550 : 300,
            ...(model.includes('gpt-oss') ? { reasoning_effort: 'low' } : {}),
        };

        const res = await fetch(GROQ_CHAT_ENDPOINT, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
            signal: controller.signal,
        });

        if (!res.ok) {
            const errText = await res.text().catch(() => '');
            const err = new Error(`Groq HTTP ${res.status}: ${errText.slice(0, 200)}`);
            err.status = res.status;
            if (res.status === 429) {
                err.retryAfterMs = parseRetryAfterMs(errText, res.headers);
            }
            throw err;
        }

        // Proactively rotate away briefly if remaining tokens for this model are low
        const remainingTokensRaw = res.headers?.get?.('x-ratelimit-remaining-tokens');
        const remainingTokens = remainingTokensRaw !== null && remainingTokensRaw !== undefined ? Number(remainingTokensRaw) : NaN;
        if (!Number.isNaN(remainingTokens) && remainingTokens < LOW_TPM_THRESHOLD) {
            modelCooldowns.set(model, Date.now() + LOW_TPM_COOLDOWN_MS);
        }

        const data = await res.json();
        const choice = data?.choices?.[0];
        const content = choice?.message?.content?.trim();
        if (!content) {
            const err = new Error(`Groq returned empty content for "${model}" (finish_reason=${choice?.finish_reason || 'unknown'})`);
            err.status = 502;
            throw err;
        }
        return content;
    } finally {
        clearTimeout(timer);
    }
}

export async function generateGroqReply({
    apiKey,
    model = DEFAULT_GROQ_MODEL,
    systemPrompt,
    history = [],
    userMessage,
    timeoutMs = 12000,
}) {
    if (!apiKey) return null;

    const primaryModel = cachedResolvedModel || model;
    const now = Date.now();

    // Ensure we know all permitted models so we can rotate seamlessly across them
    let available = cachedAvailableModels.length > 0 ? cachedAvailableModels : [];
    const orderedPool = [primaryModel, ...available.filter((id) => id !== primaryModel)];
    let firstReady = orderedPool.find((id) => !isModelCoolingDown(id, now)) || primaryModel;

    try {
        const content = await callGroqChatOnce({
            apiKey,
            model: firstReady,
            systemPrompt,
            history,
            userMessage,
            timeoutMs,
        });
        cachedResolvedModel = firstReady;
        return content;
    } catch (err) {
        const isRateLimitErr =
            err?.status === 429 ||
            /rate\s*limit|tokens\s*per\s*minute|requests\s*per\s*minute|too\s*many\s*requests/i.test(err?.message || '');
        const isModelUnavailableErr =
            err?.status === 404 ||
            err?.status === 403 ||
            err?.status === 502 ||
            /model_not_found|model_decommissioned|does not exist|empty content/i.test(err?.message || '');

        if (!isRateLimitErr && !isModelUnavailableErr) {
            throw err;
        }

        if (isRateLimitErr) {
            modelCooldowns.set(firstReady, Date.now() + (err.retryAfterMs || DEFAULT_RATE_LIMIT_COOLDOWN_MS));
        }

        // Refresh permitted model list if unavailable or not cached yet
        if (isModelUnavailableErr || available.length === 0) {
            if (isModelUnavailableErr && firstReady === cachedResolvedModel) {
                cachedResolvedModel = null;
            }
            available = await fetchAvailableGroqChatModels(apiKey);
        }

        const retryNow = Date.now();
        const candidates = available.filter((id) => id !== firstReady && !isModelCoolingDown(id, retryNow));
        if (candidates.length === 0) {
            throw err;
        }

        let lastErr = err;
        for (const candidate of candidates) {
            try {
                const content = await callGroqChatOnce({
                    apiKey,
                    model: candidate,
                    systemPrompt,
                    history,
                    userMessage,
                    timeoutMs,
                });
                if (isModelUnavailableErr) {
                    cachedResolvedModel = candidate;
                    console.log(`[Groq] Auto-switched from "${firstReady}" to permitted model "${candidate}".`);
                } else {
                    console.log(`[Groq] Rate-limit failover: "${firstReady}" cooling down -> served by "${candidate}".`);
                }
                return content;
            } catch (retryErr) {
                lastErr = retryErr;
                if (retryErr?.status === 429) {
                    modelCooldowns.set(candidate, Date.now() + (retryErr.retryAfterMs || DEFAULT_RATE_LIMIT_COOLDOWN_MS));
                }
            }
        }
        throw lastErr;
    }
}
