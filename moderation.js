import { EmbedBuilder, PermissionFlagsBits } from 'discord.js';

const MAX_TIMEOUT_MS = 28 * 24 * 60 * 60 * 1000; // Discord max: 28 days
const DEFAULT_TIMEOUT_MS = 60 * 60 * 1000; // 1 hour default

const DURATION_REGEX = /(\d+(?:\.\d+)?)\s*(w|wk|wks|week|weeks|hafte|d|day|days|din|h|hr|hrs|hour|hours|ghante|ghanta|m|min|mins|minute|minutes|s|sec|secs|second|seconds)\b/gi;

const UNIT_MS = {
    w: 7 * 24 * 60 * 60 * 1000,
    wk: 7 * 24 * 60 * 60 * 1000,
    wks: 7 * 24 * 60 * 60 * 1000,
    week: 7 * 24 * 60 * 60 * 1000,
    weeks: 7 * 24 * 60 * 60 * 1000,
    hafte: 7 * 24 * 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
    day: 24 * 60 * 60 * 1000,
    days: 24 * 60 * 60 * 1000,
    din: 24 * 60 * 60 * 1000,
    h: 60 * 60 * 1000,
    hr: 60 * 60 * 1000,
    hrs: 60 * 60 * 1000,
    hour: 60 * 60 * 1000,
    hours: 60 * 60 * 1000,
    ghante: 60 * 60 * 1000,
    ghanta: 60 * 60 * 1000,
    m: 60 * 1000,
    min: 60 * 1000,
    mins: 60 * 1000,
    minute: 60 * 1000,
    minutes: 60 * 1000,
    s: 1000,
    sec: 1000,
    secs: 1000,
    second: 1000,
    seconds: 1000,
};

function parseCsvEnv(name) {
    const raw = process.env[name] || '';
    return new Set(
        raw.split(',').map((s) => s.trim()).filter(Boolean)
    );
}

/**
 * Formats milliseconds into a readable string like "2 hours" or "3 days".
 */
export function formatDuration(ms) {
    const totalSec = Math.round(ms / 1000);
    const days = Math.floor(totalSec / 86400);
    const hours = Math.floor((totalSec % 86400) / 3600);
    const minutes = Math.floor((totalSec % 3600) / 60);
    const seconds = totalSec % 60;

    const parts = [];
    if (days) parts.push(`${days} day${days > 1 ? 's' : ''}`);
    if (hours) parts.push(`${hours} hour${hours > 1 ? 's' : ''}`);
    if (minutes) parts.push(`${minutes} minute${minutes > 1 ? 's' : ''}`);
    if (seconds && parts.length === 0) parts.push(`${seconds} second${seconds > 1 ? 's' : ''}`);
    return parts.join(' ') || '0 seconds';
}

/**
 * Parses timeout duration expressions like "2h", "3 days", "30m", "1d 12h".
 */
export function parseTimeoutDuration(text) {
    if (!text) return { ms: null, matchedTokens: [] };

    let totalMs = 0;
    const matchedTokens = [];
    DURATION_REGEX.lastIndex = 0;

    let match;
    while ((match = DURATION_REGEX.exec(text)) !== null) {
        const value = parseFloat(match[1]);
        const unit = match[2].toLowerCase();
        const factor = UNIT_MS[unit];
        if (!isNaN(value) && value > 0 && factor) {
            totalMs += Math.round(value * factor);
            matchedTokens.push(match[0]);
        }
    }

    return {
        ms: totalMs > 0 ? totalMs : null,
        matchedTokens,
    };
}

/**
 * Detects whether text contains an explicit moderation action intent.
 */
export function detectModerationAction(cleanText) {
    if (!cleanText) return null;
    const lower = cleanText.toLowerCase();

    if (/\b(untimeout|unmute)\b/i.test(lower) || /\b(remove|hatao|hatana|clear)\s+(timeout|mute)\b/i.test(lower) || /\b(timeout|mute)\s+(hatao|remove)\b/i.test(lower)) {
        return 'untimeout';
    }
    if (/\bunban\b/i.test(lower)) {
        return 'unban';
    }
    if (/\b(timeout|mute)\b/i.test(lower)) {
        return 'timeout';
    }
    if (/\b(ban|bann)\b/i.test(lower)) {
        return 'ban';
    }
    if (/\b(kick)\b/i.test(lower) || /\bremove\s+from\s+server\b/i.test(lower)) {
        return 'kick';
    }
    return null;
}

function isLikelyQuestion(cleanText) {
    const lower = cleanText.toLowerCase();
    return cleanText.includes('?') ||
        /^(what|how|why|when|where|can|kya|kitne|kitna|kaise|kab|kyu|kyun)\b/i.test(lower) ||
        /\b(rule|rules|policy|kya hota|kitne din)\b/i.test(lower);
}

