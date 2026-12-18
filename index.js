import { Client, GatewayIntentBits, ActivityType, PermissionFlagsBits, Events } from 'discord.js';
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
    getLiveServerStatusBlock,
    getGuildAllowedChannels,
    setGuildAllowedChannel,
} from './liveStatus.js';
import { generateFaqReply } from './faqEngine.js';

// Load environment variables
dotenv.config();

const DISCORD_TOKEN = process.env.DISCORD_TOKEN;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const ENABLE_GEMINI = String(process.env.ENABLE_GEMINI || '').toLowerCase() === 'true';
const SYSTEM_INSTRUCTION_FILE = process.env.SYSTEM_INSTRUCTION_FILE || './systemInstruction.md';

if (!DISCORD_TOKEN) {
    console.error('CRITICAL ERROR: DISCORD_TOKEN is not defined in the environment variables.');
    process.exit(1);
}

// Load optional Gemini fallback ONLY if explicitly enabled and key is set
let geminiModel = null;
if (ENABLE_GEMINI && GEMINI_API_KEY) {
    try {
        const { GoogleGenerativeAI } = await import('@google/generative-ai');
        let resolvedPath = path.resolve(SYSTEM_INSTRUCTION_FILE);
        if (!fs.existsSync(resolvedPath) && fs.existsSync(path.resolve('./systemInstruction.md'))) {
            resolvedPath = path.resolve('./systemInstruction.md');
        }
        const systemInstruction = fs.existsSync(resolvedPath) ? fs.readFileSync(resolvedPath, 'utf8') : '';
        const genAI = new GoogleGenerativeAI(GEMINI_API_KEY);
        geminiModel = genAI.getGenerativeModel({
            model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
            systemInstruction,
        });
        console.log('Optional Gemini fallback enabled.');
    } catch (err) {
        console.warn('Optional Gemini fallback unavailable, continuing in Zero-API-Key FAQ mode:', err.message);
    }
} else {
    console.log('Running in Zero-API-Key Local FAQ Mode (100% free, no external AI key required).');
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

    if (!isEnable && !isDisable && !isList) return false;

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
            session = { lastTopic: null, history: [], lastActive: now };
            chatSessions.set(sessionId, session);
        } else {
            session.lastActive = now;
        }

        const liveStatus = await getLiveServerStatusData(message.guild).catch(() => ({
            minQty: 50,
            buyModeKey: 'gateway',
            buyModeLabel: 'Online Payment + CDM',
            buyPrice: null,
            sellPrice: null,
        }));

        const faqResult = generateFaqReply({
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

        // Optional Gemini fallback ONLY when local FAQ didn't match AND ENABLE_GEMINI=true with a valid key
        if (!faqResult.matched && geminiModel) {
            try {
                await message.channel.sendTyping();
                const liveBlock = message.guild ? await getLiveServerStatusBlock(message.guild).catch(() => '') : '';
                const replyContext = referencedMsg?.content
                    ? `[Replying to ${referencedMsg.author.username}: "${referencedMsg.content.slice(0, 300)}"]\n`
                    : '';
                const prompt = `${liveBlock ? `${liveBlock}\n` : ''}${replyContext}[User: ${message.author.username} (ID: ${message.author.id})]: ${promptText}`;

                const chat = geminiModel.startChat({
                    history: session.history,
                    generationConfig: { maxOutputTokens: 300, temperature: 0.15 },
                });
                const result = await chat.sendMessage(prompt);
                const aiText = result.response.text().trim();
                if (aiText) {
                    finalReplyText = aiText;
                    session.history = await chat.getHistory();
                }
            } catch (aiErr) {
                console.warn('Optional Gemini fallback skipped:', aiErr.message);
            }
        }

        if (faqResult.nextTopic) {
            session.lastTopic = faqResult.nextTopic;
        }
        session.lastActive = Date.now();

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
