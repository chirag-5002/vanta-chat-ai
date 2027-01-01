const CACHE_TTL_MS = 60 * 1000; // 1 minute live cache
const statusCache = new Map();
const channelConfigCache = new Map();

let pgPool = null;
let pgUnavailable = false;

export async function getPgPool() {
    if (pgUnavailable || !process.env.DATABASE_URL) return null;
    if (pgPool) return pgPool;

    try {
        const pgMod = await import('pg');
        const pg = pgMod.default || pgMod;
        const connStr = process.env.DATABASE_URL;
        const useSsl = !/localhost|127\.0\.0\.1/i.test(connStr);
        pgPool = new pg.Pool({
            connectionString: connStr,
            ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
            max: 2,
        });
        return pgPool;
    } catch {
        pgUnavailable = true;
        return null;
    }
}

async function readTempValue(key) {
    const pool = await getPgPool();
    if (!pool) return null;

    try {
        const { rows } = await pool.query(
            'SELECT value FROM temp_data WHERE key = $1 AND (expires_at IS NULL OR expires_at > NOW()) LIMIT 1',
            [key]
        );
        if (!rows || rows.length === 0) return null;
        const rawVal = rows[0].value;
        return typeof rawVal === 'string' ? JSON.parse(rawVal) : rawVal;
    } catch (err) {
        console.warn('[Vanta DB Read Error]', key, err.message);
        return null;
    }
}

async function writeTempValue(key, value) {
    const pool = await getPgPool();
    if (!pool) return false;

    try {
        await pool.query(
            `INSERT INTO temp_data (key, value, expires_at)
             VALUES ($1, $2::jsonb, NULL)
             ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, expires_at = NULL`,
            [key, JSON.stringify(value)]
        );
        return true;
    } catch (err) {
        console.warn('[Vanta DB Write Error]', key, err.message);
        return false;
    }
}

async function readP2PConfigFromDb(guildId) {
    if (!guildId) return null;
    return await readTempValue(`guild:${guildId}:p2p:config`);
}

export async function getGuildAllowedChannels(guildId) {
    if (!guildId) return [];
    const cached = channelConfigCache.get(guildId);
    if (cached && (Date.now() - cached.timestamp < CACHE_TTL_MS)) {
        return cached.channels;
    }
    const stored = await readTempValue(`guild:${guildId}:vanta:allowed_channels`);
    const channels = Array.isArray(stored) ? stored.filter((id) => typeof id === 'string' && id.length > 0) : [];
    channelConfigCache.set(guildId, { channels, timestamp: Date.now() });
    return channels;
}

export async function setGuildAllowedChannel(guildId, channelId, enabled) {
    if (!guildId || !channelId) return { channels: [], persisted: false };
    const current = await getGuildAllowedChannels(guildId);
    const set = new Set(current);
    if (enabled) {
        set.add(channelId);
    } else {
        set.delete(channelId);
    }
    const updated = Array.from(set);
    channelConfigCache.set(guildId, { channels: updated, timestamp: Date.now() });
    const persisted = await writeTempValue(`guild:${guildId}:vanta:allowed_channels`, updated);
    return { channels: updated, persisted };
}

export function extractPricesFromEmbed(embed) {
    if (!embed) return { buyPrice: null, sellPrice: null };
    const fields = embed.fields || [];
    let buyPrice = null;
    let sellPrice = null;

    for (const field of fields) {
        const name = (field.name || '').toLowerCase();
        const match = String(field.value || '').match(/([\d,.]+)/);
        const parsed = match ? parseFloat(match[1].replace(/,/g, '')) : NaN;
        if (isNaN(parsed) || parsed <= 0) continue;

        if (name.includes('buy')) buyPrice = parsed;
        if (name.includes('sell')) sellPrice = parsed;
    }

    return { buyPrice, sellPrice };
}

const CHANNEL_LOOKUP_ALIASES = {
    'support': ['support', 'support-ticket', 'support-tickets', 'support-desk', 'support-portal'],
    'usdt-p2p-announcements': ['usdt-p2p-announcements', 'p2p-announcements', 'announcements', 'announcement'],
    'announcements': ['announcements', 'announcement', 'updates', 'news'],
    'announcement': ['announcement', 'announcements', 'updates', 'news'],
    'looking-to-buy': ['looking-to-buy', 'buy-sell'],
    'looking-to-sell': ['looking-to-sell', 'buy-sell'],
    'report-a-user': ['report-a-user'],
    'usdt-price': ['usdt-price'],
    'kyc-verification': ['kyc-verification', 'verify-yourself'],
    'completed-transactions': ['completed-transactions'],
    'transaction-snaps': ['transaction-snaps'],
    'feedback-comment': ['feedback-comment'],
    'gws-vouches': ['gws-vouches', 'vouches'],
    'transactions-certificate': ['transactions-certificate', 'transaction-certificate'],
    'p2p-rules': ['p2p-rules'],
    'rules': ['rules'],
};