export function getBotRoleIds(message, client) {
    if (!message?.guild || !client?.user) return [];
    const botUsername = (client.user.username || 'vanta').toLowerCase();
    const me = message.guild.members?.me;
    return Array.from(message.mentions?.roles?.values?.() || [])
        .filter((role) =>
            (role.managed && me?.roles?.cache?.has?.(role.id)) ||
            role.name?.toLowerCase() === botUsername ||
            role.name?.toLowerCase() === 'vanta'
        )
        .map((role) => role.id);
}

export function isBotDirectlyMentioned(message, client) {
    if (!message || !client?.user) return false;
    if (message.mentions?.has?.(client.user.id, { ignoreEveryone: true, ignoreRoles: true })) {
        return true;
    }
    return getBotRoleIds(message, client).length > 0;
}

export function stripBotMentionsAndPrefix(content, message, client) {
    const botId = client.user.id;
    const rawName = (client.user.username || 'vanta').trim();
    const escapedName = rawName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let cleaned = String(content || '').replace(new RegExp(`<@!?${botId}>`, 'g'), '');

    for (const roleId of getBotRoleIds(message, client)) {
        cleaned = cleaned.replace(new RegExp(`<@&${roleId}>`, 'g'), '');
    }

    return cleaned
        .trim()
        .replace(new RegExp(`^(?:vanta|${escapedName})[,:\\s]+`, 'i'), '')
        .trim();
}

export function isBotAddressedForMod(message, client) {
    if (!message?.guild || !client?.user) return false;
    if (isBotDirectlyMentioned(message, client)) {
        return true;
    }
    const rawName = (client.user.username || 'vanta').trim();
    const escapedName = rawName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const prefixRegex = new RegExp(`^(?:vanta|${escapedName})[,:\\s]+`, 'i');
    return prefixRegex.test((message.content || '').trim());
}

/**
 * Parses target user, action, duration, and reason from a Discord message.
 */
