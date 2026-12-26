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

export function getActiveGroqModel(fallback = DEFAULT_GROQ_MODEL) {
    return cachedResolvedModel || fallback;
}

export function getAvailableGroqModels() {
    return cachedAvailableModels;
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
            ...history.slice(-8),
            { role: 'user', content: userMessage },
        ];

        const isReasoningModel = /(gpt-oss|qwen3)/i.test(model);
        const body = {
            model,
            messages,
            temperature: 0.25,
            max_tokens: isReasoningModel ? 1200 : 350,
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
            throw err;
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

    const initialModel = cachedResolvedModel || model;
    try {
        const content = await callGroqChatOnce({
            apiKey,
            model: initialModel,
            systemPrompt,
            history,
            userMessage,
            timeoutMs,
        });
        cachedResolvedModel = initialModel;
        return content;
    } catch (err) {
        const isRetryableModelErr =
            err?.status === 404 ||
            err?.status === 403 ||
            err?.status === 502 ||
            /model_not_found|model_decommissioned|does not exist|empty content/i.test(err?.message || '');
        if (!isRetryableModelErr) {
            throw err;
        }

        // Auto-discover available models for this Groq key and retry cleanly
        cachedResolvedModel = null;
        const available = await fetchAvailableGroqChatModels(apiKey);
        const candidates = available.filter((id) => id !== initialModel).slice(0, 3);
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
                cachedResolvedModel = candidate;
                console.log(`[Groq] Auto-switched from "${initialModel}" to permitted model "${candidate}".`);
                return content;
            } catch (retryErr) {
                lastErr = retryErr;
            }
        }
        throw lastErr;
    }
}
