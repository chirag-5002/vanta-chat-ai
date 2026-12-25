/**
 * Persistent Q&A Logger for Vanta AI.
 * Saves every user question and Vanta's reply in PostgreSQL (`vanta_chat_logs` table)
 * plus an in-memory ring buffer so staff can review & refine answers anytime.
 */

import { getPgPool } from './liveStatus.js';

const MAX_MEMORY_LOGS = 500;
const memoryLogs = [];
let logsTableReady = false;

async function ensureLogsTable(pool) {
    if (!pool) return false;
    if (logsTableReady) return true;

    try {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS vanta_chat_logs (
                id SERIAL PRIMARY KEY,
                guild_id TEXT NOT NULL,
                channel_id TEXT NOT NULL,
                channel_name TEXT,
                user_id TEXT NOT NULL,
                user_tag TEXT,
                question TEXT NOT NULL,
                reply TEXT NOT NULL,
                engine TEXT NOT NULL,
                model TEXT,
                created_at TIMESTAMPTZ DEFAULT NOW()
            )
        `);
        await pool.query(`
            CREATE INDEX IF NOT EXISTS idx_vanta_chat_logs_guild_time
            ON vanta_chat_logs (guild_id, created_at DESC)
        `);
        logsTableReady = true;
        return true;
    } catch (err) {
        console.warn('[Vanta QA Logger Init Error]', err.message);
        return false;
    }
}

export async function logVantaQA({
    guildId = 'dm',
    channelId,
    channelName = '',
    userId,
    userTag = '',
    question,
    reply,
    engine = 'unknown',
    model = null,
}) {
    const entry = {
        guild_id: String(guildId || 'dm'),
        channel_id: String(channelId || ''),
        channel_name: String(channelName || ''),
        user_id: String(userId || ''),
        user_tag: String(userTag || ''),
        question: String(question || '').slice(0, 2000),
        reply: String(reply || '').slice(0, 4000),
        engine: String(engine || 'unknown'),
        model: model ? String(model) : null,
        created_at: new Date(),
    };

    memoryLogs.push(entry);
    if (memoryLogs.length > MAX_MEMORY_LOGS) {
        memoryLogs.shift();
    }

    const pool = await getPgPool();
    if (!pool || !(await ensureLogsTable(pool))) {
        return { persisted: false };
    }

    try {
        await pool.query(
            `INSERT INTO vanta_chat_logs
                (guild_id, channel_id, channel_name, user_id, user_tag, question, reply, engine, model)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [
                entry.guild_id,
                entry.channel_id,
                entry.channel_name,
                entry.user_id,
                entry.user_tag,
                entry.question,
                entry.reply,
                entry.engine,
                entry.model,
            ]
        );
        return { persisted: true };
    } catch (err) {
        console.warn('[Vanta QA Logger Write Error]', err.message);
        return { persisted: false };
    }
}

export async function fetchRecentVantaLogs(guildId, limit = 100) {
    const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
    const pool = await getPgPool();

    if (pool && (await ensureLogsTable(pool))) {
        try {
            const { rows } = await pool.query(
                `SELECT id, guild_id, channel_id, channel_name, user_id, user_tag, question, reply, engine, model, created_at
                 FROM vanta_chat_logs
                 WHERE guild_id = $1
                 ORDER BY created_at DESC, id DESC
                 LIMIT $2`,
                [String(guildId), safeLimit]
            );
            return { rows, source: 'database' };
        } catch (err) {
            console.warn('[Vanta QA Logger Read Error]', err.message);
        }
    }

    const filtered = memoryLogs
        .filter((r) => r.guild_id === String(guildId))
        .slice(-safeLimit)
        .reverse();
    return { rows: filtered, source: 'memory' };
}

export function getCurrentIstYearMonth() {
    const now = new Date();
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
    }).formatToParts(now);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    return `${y}-${m}`;
}

export async function fetchMonthVantaLogs(guildId, yearMonth = getCurrentIstYearMonth(), limit = 1000) {
    const safeLimit = Math.max(1, Math.min(5000, Number(limit) || 1000));
    const pool = await getPgPool();

    if (pool && (await ensureLogsTable(pool))) {
        try {
            const { rows } = await pool.query(
                `SELECT id, guild_id, channel_id, channel_name, user_id, user_tag, question, reply, engine, model, created_at
                 FROM vanta_chat_logs
                 WHERE ($1::text IS NULL OR guild_id = $1)
                   AND TO_CHAR(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') = $2
                 ORDER BY created_at ASC, id ASC
                 LIMIT $3`,
                [guildId ? String(guildId) : null, String(yearMonth), safeLimit]
            );
            return { rows, source: 'database', yearMonth };
        } catch (err) {
            console.warn('[Vanta QA Logger Month Read Error]', err.message);
        }
    }

    const filtered = memoryLogs
        .filter((r) => {
            if (guildId && r.guild_id !== String(guildId)) return false;
            const d = new Date(r.created_at);
            const parts = new Intl.DateTimeFormat('en-CA', {
                timeZone: 'Asia/Kolkata',
                year: 'numeric',
                month: '2-digit',
            }).formatToParts(d);
            const ym = `${parts.find((p) => p.type === 'year')?.value}-${parts.find((p) => p.type === 'month')?.value}`;
            return ym === String(yearMonth);
        })
        .slice(0, safeLimit);
    return { rows: filtered, source: 'memory', yearMonth };
}

export function formatLogsAsMarkdown(rows, guildName = 'ICN Server', source = 'database') {
    const header = [
        `# Vanta Q&A Logs — ${guildName}`,
        `Exported: ${new Date().toISOString()} | Count: ${rows.length} | Source: ${source}`,
        '',
        '---',
        '',
    ];

    if (!rows.length) {
        return [...header, '_No logged questions found yet._'].join('\n');
    }

    const body = rows.map((row, idx) => {
        const ts = row.created_at ? new Date(row.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'N/A';
        const ch = row.channel_name ? `#${row.channel_name}` : row.channel_id;
        const user = row.user_tag || row.user_id;
        const eng = row.model ? `${row.engine} (${row.model})` : row.engine;
        return [
            `### ${idx + 1}. [${ts} IST] ${ch} — ${user} \`[${eng}]\``,
            `**Q:** ${String(row.question || '').replace(/\r?\n/g, ' ')}`,
            `**A:** ${String(row.reply || '').replace(/\r?\n/g, '\n> ')}`,
            '',
        ].join('\n');
    });

    return [...header, ...body].join('\n');
}