function normalizeChannelName(name = '') {
    return String(name)
        .toLowerCase()
        .replace(/^[^a-z0-9]+/, '')
        .replace(/^[・\s-]+/, '')
        .trim();
}

const EXCLUDED_CHANNEL_LOOKUP_RE = /\b(log|logs|logging|archive|staff|mod|admin)\b/i;

function isExcludedChannelLookup(key, clean) {
    if (EXCLUDED_CHANNEL_LOOKUP_RE.test(clean)) return true;
    // Never mistake an open per-user ticket channel (e.g. support-john, ticket-123) for the portal channel
    if (key === 'support' && /^support-(?!(ticket|tickets|desk|portal|help|center|channel)\b)/i.test(clean)) {
        return true;
    }
    if (/^(ticket|buy|sell|kyc)-[a-z0-9]/i.test(clean) && clean !== 'kyc-verification') {
        return true;
    }
    return false;
}

export function resolveGuildChannelMentions(channelsCollection, overrides = {}) {
    const result = {};
    if (!channelsCollection) return result;

    const textChannels = [];
    for (const ch of channelsCollection.values()) {
        if (ch && ch.id && (ch.isTextBased?.() || ch.type === 0 || ch.type === 5)) {
            textChannels.push({ id: ch.id, clean: normalizeChannelName(ch.name) });
        }
    }

    for (const [key, aliases] of Object.entries(CHANNEL_LOOKUP_ALIASES)) {
        if (overrides[key]) {
            result[key] = `<#${overrides[key]}>`;
            continue;
        }

        const eligibleChannels = textChannels.filter((c) => !isExcludedChannelLookup(key, c.clean));
        let matched = null;
        for (const alias of aliases) {
            matched = eligibleChannels.find((c) => c.clean === alias);
            if (matched) break;
        }
        if (!matched) {
            for (const alias of aliases) {
                matched = eligibleChannels.find((c) => c.clean.startsWith(alias));
                if (matched) break;
            }
        }
        if (!matched) {
            for (const alias of aliases) {
                matched = eligibleChannels.find((c) => c.clean.includes(alias));
                if (matched) break;
            }
        }

        if (matched) {
            result[key] = `<#${matched.id}>`;
        }
    }

    return result;
}

async function readLatestPriceFromChannel(guild, priceChannelId = null) {
    if (!guild?.channels) return { buyPrice: null, sellPrice: null, channels: null };

    try {
        const channels = guild.channels.cache.size > 0
            ? guild.channels.cache
            : await guild.channels.fetch().catch(() => null);
        if (!channels) return { buyPrice: null, sellPrice: null, channels: null };

        const priceChannel = (priceChannelId ? channels.get(priceChannelId) : null) ||
            channels.find((c) => c && c.isTextBased?.() && (
                c.name.toLowerCase().includes('usdt-price') || c.name.toLowerCase() === 'price'
            ));

        if (!priceChannel) return { buyPrice: null, sellPrice: null, channels };

        const messages = await priceChannel.messages.fetch({ limit: 10 }).catch(() => null);
        if (!messages) return { buyPrice: null, sellPrice: null, channels };

        for (const msg of messages.values()) {
            if (!msg.author?.bot || !msg.embeds?.length) continue;
            for (const emb of msg.embeds) {
                if (emb.title && emb.title.toLowerCase().includes('price')) {
                    const parsed = extractPricesFromEmbed(emb);
                    if (parsed.buyPrice || parsed.sellPrice) {
                        return { ...parsed, channels };
                    }
                }
            }
        }
        return { buyPrice: null, sellPrice: null, channels };
    } catch {
        // Ignore channel read failures
    }

    return { buyPrice: null, sellPrice: null, channels: null };
}

