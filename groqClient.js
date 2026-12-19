/**
 * Groq AI client for Vanta AI (OpenAI-compatible REST API via native fetch).
 * Gives Vanta full-sentence comprehension with systemInstruction.md, live DB status,
 * clickable Discord <#channelId> formatting, and per-user conversation memory.
 */

import { formatChannelLinks } from './faqEngine.js';

const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
export const DEFAULT_GROQ_MODEL = 'llama-3.3-70b-versatile';

/**
 * Ensures AI replies always start with a single clean `Hey <@userId>, ` greeting
 * and render channel mentions as clickable `<#channelId>` links (never in backticks).
 */
export function formatAiResponse(rawText, userId, channelMentions = {}) {
    if (!rawText) return '';

    let text = String(rawText).trim();
    // Unwrap accidental inline code backticks around Discord channel links or #slugs
    text = text.replace(/`((?:<#\d+>|#[a-z0-9-]+))`/gi, '$1');
    text = formatChannelLinks(text, channelMentions);

    // Normalize leading greeting so we never double-prefix `Hey <@userId>,`
    const userMentionPattern = new RegExp(`^hey\\s*,?\\s*<@!?${userId}>[,:\\s-]*`, 'i');
    if (userMentionPattern.test(text)) {
        text = text.replace(userMentionPattern, '').trim();
    } else {
        text = text.replace(/^hey\s+@?[^,<>\n:]{1,40}[,:]\s*/i, '').trim();
    }

    return `Hey <@${userId}>, ${text}`;
}

export async function generateGroqReply({
    apiKey,
    model = DEFAULT_GROQ_MODEL,
    systemPrompt,
    history = [],
    userMessage,
    timeoutMs = 9000,
}) {
    if (!apiKey) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const messages = [
            { role: 'system', content: systemPrompt },
            ...history.slice(-8),
            { role: 'user', content: userMessage },
        ];

        const res = await fetch(GROQ_ENDPOINT, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                model,
                messages,
                temperature: 0.25,
                max_tokens: 320,
            }),
            signal: controller.signal,
        });

        if (!res.ok) {
            const errText = await res.text().catch(() => '');
            throw new Error(`Groq HTTP ${res.status}: ${errText.slice(0, 200)}`);
        }

        const data = await res.json();
        const content = data?.choices?.[0]?.message?.content?.trim();
        return content || null;
    } finally {
        clearTimeout(timer);
    }
}
