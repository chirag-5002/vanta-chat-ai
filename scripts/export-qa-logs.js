/**
 * Monthly Q&A Export Script for Vanta AI.
 * Usage:
 *   DATABASE_URL="postgres://..." node vanta-chat-ai/scripts/export-qa-logs.js [YYYY-MM] [guildId]
 */

import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { fetchMonthVantaLogs, getCurrentIstYearMonth } from '../qaLogger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const vantaChatDir = path.resolve(__dirname, '..');
const rootDir = path.resolve(vantaChatDir, '..');

dotenv.config({ path: path.join(vantaChatDir, '.env') });
dotenv.config({ path: path.join(rootDir, '.env') });

const yearMonth = process.argv[2] && /^\d{4}-\d{2}$/.test(process.argv[2])
    ? process.argv[2]
    : getCurrentIstYearMonth();
const guildId = process.argv[3] || null;

if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is not set. Pass DATABASE_URL="..." before the command.');
    process.exit(1);
}

const { rows, source } = await fetchMonthVantaLogs(guildId, yearMonth, 5000);

const engineCounts = {};
const needsReview = [];

for (const r of rows) {
    engineCounts[r.engine] = (engineCounts[r.engine] || 0) + 1;
    const isWeak =
        r.engine === 'faq-fallback' ||
        /i don't have exact details|not sure about that/i.test(r.reply || '');
    if (isWeak) {
        needsReview.push(r);
    }
}

const formatItem = (r, idx) => {
    const ts = r.created_at ? new Date(r.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'N/A';
    const ch = r.channel_name ? `#${r.channel_name}` : r.channel_id;
    const user = r.user_tag || r.user_id;
    const eng = r.model ? `${r.engine} (${r.model})` : r.engine;
    return [
        `### ${idx + 1}. [${ts} IST] ${ch} — ${user} \`[${eng}]\``,
        `**Q:** ${String(r.question || '').replace(/\r?\n/g, ' ')}`,
        `**A:** ${String(r.reply || '').replace(/\r?\n/g, '\n> ')}`,
        '',
    ].join('\n');
};

const statsLines = Object.entries(engineCounts).map(([k, v]) => `- \`${k}\`: ${v}`);
const report = [
    `# Vanta Monthly Q&A Review — ${yearMonth}`,
    `Generated: ${new Date().toISOString()} | Source: ${source} | Total Q&As: ${rows.length}`,
    '',
    '## Summary by Engine',
    ...(statsLines.length ? statsLines : ['- No questions logged for this month yet.']),
    '',
    `## Flagged / Weak / Unmatched Replies (${needsReview.length})`,
    ...(needsReview.length ? needsReview.map(formatItem) : ['_None flagged!_']),
    '',
    `## All Questions & Replies (${rows.length})`,
    ...(rows.length ? rows.map(formatItem) : ['_No logs found._']),
].join('\n');

const outPath = path.join(vantaChatDir, `ICN_QA_REVIEW_${yearMonth}.md`);
fs.writeFileSync(outPath, report, 'utf8');
console.log(`Saved ${rows.length} Q&As (${needsReview.length} flagged) -> ${outPath}`);
process.exit(0);
