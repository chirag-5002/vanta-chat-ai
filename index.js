import { AttachmentBuilder, Client, GatewayIntentBits, ActivityType, PermissionFlagsBits, Events } from 'discord.js';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import {
    handleModerationCommand,
    isBotAddressedForMod,
    isBotDirectlyMentioned,
    safeReply,
    stripBotMentionsAndPrefix,
} from './moderation.js';
import {
    getLiveServerStatusData,
    formatLiveServerStatusBlock,
    getGuildAllowedChannels,
    setGuildAllowedChannel,
} from './liveStatus.js';
import {
    checkStrictGuard,
    computeQuoteCalculation,
    detectRepeatedQuestion,
    extractNumericTokens,
    generateFaqReply,
    normalizeRepeatPrompt,
} from './faqEngine.js';
import { DEFAULT_GROQ_MODEL, formatAiResponse, generateGroqReply, getActiveGroqModel, getAvailableGroqModels, resolveBestGroqModel } from './groqClient.js';
import { fetchMonthVantaLogs, fetchRecentVantaLogs, formatLogsAsMarkdown, getCurrentIstYearMonth, logVantaQA } from './qaLogger.js';

// Load environment variables
dotenv.config();

const DISCORD_TOKEN = process.env.DISCORD_TOKEN;
const GROQ_API_KEY = (process.env.GROQ_API_KEY || '').trim();
const GROQ_MODEL = (process.env.GROQ_MODEL || DEFAULT_GROQ_MODEL).trim();
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const ENABLE_GEMINI = String(process.env.ENABLE_GEMINI || '').toLowerCase() === 'true';
const SYSTEM_INSTRUCTION_FILE = process.env.SYSTEM_INSTRUCTION_FILE || './systemInstruction.md';

if (!DISCORD_TOKEN) {
    console.error('CRITICAL ERROR: DISCORD_TOKEN is not defined in the environment variables.');
    process.exit(1);
}

let resolvedInstructionPath = path.resolve(SYSTEM_INSTRUCTION_FILE);
if (!fs.existsSync(resolvedInstructionPath) && fs.existsSync(path.resolve('./systemInstruction.md'))) {
    resolvedInstructionPath = path.resolve('./systemInstruction.md');
}
const systemInstruction = fs.existsSync(resolvedInstructionPath) ? fs.readFileSync(resolvedInstructionPath, 'utf8') : '';

// Load optional Gemini fallback ONLY if explicitly enabled and key is set
let geminiModel = null;
if (ENABLE_GEMINI && GEMINI_API_KEY) {
    try {
        const { GoogleGenerativeAI } = await import('@google/generative-ai');
        const genAI = new GoogleGenerativeAI(GEMINI_API_KEY);
        geminiModel = genAI.getGenerativeModel({
            model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
            systemInstruction,
        });
        console.log('Optional Gemini fallback enabled.');
    } catch (err) {
        console.warn('Optional Gemini fallback unavailable:', err.message);
    }
}

const aiDiagnostics = {
    groqConfigured: Boolean(GROQ_API_KEY),
    model: GROQ_MODEL,
    calls: 0,
    lastError: null,
    lastSuccessAt: null,
};

if (GROQ_API_KEY) {
    console.log(`Groq AI Mode enabled (requested: ${GROQ_MODEL}) with live DB status & strict ICN guardrails.`);
    if (!GROQ_API_KEY.startsWith('gsk_')) {
        console.warn('[Vanta Warning] GROQ_API_KEY does not start with "gsk_" — double-check Railway Variables!');
    }
    const { resolved, available } = await resolveBestGroqModel(GROQ_API_KEY, GROQ_MODEL);
    aiDiagnostics.model = resolved;
    if (available.length > 0) {
        console.log(`[Groq] Active model selected: ${resolved} (${available.length} chat model(s) permitted on this key).`);
        if (resolved !== GROQ_MODEL) {
            console.log(`[Groq] Note: Requested "${GROQ_MODEL}" was unavailable on this key; auto-switched to "${resolved}".`);
        }
    } else {
        aiDiagnostics.lastError = 'No permitted chat models returned by Groq /v1/models (check Groq Console -> Settings -> Limits)';
        console.warn(`[Groq Warning] ${aiDiagnostics.lastError}`);
    }
} else if (!geminiModel) {
    console.log('Running in Zero-API-Key Local FAQ Mode (set GROQ_API_KEY for full-sentence AI comprehension).');
}