function getNightSessionInfo() {
    const kolkataNow = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
    const hour = kolkataNow.getHours();
    if (hour >= 23) {
        const y = kolkataNow.getFullYear();
        const m = String(kolkataNow.getMonth() + 1).padStart(2, '0');
        const d = String(kolkataNow.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }
    if (hour < 9) {
        const yesterday = new Date(kolkataNow.getTime() - 24 * 60 * 60 * 1000);
        const y = yesterday.getFullYear();
        const m = String(yesterday.getMonth() + 1).padStart(2, '0');
        const d = String(yesterday.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }
    return null;
}

/**
 * Fetches structured live ICN P2P configuration and prices.
 */
export async function getLiveServerStatusData(guild) {
    if (!guild) {
        return {
            minQty: 50,
            buyModeKey: 'gateway',
            buyModeLabel: 'Online Payment + CDM',
            buyPrice: null,
            sellPrice: null,
            isNightPaused: false,
            serviceStatus: 'Open (9:00 AM - 11:00 PM IST)',
        };
    }

    const cached = statusCache.get(guild.id);
    if (cached && (Date.now() - cached.timestamp < CACHE_TTL_MS)) {
        return cached.data;
    }

    const dbConfig = await readP2PConfigFromDb(guild.id);
    const channelPrices = await readLatestPriceFromChannel(guild, dbConfig?.priceChannelId || null);
    const channelMentions = resolveGuildChannelMentions(channelPrices.channels || guild.channels?.cache, {
        'usdt-price': dbConfig?.priceChannelId || null,
    });

    const minQty = dbConfig?.minTradeAmount !== undefined ? dbConfig.minTradeAmount : 50;
    const buyModeKey = dbConfig?.buyPaymentMode === 'upi' ? 'upi' : 'gateway';
    const buyModeLabel = buyModeKey === 'upi' ? 'UPI + CDM' : 'Online Payment + CDM';
    const buyPrice = channelPrices.buyPrice || dbConfig?.lastBuyPrice || null;
    const sellPrice = channelPrices.sellPrice || dbConfig?.lastSellPrice || null;

    const nightSession = getNightSessionInfo();
    const isNightPaused = Boolean(nightSession && dbConfig?.nightSessionOverride !== nightSession);

    let serviceStatus = 'Open (9:00 AM - 11:00 PM IST)';
    if (dbConfig?.disabled) {
        serviceStatus = 'Temporarily Offline (Global)';
    } else if (dbConfig?.buyDisabled && dbConfig?.sellDisabled) {
        serviceStatus = 'Temporarily Offline (Buy & Sell paused)';
    } else if (dbConfig?.buyDisabled) {
        serviceStatus = 'Buy Paused | Sell Open';
    } else if (dbConfig?.sellDisabled) {
        serviceStatus = 'Buy Open | Sell Paused';
    } else if (isNightPaused) {
        serviceStatus = 'Night Pause Active (11:00 PM - 9:00 AM IST)';
    }

    const data = {
        minQty,
        buyModeKey,
        buyModeLabel,
        buyPrice,
        sellPrice,
        isNightPaused,
        disabled: Boolean(dbConfig?.disabled),
        buyDisabled: Boolean(dbConfig?.buyDisabled),
        sellDisabled: Boolean(dbConfig?.sellDisabled),
        serviceStatus,
        channelMentions,
    };

    statusCache.set(guild.id, { data, timestamp: Date.now() });
    return data;
}

export function formatLiveServerStatusBlock(d) {
    const channelEntries = Object.entries(d?.channelMentions || {});
    const channelBlock = channelEntries.length > 0
        ? [
            '[CLICKABLE_CHANNELS] (ALWAYS use ONLY the <#id> token once — NEVER put it in backticks or write #name (<#id>) twice)',
            ...channelEntries.map(([slug, token]) => `- #${slug} -> ${token}`),
            '[/CLICKABLE_CHANNELS]',
        ].join('\n')
        : '';

    const buyModeDetail = d.buyModeKey === 'upi'
        ? 'UPI + CDM ONLY (Max 260 USDT/day UPI limit; Online Payment gateway is OFF today)'
        : 'Online Payment + CDM ONLY (Direct UPI for buying is OFF today — NEVER mention UPI as a buy option)';

    return [
        '[LIVE_SERVER_STATUS]',
        `- Minimum Quantity: ${d.minQty} USDT`,
        `- Active Buy Mode Today: ${buyModeDetail}`,
        `- Live Buy Price: ${d.buyPrice ? `₹${d.buyPrice}` : 'Check #usdt-price'}`,
        `- Live Sell Price: ${d.sellPrice ? `₹${d.sellPrice}` : 'Check #usdt-price'}`,
        `- Service Status: ${d.serviceStatus}`,
        '[/LIVE_SERVER_STATUS]',
        channelBlock,
    ].filter(Boolean).join('\n');
}

export async function getLiveServerStatusBlock(guild, preloadedData = null) {
    const d = preloadedData || await getLiveServerStatusData(guild);
    return formatLiveServerStatusBlock(d);
}