export async function parseModerationRequest(message, client) {
    const botId = client.user.id;
    const withoutBotMention = stripBotMentionsAndPrefix(message.content, message, client);

    const action = detectModerationAction(withoutBotMention);
    if (!action) {
        return null;
    }

    // Resolve target user: explicit @mention (other than bot) -> raw ID -> replied-to author
    let targetUserId = null;
    const mentionedUser = message.mentions.users.find((u) => u.id !== botId);
    if (mentionedUser) {
        targetUserId = mentionedUser.id;
    } else {
        const idMatch = withoutBotMention.match(/\b(\d{17,20})\b/);
        if (idMatch && idMatch[1] !== botId) {
            targetUserId = idMatch[1];
        } else if (message.reference?.messageId) {
            const refMsg = await message.fetchReference().catch(() => null);
            if (refMsg?.author && refMsg.author.id !== botId) {
                targetUserId = refMsg.author.id;
            }
        }
    }

    // Avoid hijacking FAQ questions like "@Vanta ban rules kya hain?"
    if (!targetUserId && isLikelyQuestion(withoutBotMention)) {
        return null;
    }

    // Strip mentions & raw IDs before parsing duration & reason
    let remainder = withoutBotMention
        .replace(/<@!?\d+>/g, ' ')
        .replace(/\b\d{17,20}\b/g, ' ')
        .trim();

    let durationMs = null;
    if (action === 'timeout') {
        const parsedDur = parseTimeoutDuration(remainder);
        if (parsedDur.ms !== null) {
            durationMs = parsedDur.ms;
            for (const tok of parsedDur.matchedTokens) {
                remainder = remainder.replace(tok, ' ');
            }
        } else {
            durationMs = DEFAULT_TIMEOUT_MS;
        }
    }

    const reason = remainder
        .replace(/\b(untimeout|unmute|timeout|mute|unban|ban|bann|kick)\b/gi, ' ')
        .replace(/\b(remove from server|from server|this user|the user|user|isko|use|usko|ko|ke liye|for|reason|and remove|remove|kar|kr|karo|krdo|kr de|kar de|do|de|pls|please|bhai)\b/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim() || null;

    return {
        action,
        targetUserId,
        durationMs,
        reason,
        usedDefaultDuration: action === 'timeout' && parseTimeoutDuration(withoutBotMention.replace(/<@!?\d+>/g, ' ')).ms === null,
    };
}

function checkModeratorAuthority(member, guild, action) {
    if (!member || !guild) return false;
    if (guild.ownerId === member.id) return true;

    const adminIds = parseCsvEnv('ADMIN_USER_IDS');
    if (adminIds.has(member.id)) return true;

    const modRoleIds = parseCsvEnv('MOD_ROLE_IDS');
    if (modRoleIds.size > 0 && member.roles?.cache?.some((r) => modRoleIds.has(r.id))) {
        return true;
    }

    const perms = member.permissions;
    if (!perms) return false;
    if (perms.has(PermissionFlagsBits.Administrator) || perms.has(PermissionFlagsBits.ManageGuild)) {
        return true;
    }

    if (action === 'ban' || action === 'unban') return perms.has(PermissionFlagsBits.BanMembers);
    if (action === 'kick') return perms.has(PermissionFlagsBits.KickMembers);
    if (action === 'timeout' || action === 'untimeout') return perms.has(PermissionFlagsBits.ModerateMembers);
    return false;
}

function getRequiredBotPermission(action) {
    if (action === 'ban' || action === 'unban') {
        return { flag: PermissionFlagsBits.BanMembers, label: 'Ban Members' };
    }
    if (action === 'kick') {
        return { flag: PermissionFlagsBits.KickMembers, label: 'Kick Members' };
    }
    return { flag: PermissionFlagsBits.ModerateMembers, label: 'Timeout Members (Moderate Members)' };
}

/**
 * Handles natural-language moderation commands when @Vanta is tagged by an Admin/Mod.
 * Returns true if the message was handled as a moderation command, false to fall back to AI chat.
 */
export async function handleModerationCommand(message, client) {
    if (!isBotAddressedForMod(message, client)) {
        return false;
    }

    const parsed = await parseModerationRequest(message, client);
    if (!parsed) {
        return false;
    }

    const { action, targetUserId, durationMs, reason, usedDefaultDuration } = parsed;

    // Authorization check (must be Server Owner, Admin, Mod, or whitelisted)
    if (!checkModeratorAuthority(message.member, message.guild, action)) {
        await safeReply(message, {
            content: `❌ <@${message.author.id}>, you do not have permission to use **${action}** commands.`,
            allowedMentions: { parse: [], repliedUser: true },
        });
        return true;
    }

    if (!targetUserId) {
        await safeReply(message, {
            content: `⚠️ <@${message.author.id}>, please \`@mention\` the target user, provide their User ID, or reply to their message (e.g., \`@${client.user.username} timeout @user 2h spam\`).`,
            allowedMentions: { parse: [], repliedUser: true },
        });
        return true;
    }

    if (targetUserId === message.author.id) {
        await safeReply(message, {
            content: `❌ <@${message.author.id}>, you cannot **${action}** yourself.`,
            allowedMentions: { parse: [], repliedUser: true },
        });
        return true;
    }

    if (targetUserId === message.guild.ownerId) {
        await safeReply(message, {
            content: `❌ Cannot **${action}** the Server Owner.`,
            allowedMentions: { parse: [], repliedUser: true },
        });
        return true;
    }

    if (action === 'timeout' && (durationMs < 1000 || durationMs > MAX_TIMEOUT_MS)) {
        await safeReply(message, {
            content: `❌ Timeout duration must be between **1 second** and **28 days** (Discord limit).`,
            allowedMentions: { parse: [], repliedUser: true },
        });
        return true;
    }

    const botMember = message.guild.members.me || await message.guild.members.fetchMe().catch(() => null);
    const reqPerm = getRequiredBotPermission(action);
    if (!botMember || !botMember.permissions.has(reqPerm.flag)) {
        await safeReply(message, {
            content: `❌ I do not have the **${reqPerm.label}** permission in this server to run **${action}**.`,
            allowedMentions: { parse: [], repliedUser: true },
        });
        return true;
    }

    const targetMember = await message.guild.members.fetch(targetUserId).catch(() => null);

    if (action !== 'ban' && action !== 'unban' && !targetMember) {
        await safeReply(message, {
            content: `❌ User \`${targetUserId}\` is not currently in this server.`,
            allowedMentions: { parse: [], repliedUser: true },
        });
        return true;
    }

    // Role hierarchy validation when target is in server
    if (targetMember) {
        if (message.guild.ownerId !== message.author.id) {
            const modPos = message.member?.roles?.highest?.position ?? 0;
            const targetPos = targetMember.roles?.highest?.position ?? 0;
            if (modPos <= targetPos) {
                await safeReply(message, {
                    content: `❌ You cannot **${action}** **${targetMember.user.tag}** because their highest role is equal to or above yours.`,
                    allowedMentions: { parse: [], repliedUser: true },
                });
                return true;
            }
        }

        const botPos = botMember.roles?.highest?.position ?? 0;
        const targetPos = targetMember.roles?.highest?.position ?? 0;
        if (botPos <= targetPos) {
            await safeReply(message, {
                content: `❌ I cannot **${action}** **${targetMember.user.tag}** — please move my bot role above **${targetMember.roles.highest.name}** in **Server Settings → Roles**.`,
                allowedMentions: { parse: [], repliedUser: true },
            });
            return true;
        }
    }

    const auditReason = reason
        ? `ICN Staff Action by ${message.author.tag} (${message.author.id}): ${reason}`
        : `ICN Staff Action by ${message.author.tag} (${message.author.id})`;

    try {
        let targetLabel = targetMember ? `${targetMember.user.tag} (<@${targetUserId}>)` : `<@${targetUserId}> (\`${targetUserId}\`)`;
        let actionTitle = '';
        let actionColor = '#2ECC71';
        let extraLine = '';
        let summaryLine = '';

        if (action === 'timeout') {
            await targetMember.timeout(durationMs, auditReason);
            actionTitle = '⏳ Timeout Applied';
            actionColor = '#F39C12';
            const durationText = formatDuration(durationMs);
            extraLine = `\n> **Duration:** \`${durationText}\`${usedDefaultDuration ? ' *(default)*' : ''}`;
            summaryLine = `⏳ **Timed out:** ${targetLabel} for **${durationText}**.`;
        } else if (action === 'untimeout') {
            await targetMember.timeout(null, auditReason);
            actionTitle = '✅ Timeout Cleared';
            actionColor = '#2ECC71';
            summaryLine = `✅ **Timeout cleared:** ${targetLabel} can chat again.`;
        } else if (action === 'kick') {
            await targetMember.kick(auditReason);
            actionTitle = '👢 Member Kicked';
            actionColor = '#E67E22';
            summaryLine = `👢 **Kicked:** ${targetLabel} has been removed from the server.`;
        } else if (action === 'ban') {
            const targetUser = targetMember?.user || await client.users.fetch(targetUserId).catch(() => null);
            if (targetUser) {
                targetLabel = `${targetUser.tag} (<@${targetUserId}>)`;
            }
            await message.guild.members.ban(targetUserId, { reason: auditReason });
            actionTitle = '🔨 Member Banned';
            actionColor = '#E74C3C';
            summaryLine = `🔨 **Banned:** ${targetLabel} has been banned from the server.`;
        } else if (action === 'unban') {
            await message.guild.members.unban(targetUserId, auditReason);
            actionTitle = '🔓 Member Unbanned';
            actionColor = '#2ECC71';
            summaryLine = `🔓 **Unbanned:** ${targetLabel} is now allowed back.`;
        }

        const reasonLine = reason ? `\n> **Reason:** ${reason}` : '';

        const embed = new EmbedBuilder()
            .setTitle(actionTitle)
            .setColor(actionColor)
            .setDescription(
                `> **Member:** ${targetLabel}` +
                extraLine +
                reasonLine +
                `\n> **Actioned By:** <@${message.author.id}>`
            )
            .setFooter({ text: 'ICN Moderation • Instant Staff Action' })
            .setTimestamp();

        await safeReply(message, {
            content: summaryLine,
            embeds: [embed],
            allowedMentions: { parse: [], repliedUser: true },
        });
    } catch (err) {
        await safeReply(message, {
            content: `❌ Failed to execute **${action}**: ${err.message}`,
            allowedMentions: { parse: [], repliedUser: true },
        });
    }

    return true;
}

/**
 * Safely reply to a Discord message, falling back to channel.send when Discord
 * blocks message replies (e.g. missing Read Message History permission).
 */
export async function safeReply(message, payload) {
    try {
        return await message.reply(payload);
    } catch (err) {
        const msg = String(err?.message || '');
        const lower = msg.toLowerCase();
        const shouldFallback = Boolean(message?.channel?.send) && (
            lower.includes('read message history') ||
            lower.includes('cannot reply') ||
            err?.code === 50013 ||
            err?.code === 50001 ||
            err?.code === 50035 ||
            err?.code === 10008
        );

        if (shouldFallback) {
            try {
                const fallbackPayload = typeof payload === 'string'
                    ? { content: payload }
                    : { ...payload };

                if (fallbackPayload.allowedMentions) {
                    const { repliedUser, ...restMentions } = fallbackPayload.allowedMentions;
                    fallbackPayload.allowedMentions = restMentions;
                }
                delete fallbackPayload.reply;
                delete fallbackPayload.failIfNotExists;

                return await message.channel.send(fallbackPayload);
            } catch (fallbackErr) {
                console.error(
                    `[Vanta Reply Error] #${message.channel?.name || message.channelId} (fallback send failed):`,
                    fallbackErr.message
                );
                return null;
            }
        }

        console.error(`[Vanta Reply Error] #${message.channel?.name || message.channelId}:`, msg);
        return null;
    }
}