// Parse static ALLOWED_CHANNELS from env (merged with dynamic per-guild DB channels)
const envAllowedChannels = new Set(
    (process.env.ALLOWED_CHANNELS || '')
        .split(',')
        .map((id) => id.trim())
        .filter((id) => id.length > 0)
);

// Per-user, per-channel topic session cache so concurrent users never mix contexts
// Key: `${channelId}:${userId}`, Value: { lastTopic: string|null, history: Array, lastActive: number }
const chatSessions = new Map();
const userCooldowns = new Map();
const SESSION_TIMEOUT_MS = 15 * 60 * 1000;
const USER_COOLDOWN_MS = 1500;

setInterval(() => {
    const now = Date.now();
    for (const [key, session] of chatSessions.entries()) {
        if (now - session.lastActive > SESSION_TIMEOUT_MS) {
            chatSessions.delete(key);
        }
    }
    for (const [userId, ts] of userCooldowns.entries()) {
        if (now - ts > USER_COOLDOWN_MS * 10) {
            userCooldowns.delete(userId);
        }
    }
}, 5 * 60 * 1000);

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
    ],
});

client.once(Events.ClientReady, () => {
    console.log(`=== Bot is Online as ${client.user.tag} ===`);
    client.user.setActivity('ICN chat | Mention me for help!', { type: ActivityType.Watching });
});

function isPrivateTicketChannel(channelName = '') {
    const lower = channelName.toLowerCase();
    return lower.startsWith('ticket-') ||
        lower.startsWith('buy-') ||
        lower.startsWith('sell-') ||
        lower.startsWith('kyc-') ||
        lower.startsWith('support-');
}

const STAFF_ROLE_NAME_RE = /\b(owner|founder|co-?founder|admin|administrator|mod|moderator|staff|management)\b/i;

function isStaffMember(message) {
    if (!message?.guild || !message?.member) return false;
    if (message.guild.ownerId === message.author?.id) return true;
    const adminIds = (process.env.ADMIN_USER_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (adminIds.includes(message.author?.id)) return true;
    const modRoleIds = (process.env.MOD_ROLE_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (modRoleIds.length > 0 && message.member.roles?.cache?.some((r) => modRoleIds.includes(r.id))) {
        return true;
    }
    const perms = message.member.permissions;
    if (
        perms?.has?.(PermissionFlagsBits.Administrator) ||
        perms?.has?.(PermissionFlagsBits.ManageGuild) ||
        perms?.has?.(PermissionFlagsBits.ModerateMembers) ||
        perms?.has?.(PermissionFlagsBits.KickMembers) ||
        perms?.has?.(PermissionFlagsBits.BanMembers) ||
        perms?.has?.(PermissionFlagsBits.ManageMessages)
    ) {
        return true;
    }
    return Boolean(message.member.roles?.cache?.some((r) => STAFF_ROLE_NAME_RE.test(r.name || '')));
}

function isChannelAdmin(message) {
    if (!message.guild || !message.member) return false;
    if (message.guild.ownerId === message.author.id) return true;
    const adminIds = (process.env.ADMIN_USER_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (adminIds.includes(message.author.id)) return true;
    return Boolean(
        message.member.permissions?.has?.(PermissionFlagsBits.Administrator) ||
        message.member.permissions?.has?.(PermissionFlagsBits.ManageGuild)
    );
}

async function handleChannelConfigCommand(message) {
    if (!isBotAddressedForMod(message, client)) return false;

    const cleaned = stripBotMentionsAndPrefix(message.content, message, client).toLowerCase();

    const isEnable = /^(enable|add|on)(\s+here|\s+channel)?$/i.test(cleaned);
    const isDisable = /^(disable|remove|off)(\s+here|\s+channel)?$/i.test(cleaned);
    const isList = /^(channels|list\s*channels)$/i.test(cleaned);
    const isStatus = /^(status|diag|diagnostics|ai\s*status)$/i.test(cleaned);
    const logsMatch = cleaned.match(/^(?:logs|export|questions)(?:\s+(month|\d{4}-\d{2}|\d+))?$/i);
    const isLogs = Boolean(logsMatch);

    if (!isEnable && !isDisable && !isList && !isStatus && !isLogs) return false;

    if (!isChannelAdmin(message)) {
        await safeReply(message, {
            content: `❌ <@${message.author.id}>, only Admins (` + '`Manage Server`' + `) can change auto-reply channels.`,
            allowedMentions: { parse: [], repliedUser: true },
        });
        return true;
    }

    if (isEnable) {
        const { channels, persisted } = await setGuildAllowedChannel(message.guild.id, message.channel.id, true);
        await safeReply(message, {
            content: `✅ Auto-reply enabled in <#${message.channel.id}>! (${channels.length} channel(s) active${persisted ? ', saved in DB' : ', in-memory only — set DATABASE_URL to persist across restarts'})`,
            allowedMentions: { parse: [], repliedUser: true },
        });
        return true;
    }

    if (isDisable) {
        const { channels } = await setGuildAllowedChannel(message.guild.id, message.channel.id, false);
        await safeReply(message, {
            content: `🛑 Auto-reply disabled in <#${message.channel.id}>. (${channels.length} channel(s) remaining)`,
            allowedMentions: { parse: [], repliedUser: true },
        });
        return true;
    }

    if (isStatus) {
        const live = await getLiveServerStatusData(message.guild).catch(() => null);
        const activeModel = getActiveGroqModel(aiDiagnostics.model);
        const availableCount = getAvailableGroqModels().length;
        const engineLine = aiDiagnostics.groqConfigured
            ? `Groq AI (\`${activeModel}\`, permitted: ${availableCount}) — calls: \`${aiDiagnostics.calls}\`${aiDiagnostics.lastError ? `, lastError: \`${aiDiagnostics.lastError}\`` : ', healthy ✅'}`
            : 'Offline Local FAQ Fallback (`GROQ_API_KEY` is NOT set on Railway!)';
        const priceLine = live ? `Buy: ${live.buyPrice ? `₹${live.buyPrice}` : 'N/A'} | Sell: ${live.sellPrice ? `₹${live.sellPrice}` : 'N/A'} | Min: ${live.minQty} USDT | Mode: ${live.buyModeLabel}` : 'Unavailable';
        await safeReply(message, {
            content: `🩺 **Vanta Diagnostics**\n• **AI Engine:** ${engineLine}\n• **DATABASE_URL:** ${process.env.DATABASE_URL ? 'Set ✅' : 'Missing ❌'}\n• **Live Status:** ${priceLine}`,
            allowedMentions: { parse: [], repliedUser: true },
        });
        return true;
    }

    if (isLogs) {
        const arg = (logsMatch[1] || '').toLowerCase();
        const isMonthMode = arg === 'month' || /^\d{4}-\d{2}$/.test(arg);
        const dateTag = isMonthMode
            ? (arg === 'month' ? getCurrentIstYearMonth() : arg)
            : new Date().toISOString().slice(0, 10);

        const { rows, source } = isMonthMode
            ? await fetchMonthVantaLogs(message.guild.id, dateTag, 1000)
            : await fetchRecentVantaLogs(message.guild.id, arg ? Math.min(500, Math.max(1, parseInt(arg, 10))) : 100);

        const markdown = formatLogsAsMarkdown(rows, message.guild.name, source);
        const file = new AttachmentBuilder(Buffer.from(markdown, 'utf8'), {
            name: `vanta_qa_logs_${dateTag}.md`,
        });
        await safeReply(message, {
            content: `📝 Exported **${rows.length}** Q&A log(s) (${isMonthMode ? `month \`${dateTag}\`` : 'latest first'}) from **${source}**.`,
            files: [file],
            allowedMentions: { parse: [], repliedUser: true },
        });
        return true;
    }

    const dbChannels = await getGuildAllowedChannels(message.guild.id);
    const allIds = Array.from(new Set([...envAllowedChannels, ...dbChannels]));
    const formatted = allIds.length > 0 ? allIds.map((id) => `<#${id}>`).join(', ') : 'None (mention `@Vanta` to chat)';
    await safeReply(message, {
        content: `📋 **Active Auto-Reply Channels:** ${formatted}`,
        allowedMentions: { parse: [], repliedUser: true },
    });
    return true;
}

client.on('messageCreate', async (message) => {
    if (message.author.bot || message.system) return;

    const isMentioned = isBotDirectlyMentioned(message, client);
    if (isMentioned && !message.content) {
        console.warn(`[Vanta] Empty message.content in #${message.channel?.name} from ${message.author.tag} — check Message Content Intent in Discord Developer Portal!`);
    }

    // 1. Admin channel toggle commands ("@Vanta enable here" / "disable here" / "channels")
    if (await handleChannelConfigCommand(message)) {
        return;
    }

    // 2. Admin/Mod natural-language moderation ("Vanta ban @user", "Vanta timeout @user 2h", etc.)
    if (await handleModerationCommand(message, client)) {
        return;
    }

    let referencedMsg = null;
    let isReplyToBot = false;
    if (message.reference?.messageId) {
        referencedMsg = await message.fetchReference().catch(() => null);
        isReplyToBot = referencedMsg?.author?.id === client.user.id;
    }

    // Do not auto-reply to Admins, Owners, or Mods chatting/replying to users unless they tag or reply to Vanta directly
    if (isStaffMember(message) && !isMentioned && !isReplyToBot) {
        return;
    }

    const guildChannels = message.guild ? await getGuildAllowedChannels(message.guild.id) : [];
    const isInAllowedChannel = envAllowedChannels.has(message.channel.id) || guildChannels.includes(message.channel.id);

    // Never interrupt private ticket channels unless explicitly mentioned or replied to
    if (isPrivateTicketChannel(message.channel?.name) && !isMentioned && !isReplyToBot) {
        return;
    }

    if (!isMentioned && !isReplyToBot && !isInAllowedChannel) {
        return;
    }

    // Anti-spam per-user cooldown
    const now = Date.now();
    const lastUsed = userCooldowns.get(message.author.id) || 0;
    if (now - lastUsed < USER_COOLDOWN_MS) {
        return;
    }

    const promptText = stripBotMentionsAndPrefix(message.content, message, client);

    if (promptText.length === 0) {
        const hasSticker = Boolean(message.stickers && message.stickers.size > 0);
        if (!isMentioned && !(isInAllowedChannel && hasSticker)) return;

        userCooldowns.set(message.author.id, now);
        const text = isMentioned
            ? `Hey <@${message.author.id}>, Welcome to Inner Circle Network! How can I assist you with buying or selling USDT, fees, KYC, or tickets today?`
            : `Hey <@${message.author.id}>, Let me know if you need any assistance with buying or selling USDT or our exchange services.`;

        await message.channel.send({
            content: text,
            allowedMentions: { parse: [], users: [message.author.id] },
        }).catch((err) => {
            console.error(`[Vanta Send Error] #${message.channel?.name || message.channelId}:`, err.message);
        });
        return;
    }

    try {
        const sessionId = `${message.channel.id}:${message.author.id}`;
        let session = chatSessions.get(sessionId);
        if (!session || (now - session.lastActive > SESSION_TIMEOUT_MS)) {
            session = { lastTopic: null, history: [], groqHistory: [], recentQA: [], lastActive: now };
            chatSessions.set(sessionId, session);
        } else {
            session.lastActive = now;
            if (!Array.isArray(session.recentQA)) session.recentQA = [];
        }

        const liveStatus = await getLiveServerStatusData(message.guild).catch(() => ({
            minQty: 50,
            buyModeKey: 'gateway',
            buyModeLabel: 'Online Payment + CDM',
            buyPrice: null,
            sellPrice: null,
            channelMentions: {},
        }));

        const guardHit = checkStrictGuard({
            userId: message.author.id,
            promptText,
            liveStatus,
            lastTopic: session.lastTopic,
        });

        const faqResult = guardHit || generateFaqReply({
            userId: message.author.id,
            promptText,
            replyContextText: referencedMsg?.content || '',
            liveStatus,
            lastTopic: session.lastTopic,
        });

        // If two members are directly tagging or replying to each other without tagging Vanta,
        // only jump in if it matches an ICN FAQ question.
        const talkingToAnotherUser = !isMentioned && !isReplyToBot && (
            Boolean(referencedMsg) ||
            (message.mentions?.users?.size > 0)
        );
        if (!faqResult.matched && talkingToAnotherUser) {
            return;
        }

        userCooldowns.set(message.author.id, now);
        let finalReplyText = faqResult.text;

        const isRepeated = detectRepeatedQuestion(session.recentQA, {
            promptText,
            faqResult,
            now,
        });

        const replyContext = referencedMsg?.content
            ? `[Replying to ${referencedMsg.author.username}: "${referencedMsg.content.slice(0, 300)}"]\n`
            : '';
        const liveBlock = formatLiveServerStatusBlock(liveStatus);
        const quoteCalc = computeQuoteCalculation(promptText, liveStatus);
        const quoteBlock = quoteCalc?.promptHint ? `\n${quoteCalc.promptHint}` : '';
        const formattedPrompt = `${liveBlock}${quoteBlock}\n${replyContext}[User: ${message.author.username} (ID: ${message.author.id})]: ${promptText}`;

        // 1. Primary Full-Sentence AI via Groq (skip on repeats, strict guardrails, or trivial greetings/acks)
        let aiHandled = false;
        let usedEngine = isRepeated
            ? 'repeat-guard'
            : (guardHit ? 'guard' : (faqResult.matched ? 'faq' : 'faq-fallback'));
        let usedModel = null;

        if (isRepeated) {
            finalReplyText = `Hey <@${message.author.id}>, I already answered this in the conversation above — please check that reply instead of asking the same question again, and feel free to ask something else.`;
        } else if (!guardHit && !faqResult.skipAi && GROQ_API_KEY) {
            try {
                await message.channel.sendTyping().catch(() => null);
                const groqText = await generateGroqReply({
                    apiKey: GROQ_API_KEY,
                    model: GROQ_MODEL,
                    systemPrompt: systemInstruction,
                    history: session.groqHistory,
                    userMessage: formattedPrompt,
                });
                if (groqText) {
                    finalReplyText = formatAiResponse(groqText, message.author.id, liveStatus.channelMentions);
                    session.groqHistory.push(
                        { role: 'user', content: `[User: ${message.author.username} (ID: ${message.author.id})]: ${promptText}` },
                        { role: 'assistant', content: finalReplyText }
                    );
                    if (session.groqHistory.length > 4) {
                        session.groqHistory = session.groqHistory.slice(-4);
                    }
                    aiHandled = true;
                    usedEngine = 'groq';
                    usedModel = getActiveGroqModel(aiDiagnostics.model);
                    aiDiagnostics.calls += 1;
                    aiDiagnostics.lastError = null;
                    aiDiagnostics.lastSuccessAt = new Date().toISOString();
                }
            } catch (groqErr) {
                aiDiagnostics.lastError = groqErr.message;
                console.warn('Groq AI request failed, falling back cleanly:', groqErr.message);
            }
        }

        // 2. Optional Gemini fallback ONLY when local FAQ didn't match & Groq didn't handle it
        if (!isRepeated && !aiHandled && !faqResult.matched && geminiModel) {
            try {
                await message.channel.sendTyping().catch(() => null);
                const chat = geminiModel.startChat({
                    history: session.history,
                    generationConfig: { maxOutputTokens: 300, temperature: 0.15 },
                });
                const result = await chat.sendMessage(formattedPrompt);
                const aiText = result.response.text().trim();
                if (aiText) {
                    finalReplyText = formatAiResponse(aiText, message.author.id, liveStatus.channelMentions);
                    session.history = await chat.getHistory();
                    usedEngine = 'gemini';
                    usedModel = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
                }
            } catch (aiErr) {
                console.warn('Optional Gemini fallback skipped:', aiErr.message);
            }
        }

        if (faqResult.nextTopic) {
            session.lastTopic = faqResult.nextTopic;
        }
        session.lastActive = Date.now();
        if (!isRepeated && faqResult.ruleGroup !== 'chat') {
            const normPrompt = normalizeRepeatPrompt(promptText);
            if (normPrompt) {
                session.recentQA.push({
                    normPrompt,
                    nums: extractNumericTokens(normPrompt),
                    ruleId: faqResult.ruleId || null,
                    ts: session.lastActive,
                });
                if (session.recentQA.length > 10) {
                    session.recentQA = session.recentQA.slice(-10);
                }
            }
        }

        // Send directly into the channel tagging the user ("Hey @User, ...") without Discord reply-quote clutter
        const safeMentions = { parse: [], users: [message.author.id] };

        if (finalReplyText.length <= 2000) {
            await message.channel.send({
                content: finalReplyText,
                allowedMentions: safeMentions,
            });
        } else {
            const chunks = chunkString(finalReplyText, 1900);
            for (const chunk of chunks) {
                await message.channel.send({ content: chunk, allowedMentions: safeMentions });
            }
        }

        // Save every answered Q&A asynchronously for post-launch quality review
        logVantaQA({
            guildId: message.guild?.id || 'dm',
            channelId: message.channel.id,
            channelName: message.channel?.name || '',
            userId: message.author.id,
            userTag: message.author.tag || message.author.username,
            question: promptText,
            reply: finalReplyText,
            engine: usedEngine,
            model: usedModel,
        }).catch(() => null);
    } catch (error) {
        console.error('Error handling chat message:', error);
    }
});

function chunkString(str, size) {
    const numChunks = Math.ceil(str.length / size);
    const chunks = new Array(numChunks);
    for (let i = 0, o = 0; i < numChunks; ++i, o += size) {
        chunks[i] = str.substr(o, size);
    }
    return chunks;
}

client.login(DISCORD_TOKEN);
