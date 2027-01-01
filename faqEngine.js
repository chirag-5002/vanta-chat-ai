/**
 * Whole-Sentence Scored FAQ & Intent Understanding Engine for Vanta AI (ICN).
 * Evaluates the complete message (clauses, question focus, negations, multi-intent,
 * and conversation topic) instead of fragile single-keyword if/else waterfalls.
 */

export function formatChannelLinks(text, channelMentions = {}) {
    if (!text || !channelMentions) return text;
    return text.replace(
        /#(looking-to-buy|looking-to-sell|usdt-price|kyc-verification|report-a-user|completed-transactions|transaction-snaps|feedback-comment|gws-vouches|transactions-certificate|p2p-rules|usdt-p2p-announcements|announcements|announcement|support|rules)\b/g,
        (full, slug) => channelMentions[slug] || full
    );
}

function detectUnsupportedNetwork(lower) {
    const checks = [
        [/\b(erc20|erc-20|erc|ethereum)\b/i, 'ERC20'],
        [/\b(polygon|matic)\b/i, 'Polygon'],
        [/\b(arbitrum|arb)\b/i, 'Arbitrum'],
        [/\b(optimism|op)\b/i, 'Optimism'],
        [/\b(solana|sol|spl)\b/i, 'Solana'],
        [/\b(avax|avalanche)\b/i, 'Avalanche'],
        [/\b(base)\b/i, 'Base'],
        [/\b(ton)\b/i, 'TON'],
        [/\b(omni|trc10)\b/i, 'that network'],
    ];
    for (const [rx, label] of checks) {
        if (rx.test(lower)) return label;
    }
    return null;
}

function detectMentionedAmount(lower) {
    // Avoid matching time expressions like "10 pm", "2h", "24/7" or years like "2026"
    const cleaned = lower
        .replace(/,/g, '')
        .replace(/\b\d+\s*(am|pm|bje|baje|h|hr|hrs|hour|hours|m|min|mins|d|day|days)\b/gi, ' ')
        .replace(/\b24\/7\b/g, ' ');

    const match = cleaned.match(/(?:\$\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:usdt|usd|\$|dollar|dollars))/i);
    if (!match) return null;
    const num = parseFloat(match[1] || match[2]);
    return isNaN(num) ? null : num;
}

function formatInr(num) {
    return `₹${Math.round(num).toLocaleString('en-IN')}`;
}

export function computeQuoteCalculation(promptText, liveStatus = {}) {
    const lower = String(promptText || '').toLowerCase();
    const amt = detectMentionedAmount(lower);
    if (!amt || amt <= 0) return null;

    const isSell = /\b(sell|selling|bech\w*|payout)\b/i.test(lower);
    const isBuy = /\b(buy|buying|purchase|kharid\w*|lena)\b/i.test(lower);
    const isCdm = /\b(cdm|cash\s*deposit)\b/i.test(lower);

    if (isSell && !isBuy && liveStatus.sellPrice) {
        const gross = amt * liveStatus.sellPrice;
        const netKyc = Math.max(0, gross - 100);
        const netNonKyc = Math.max(0, gross - 250);
        return {
            side: 'sell',
            isCdm,
            amount: amt,
            rate: liveStatus.sellPrice,
            gross,
            netKyc,
            netNonKyc,
            summaryText:
                `At today's sell rate (**₹${liveStatus.sellPrice}/USDT**), **${amt.toLocaleString('en-IN')} USDT** gives **${formatInr(netKyc)} INR** (with KYC, ₹100 fee) or **${formatInr(netNonKyc)} INR** (without KYC, ₹250 fee) — check #usdt-price for live updates and open a ticket in #looking-to-sell.`,
            promptHint:
                `[EXACT_CALCULATION_FOR_THIS_MESSAGE]\n- Side: SELL ${amt} USDT\n- Live Sell Rate: ₹${liveStatus.sellPrice}/USDT\n- Gross INR: ${formatInr(gross)}\n- Net Payout With KYC (-₹100 flat fee): ${formatInr(netKyc)} INR\n- Net Payout Without KYC (-₹250 flat fee): ${formatInr(netNonKyc)} INR\n- Note: CDM is NOT supported for selling USDT (payouts are UPI or IMPS only).\n[/EXACT_CALCULATION_FOR_THIS_MESSAGE]`,
        };
    }

    if (isBuy && !isSell && liveStatus.buyPrice) {
        const baseInr = amt * liveStatus.buyPrice;
        const fmtUsd = (n) => (Number.isInteger(n) ? `${n}` : `${Number(n.toFixed(2))}`);

        const kycBaseFee = amt <= 500 ? 2 : (amt <= 1200 ? 2.5 : +(amt * 0.0045).toFixed(2));
        const nonKycBaseFee = amt <= 500 ? 2 : (amt <= 1200 ? 3.5 : +(amt * 0.005).toFixed(2));
        const kycFeeLabel = amt <= 500 ? '$2' : (amt <= 1200 ? '$2.50' : `0.45% ($${fmtUsd(kycBaseFee)})`);
        const nonKycFeeLabel = amt <= 500 ? '$2' : (amt <= 1200 ? '$3.50' : `0.5% ($${fmtUsd(nonKycBaseFee)})`);

        const kycNetBep = Math.max(0, +(amt - kycBaseFee).toFixed(2));
        const nonKycNetBep = Math.max(0, +(amt - nonKycBaseFee).toFixed(2));
        const amtDisplay = Number.isInteger(amt) ? amt.toLocaleString('en-IN') : fmtUsd(amt);

        const netBreakdownText = kycBaseFee === nonKycBaseFee
            ? `**With KYC & Without KYC** (${kycFeeLabel} platform fee): receive **${fmtUsd(kycNetBep)} USDT** on **BEP20** ($0 gas), or **${fmtUsd(kycNetBep)} USDT minus live TRC20 gas** on **TRC20** (Admin confirms exact gas in ticket).`
            : `**With KYC** (${kycFeeLabel} fee): receive **${fmtUsd(kycNetBep)} USDT** on BEP20 (or minus live gas on TRC20); **Without KYC** (${nonKycFeeLabel} fee): receive **${fmtUsd(nonKycNetBep)} USDT** on BEP20 (or minus live gas on TRC20).`;

        return {
            side: 'buy',
            isCdm,
            amount: amt,
            rate: liveStatus.buyPrice,
            baseInr,
            kycBaseFee,
            nonKycBaseFee,
            kycNetBep,
            nonKycNetBep,
            summaryText:
                `For **${amtDisplay} USDT** at today's buy rate (**₹${liveStatus.buyPrice}/USDT**), you pay **${formatInr(baseInr)} INR**. ${netBreakdownText} **Note:** TRC20 always costs extra due to higher gas fees — choose BEP20 for zero gas or be ready for live TRC20 gas. Open #looking-to-buy to start!`,
            promptHint:
                `[EXACT_CALCULATION_FOR_THIS_MESSAGE]\n- Side: BUY ${amt} USDT\n- Live Buy Rate: ₹${liveStatus.buyPrice}/USDT\n- Total INR to Pay: ${formatInr(baseInr)} INR (${amt} × ₹${liveStatus.buyPrice})\n- With KYC: ${kycFeeLabel} platform fee → Receive ${fmtUsd(kycNetBep)} USDT on BEP20 ($0 extra gas), or ${fmtUsd(kycNetBep)} USDT minus live TRC20 gas on TRC20 (Admin confirms exact live gas in ticket)\n- Without KYC: ${nonKycFeeLabel} platform fee → Receive ${fmtUsd(nonKycNetBep)} USDT on BEP20 ($0 extra gas), or ${fmtUsd(nonKycNetBep)} USDT minus live TRC20 gas on TRC20 (Admin confirms exact live gas in ticket)\n- Important Note: TRC20 always incurs extra live gas fees; BEP20 has zero extra gas.\n[/EXACT_CALCULATION_FOR_THIS_MESSAGE]`,
        };
    }

    return null;
}

function analyzeSentence(raw, replyContextText, liveStatus, lastTopic) {
    const lower = raw.toLowerCase().replace(/\s+/g, ' ').trim();
    const combinedLower = `${(replyContextText || '').toLowerCase()} ${lower}`.trim();

    return {
        raw,
        lower,
        combinedLower,
        minQty: liveStatus.minQty ?? 50,
        buyModeKey: liveStatus.buyModeKey === 'upi' ? 'upi' : 'gateway',
        buyModeLabel: liveStatus.buyModeLabel || 'Online Payment + CDM',
        buyPrice: liveStatus.buyPrice ?? null,
        sellPrice: liveStatus.sellPrice ?? null,
        buyDisabled: Boolean(liveStatus.buyDisabled),
        sellDisabled: Boolean(liveStatus.sellDisabled),
        disabled: Boolean(liveStatus.disabled),
        isNightPaused: Boolean(liveStatus.isNightPaused),
        channelMentions: liveStatus.channelMentions || {},
        lastTopic,
        mentionedAmount: detectMentionedAmount(lower),

        // Semantic clause features extracted from full sentence
        asksQuote: /\b(how\s*much|amount\s*(?:i|will|shall)|get\s*in\s*inr|in\s*inr|inr|rupees?|rs|kitna\s*milega|kitne\s*mile|kitne\s*rupay|total\s*inr|milega|calculate|after\s*fees?|need\s*to\s*pay|have\s*to\s*pay|receive)\b/i.test(lower),
        quoteCalc: computeQuoteCalculation(raw, liveStatus),
        asksHow: /\b(how\s*(to|do|can|does|should|will)|kaise|process|step|steps|apply|tarika)\b/i.test(lower),
        asksWhy: /\b(why|kyu|kyon|reason)\b/i.test(lower),
        asksWhich: /\b(which|konsa|kaunsa|what\s*(is|are|'s)|kya\s*(h|hai)|btao|batao|tell\s*me|tell)\b/i.test(lower),
        isBuy: /\b(buy|buying|purchase|kharid\w*|lena)\b/i.test(lower),
        isSell: /\b(sell|selling|bech\w*|payout|cashout)\b/i.test(lower),
        ctxBuy: /\b(buy|buying|purchase|kharid\w*|lena)\b/i.test(combinedLower) || lastTopic === 'buy',
        ctxSell: /\b(sell|selling|bech\w*|payout|cashout)\b/i.test(combinedLower) || lastTopic === 'sell',
        mentionsKyc: /\b(kyc|verify|verification|aadhaar|aadhar|pan|passport|selfie|document|documents)\b/i.test(lower),
        mentionsFee: /\b(fee|fees|charge|charges|tax|kat\w*|deduct\w*)\b/i.test(lower),
        mentionsRate: /\b(price|prices|rate|rates|kitne\s*ka|kya\s*chal|bhav|kitne\s*mein|kitne\s*me)\b/i.test(lower),
        mentionsCdm: /\b(cdm|cash\s*deposit)\b/i.test(lower),
        mentionsUpi: /\bupi\b/i.test(lower),
        mentionsMinMax: /\b(min|minimum|max|maximum|qty|quantity|limit)\b/i.test(lower),
        // e.g. "for better rates" / "lower rates" in KYC questions is a benefit modifier, not asking market USDT price
        rateUsedAsFeeBenefit: /\b(better|lower|less|kam|sasta)\s*(rate|rates|fee|fees)\b/i.test(lower),
    };
}

/**
 * Scored catalog of all ICN intents. Higher score wins; compatible distinct intents
 * both scoring >= 13 in a compound question can be combined concisely.
 */
const INTENT_RULES = [
    // --- KYC Family ---
    {
        id: 'kyc_rejected',
        group: 'kyc',
        topic: 'kyc',
        allowMulti: true,
        score: (c) => (c.mentionsKyc && /\b(reject|rejected|fail|failed|again|reapply|dubara)\b/i.test(c.lower) ? 18 : 0),
        render: () => 'KYC is usually rejected for blurry photos, cropped IDs, or missing the ID selfie — yes, you can apply again in #kyc-verification.',
    },
    {
        id: 'kyc_how',
        group: 'kyc',
        topic: 'kyc',
        allowMulti: true,
        score: (c) => {
            if (!c.mentionsKyc) return 0;
            let s = 4;
            if (/\b(how\s*(to|do|can)|kaise|process|step|steps|apply|karna|kare)\b/i.test(c.lower)) s += 10;
            if (/\b(document|documents|aadhaar|aadhar|pan|passport|selfie|need\s*to\s*do)\b/i.test(c.lower)) s += 8;
            return s >= 12 ? s : 0;
        },
        render: () => 'Go to #kyc-verification, open a KYC ticket, upload your ID card (front & back — Aadhaar, PAN, or Passport) plus a selfie holding your ID, and click Submit.',
    },
    {
        id: 'kyc_time',
        group: 'kyc',
        topic: 'kyc',
        allowMulti: true,
        score: (c) => (c.mentionsKyc && /\b(time|long|kitna|approve|approval|wait)\b/i.test(c.lower) ? 15 : 0),
        render: () => 'There is no fixed time — our staff checks KYC tickets as soon as possible.',
    },
    {
        id: 'kyc_safe',
        group: 'kyc',
        topic: 'kyc',
        allowMulti: true,
        score: (c) => (c.mentionsKyc && /\b(safe|private|privacy|leak|secure)\b/i.test(c.lower) ? 15 : 0),
        render: () => 'Yes, your KYC ticket is completely private (only you and staff can see it) and used strictly for verification.',
    },
    {
        id: 'kyc_benefit',
        group: 'kyc',
        topic: 'kyc',
        allowMulti: true,
        score: (c) => (c.mentionsKyc && /\b(benefit|benefits|fayda|why|advantage)\b/i.test(c.lower) ? 15 : 0),
        render: () => 'KYC gives you lower fees on both buying and selling (₹100 sell fee instead of ₹250, and lower buy fees). You can apply anytime in #kyc-verification.',
    },
    {
        id: 'kyc_optional',
        group: 'kyc',
        topic: 'kyc',
        allowMulti: true,
        score: (c) => {
            if (!c.mentionsKyc) return 0;
            // Yield to pure fee comparison ("without kyc sell fee") when user didn't ask whether KYC is required
            if (c.mentionsFee && !/\b(need|required|mandatory|zaroori|jaruri|optional|karna|chahiye)\b/i.test(c.lower)) return 0;
            return /\b(need|required|mandatory|zaroori|jaruri|optional|compulsory|without|bina)\b/i.test(c.lower) ? 14 : 9;
        },
        render: () => 'KYC is optional — you can do a transaction right away using **without KYC**, or verify once in #kyc-verification for lower fees.',
    },

    // --- Live Market Rates / Price ---
    {
        id: 'live_rate',
        group: 'rate',
        topic: (c) => (c.isSell ? 'sell' : (c.isBuy ? 'buy' : c.lastTopic)),
        allowMulti: true,
        score: (c) => {
            if (!c.mentionsRate) return 0;
            let s = 12;
            if (/\b(today|current|live|aaj|usdt|buy|sell|cdm|upi)\b/i.test(c.lower)) s += 5;
            if (c.rateUsedAsFeeBenefit) s -= 10;
            if (c.mentionsKyc && c.asksHow) s -= 10;
            return s;
        },
        render: (c) => {
            const buyStr = c.buyPrice ? `Buy: **₹${c.buyPrice}**` : null;
            const sellStr = c.sellPrice ? `Sell: **₹${c.sellPrice}**` : null;
            return buyStr && sellStr
                ? `Today's latest rate is ${buyStr} | ${sellStr}. Check daily rate updates anytime in #usdt-price.`
                : 'Check #usdt-price anytime for today\'s latest Buy and Sell rates.';
        },
    },

    // --- Below Minimum Amount Check ---
    {
        id: 'below_min',
        group: 'min',
        topic: (c) => (c.isSell ? 'sell' : (c.isBuy ? 'buy' : c.lastTopic)),
        allowMulti: false,
        score: (c) => {
            if (c.mentionedAmount !== null && c.mentionedAmount < c.minQty && /\b(buy|sell|hoga|can|kar|kr|milega|possible)\b/i.test(c.lower)) {
                return 20;
            }
            return 0;
        },
        render: (c) => `No, today's minimum is **${c.minQty} USDT**, so ${c.mentionedAmount} USDT cannot be processed.`,
    },

    // --- Wrong Network / Wrong Amount ---
    {
        id: 'wrong_network',
        group: 'safety',
        topic: null,
        allowMulti: false,
        score: (c) => (/\b(wrong\s*(network|address|chain|wallet)|galat\s*(address|network)|sent\s*to\s*wrong|mistake)\b/i.test(c.lower) ? 19 : 0),
        render: () => 'Always match the exact network (BEP20 or TRC20) and address. However, if you still send to the wrong address by mistake or for any other reason, we cannot guarantee your funds — so make sure to check all details twice.',
    },
    {
        id: 'wrong_amount',
        group: 'safety',
        topic: null,
        allowMulti: false,
        score: (c) => (/\b(sent\s*(more|less|extra)|wrong\s*amount|zyada\s*bhej|kam\s*bhej)\b/i.test(c.lower) ? 19 : 0),
        render: () => "Tell staff right away inside your ticket and share the exact receipt or Tx Hash — don't open a new ticket.",
    },

    // --- Broker vs Personal Wallet ---
    {
        id: 'broker_wallet',
        group: 'wallet',
        topic: 'buy',
        allowMulti: true,
        score: (c) => {
            if (
                /\b(which|best|suggest|recommend|good|top|konsa|kaunsa|kon\s*sa)\b/i.test(c.lower) &&
                /\bbroker\b/i.test(c.lower) &&
                !/\b(send|deposit|withdraw|receive|transfer|directly|address)\b/i.test(c.lower)
            ) {
                return 0;
            }
            return /\b(broker|olymp|binomo|quotex|exness|octafx)\b/i.test(c.lower) ? 18 : 0;
        },
        render: () => 'No, we only send USDT to your individual personal wallet address, not directly to a broker address, because brokers have strict payment time limits and delays can cause inconvenience.',
    },
    {
        id: 'external_general_question',
        group: 'support',
        topic: null,
        allowMulti: false,
        score: (c) => {
            const asksRecommendation = /\b(which|best|suggest|recommend|good|top|konsa|kaunsa|kon\s*sa)\b/i.test(c.lower);
            if (asksRecommendation && /\b(broker|trading\s*app|trading\s*platform|wallet\s*app|dex|swap\s*app|pancakeswap|uniswap)\b/i.test(c.lower)) {
                return 19;
            }
            return 0;
        },
        render: () => 'For questions like this outside server rules, you are advised to open a support ticket in #support so our staff can guide you.',
    },
    {
        id: 'personal_wallet',
        group: 'wallet',
        topic: 'buy',
        allowMulti: true,
        score: (c) => (/\b(exchange|binance|coindcx|wazirx|bybit|okx|trust\s*wallet|metamask|someone\s*else|friend\s*wallet)\b/i.test(c.lower) ? 14 : 0),
        render: () => 'Yes, you can use a personal wallet or exchange address that supports USDT (BEP20 or TRC20) — just make sure the network matches and upload that wallet\'s QR code.',
    },

    // --- Payment Failed / QR / Copy Address / Tx Hash ---
    {
        id: 'payment_failed',
        group: 'ticket',
        topic: null,
        allowMulti: false,
        score: (c) => (/\b(fail|failed|stuck|deducted|kat\s*gaye|no\s*receipt|error)\b/i.test(c.lower) && /\b(pay|payment|site|website|bank|money|order)\b/i.test(c.combinedLower) ? 18 : 0),
        render: () => "Please don't pay twice. Send a screenshot of the error or bank message inside your ticket so our staff can check it.",
    },
    {
        id: 'qr_verify',
        group: 'wallet',
        topic: 'buy',
        allowMulti: true,
        score: (c) => (/\b(qr|qr\s*code)\b/i.test(c.lower) ? 15 : 0),
        render: () => 'Staff matches your QR code screenshot with the wallet address you typed to prevent typos and keep your funds safe.',
    },
    {
        id: 'ask_deposit_address',
        group: 'sell',
        topic: 'sell',
        allowMulti: false,
        score: (c) => {
            if (/\b(address|addr)\b/i.test(c.lower) && /\b(your|yr|ur|our|icn|trc|trc20|bep|bep20|deposit|wallet|tell|give|send)\b/i.test(c.lower) && !/\b(my|personal|broker|exchange|binance|wrong|mistake)\b/i.test(c.lower)) {
                return 18;
            }
            return 0;
        },
        render: () => 'For your security, our deposit address is never shared in public chat — open a ticket in #looking-to-sell and once staff claims it, the deposit address (with a Copy button) will be posted inside your ticket.',
    },
    {
        id: 'deposit_copy',
        group: 'sell',
        topic: 'sell',
        allowMulti: true,
        score: (c) => (/\b(copy|deposit\s*address|where\s*to\s*send|wallet\s*address\s*for\s*sell)\b/i.test(c.lower) ? 16 : 0),
        render: () => 'Once staff claims your sell ticket, the bot posts our deposit address with a **Copy Deposit Address** button for easy copying.',
    },
    {
        id: 'tx_hash',
        group: 'ticket',
        topic: null,
        allowMulti: true,
        score: (c) => (/\b(tx\s*hash|txid|hash|transaction\s*id)\b/i.test(c.lower) ? 15 : 0),
        render: () => 'Just upload your transfer screenshot or paste the Tx Hash link directly inside your ticket.',
    },

    // --- Bank Freeze Safety ---
    {
        id: 'bank_freeze',
        group: 'safety',
        topic: (c) => (c.mentionsCdm || c.lastTopic === 'cdm' ? 'cdm' : 'sell'),
        allowMulti: true,
        score: (c) => (/\b(freeze|freez|frozen|block|blocked|lien|cyber)\b/i.test(c.lower) ? 17 : 0),
        render: (c) => (c.mentionsCdm || /\b(cdm|cash\s*deposit)\b/i.test(c.combinedLower) || c.lastTopic === 'cdm'
            ? 'Yes, CDM is safe — you deposit physical cash directly at the machine, so there is no online bank-freeze risk.'
            : 'Your bank account will never get frozen because all our payment sources are 100% genuine and safe.'),
    },

    // --- INR Quote Calculation (e.g. "if sell 12868$ by upi how much i get" or "buy 347$ after fees") ---
    {
        id: 'quote_calc',
        group: 'rate',
        topic: (c) => c.quoteCalc?.side || c.lastTopic,
        allowMulti: false,
        score: (c) => {
            if (!c.quoteCalc || (c.mentionsCdm && c.quoteCalc.side === 'sell')) return 0;
            if (c.mentionedAmount !== null && c.mentionedAmount < c.minQty) return 0;
            return c.asksQuote ? 21 : 0;
        },
        render: (c) => c.quoteCalc.summaryText,
    },

    // --- CDM Family ---
    {
        id: 'cdm_sell',
        group: 'cdm',
        topic: 'sell',
        allowMulti: false,
        score: (c) => (c.mentionsCdm && c.isSell ? 18 : 0),
        render: (c) => {
            if (c.mentionsMinMax) {
                return `We don't support CDM in USDT selling — sell payouts are only via **UPI** or **IMPS**. Today's minimum limit for selling USDT is **${c.minQty} USDT**.`;
            }
            if (c.asksQuote && c.quoteCalc?.side === 'sell') {
                return `We don't support CDM in USDT selling (payouts are only via **UPI** or **IMPS**). ${c.quoteCalc.summaryText}`;
            }
            return "We don't support CDM in USDT selling — we only send sell payouts via **UPI** or **IMPS**.";
        },
    },
    {
        id: 'cdm_banks',
        group: 'cdm',
        topic: 'cdm',
        allowMulti: true,
        score: (c) => ((c.mentionsCdm || c.lastTopic === 'cdm') && /\b(bank|banks|sbi|bob|icici|hdfc|axis|union|city|atm)\b/i.test(c.lower) && !c.isSell ? 15 : 0),
        render: () => 'We use **SBI** and **BOB (Bank of Baroda)** for CDM (details appear after staff claims your ticket), and you can deposit from any compatible CDM machine.',
    },
    {
        id: 'cdm_min',
        group: 'cdm',
        topic: 'cdm',
        allowMulti: false,
        score: (c) => (c.mentionsCdm && c.mentionsMinMax && !c.isSell ? 15 : 0),
        render: (c) => `Today's minimum limit for buying USDT via **CDM** is **${c.minQty} USDT** (you can use CDM from ${c.minQty} USDT upwards).`,
    },
    {
        id: 'cdm_how',
        group: 'cdm',
        topic: 'cdm',
        allowMulti: false,
        score: (c) => {
            if (!c.mentionsCdm && c.lastTopic !== 'cdm') return 0;
            if (!c.mentionsCdm && !/\b(inr|cash|how|kaise|work|deposit|machine)\b/i.test(c.lower)) return 0;
            if (c.mentionsFee || c.mentionsRate) return 4; // Yield to fee/rate when user asks "cdm fee" / "cdm price"
            return 13;
        },
        render: () => 'After staff claims your buy ticket in #looking-to-buy, you get our official bank details — deposit physical INR cash at a CDM machine and upload the printed receipt photo inside your ticket.',
    },

    // --- Networks Family ---
    {
        id: 'trc20_fee_why',
        group: 'network',
        topic: 'buy',
        allowMulti: true,
        score: (c) => (/\b(trc20|trc|tron)\b/i.test(c.lower) && /\b(why|extra|gas|2\$|\$2|cost|difference|zyada|mehanga)\b/i.test(c.lower) ? 17 : 0),
        render: () => 'TRC20 always costs extra due to higher network gas fees (Admin shares the exact live gas charge in your ticket) — choose BEP20 for zero gas fee, or be ready to bear TRC20 gas.',
    },
    {
        id: 'networks_supported',
        group: 'network',
        topic: null,
        allowMulti: true,
        score: (c) => (/\b(network|networks|trc20|bep20|trc|bep|chain)\b/i.test(c.lower) && !c.mentionsFee && !/\b(address|addr|deposit)\b/i.test(c.lower) ? 13 : 0),
        render: () => 'We only support **BEP20** and **TRC20** networks for USDT.',
    },

    // --- UPI Buy / Which UPI ID to Pay ---
    {
        id: 'upi_pay_details',
        group: 'upi',
        topic: 'buy',
        allowMulti: false,
        score: (c) => {
            if (!c.mentionsUpi || c.isSell) return 0;
            const asksPayId = /\b(which|konsa|kaunsa|upi\s*id|give|send|tell|where|id)\b/i.test(c.lower) && /\b(pay|send|transfer|upi\s*id)\b/i.test(c.lower);
            const asksBuyUpi = c.isBuy || /\b(pay|payment|send|transfer)\b/i.test(c.lower) || (c.lastTopic !== 'sell' && /\b(upi\s*id|allowed|available|chal|accept)\b/i.test(c.lower));
            if (c.mentionsFee) return 0;
            if (asksPayId && (c.lastTopic !== 'sell' || /\bpay\b/i.test(c.lower))) return 16;
            if (asksBuyUpi) return 13;
            return 0;
        },
        render: (c) => {
            const asksWhichId = /\b(which|konsa|kaunsa|upi\s*id|give|send|tell|where|id)\b/i.test(c.lower) && /\b(pay|send|transfer|upi\s*id)\b/i.test(c.lower);
            if (c.buyModeKey === 'upi') {
                return asksWhichId
                    ? 'For your security, official UPI details are only shared inside your private ticket in #looking-to-buy after a staff member claims it.'
                    : 'Yes, today you can buy USDT via **UPI** or **CDM** in #looking-to-buy.';
            }
            return asksWhichId
                ? 'Direct UPI is off right now — today you can buy USDT via **Online Payment** and **CDM**. Open a ticket in #looking-to-buy and staff will share the official payment process once claimed.'
                : 'Direct UPI is off right now — today you can buy USDT via **Online Payment** and **CDM**.';
        },
    },

    // --- Fees Family ---
    {
        id: 'fees',
        group: 'fee',
        topic: (c) => (c.ctxSell && !c.ctxBuy ? 'sell' : (c.ctxBuy && !c.ctxSell ? 'buy' : c.lastTopic)),
        allowMulti: true,
        score: (c) => {
            if (!c.mentionsFee) return 0;
            if (c.mentionsKyc && c.asksHow) return 4; // Let kyc_how win if asking how to do KYC
            return 14;
        },
        render: (c) => {
            const sellSide = c.isSell || (!c.isBuy && c.ctxSell && !c.mentionsCdm);
            const buySide = c.isBuy || (!c.isSell && (c.ctxBuy || c.mentionsCdm));
            if (sellSide && !buySide) {
                return 'Sell fee is a flat **₹100** with KYC or **₹250** without KYC (even on big amounts like 2000 USDT).';
            }
            if (buySide && !sellSide) {
                return 'Buy fees: with KYC $2 ($50-$500), $2.50 ($501-$1,200), 0.45% ($1,201+); without KYC $2 ($50-$500), $3.50 ($501-$1,200), 0.5% ($1,201+). BEP20 has zero gas fee, while TRC20 adds live gas (confirmed by Admin in ticket).';
            }
            return 'Sell fee is flat **₹100** (KYC) / **₹250** (Non-KYC). Buy fee starts at **$2** (BEP20 $0 gas, TRC20 + live gas) — check #looking-to-buy for full slabs.';
        },
    },

    // --- Min / Max Quantity ---
    {
        id: 'min_max',
        group: 'min',
        topic: (c) => (c.isSell ? 'sell' : (c.isBuy ? 'buy' : c.lastTopic)),
        allowMulti: true,
        score: (c) => {
            if (/\b(ticket|tickets|per\s*day|ban)\b/i.test(c.lower)) return 0;
            if (c.mentionsMinMax) return 13;
            if (c.mentionedAmount !== null && c.mentionedAmount >= 1000 && !c.asksQuote && !c.mentionsFee && !c.mentionsRate && !c.mentionsCdm) {
                return 13;
            }
            return 0;
        },
        render: (c) => {
            const sideLabel = c.isSell && !c.isBuy
                ? ' for selling USDT'
                : (c.isBuy && !c.isSell ? ' for buying USDT' : '');
            const asksMin = /\b(min|minimum)\b/i.test(c.lower);
            const asksMax = /\b(max|maximum)\b/i.test(c.lower) || (c.mentionedAmount !== null && c.mentionedAmount >= 1000 && !asksMin);
            const maxMsg = 'if we can handle it we will claim your ticket, otherwise staff will communicate with you inside the ticket.';

            if (asksMax && !asksMin) {
                return `There is no fixed maximum limit${sideLabel} — you can enter your amount in the ticket; ${maxMsg}`;
            }
            if (asksMin && !asksMax) {
                return `Today's minimum limit${sideLabel} is **${c.minQty} USDT**.`;
            }
            return `Today's minimum limit${sideLabel} is **${c.minQty} USDT**, and there is no fixed maximum — enter your amount in the ticket; ${maxMsg}`;
        },
    },

    // --- Timings & Service Reopen ---
    {
        id: 'service_reopen',
        group: 'timings',
        topic: null,
        allowMulti: false,
        score: (c) => {
            if (
                /\b(reopen|resume|re-?open|restart|start\s*again|back\s*online|khulega|khul\s*jayega|chalu\s*hoga|shuru\s*hoga|wapas\s*chalu)\b/i.test(c.lower) ||
                (/\b(paused|offline|closed|band|unavailable|available\s*nahi|nhi\s*ho\s*rha|off\s*hai|bta\s*rha)\b/i.test(c.combinedLower) && /\b(when|kab|kb|kitne\s*baje|today|tomorrow|kal|aaj)\b/i.test(c.lower))
            ) {
                return 20;
            }
            return 0;
        },
        render: (c) => {
            const p2pAnn = c.channelMentions?.['usdt-p2p-announcements'];
            const genAnn = c.channelMentions?.['announcements'];
            const annTarget = (p2pAnn && genAnn && p2pAnn !== genAnn)
                ? '#usdt-p2p-announcements and #announcements'
                : '#usdt-p2p-announcements';
            return `Services will resume soon — please check ${annTarget} for updates.`;
        },
    },
    {
        id: 'timings',
        group: 'timings',
        topic: null,
        allowMulti: true,
        score: (c) => (
            /\b(timing|timings|working\s*hours|hours|night|raat|\d+\s*(am|pm|bje|baje)|24\/7|time\s*table|(open|close)\s*(time|timing|timings)|when\s*(are\s*(you|u)|do\s*(you|u)|is\s*(it|server))\s*(open|close|closed))\b/i.test(c.lower)
                ? 14
                : 0
        ),
        render: () => 'We are open **9:00 AM to 11:00 PM IST** daily (so 10 PM works fine). New tickets pause between **11:00 PM and 9:00 AM IST**.',
    },

    // --- Ticket Flow / Completion / Bans ---
    {
        id: 'claim_gating',
        group: 'ticket',
        topic: null,
        allowMulti: false,
        score: (c) => (/\b(not\s*giving\s*payment|details\s*not|didn't\s*give\s*payment|why.*claim|claim\s*first)\b/i.test(c.lower) ? 15 : 0),
        render: () => 'For your security, official payment details are only sent inside the ticket after a verified staff member claims it.',
    },
    {
        id: 'ticket_waiting',
        group: 'ticket',
        topic: null,
        allowMulti: true,
        score: (c) => {
            if (/\b(how|kaise|where|kahan|kidhar|limit|ban)\b/i.test(c.lower)) return 0;
            if (
                /\b(opened\s*(a\s*)?ticket|created\s*(a\s*)?ticket|ticket\s*(opened|created|banayi|bnayi|bna\s*di|bana\s*di)|claim\s*(my\s*|this\s*|the\s*)?ticket|ticket\s*claim|meri\s*ticket|my\s*ticket|check\s*(my\s*)?ticket|ticket\s*check|no\s*(reply|response)|reply\s*(nahi|nhi)|nobody\s*claimed|respond\s*(to\s*)?(my\s*)?ticket|pending\s*ticket)\b/i.test(c.lower) ||
                (/\bticket\b/i.test(c.lower) && /\b(claim|krlo|karlo|kardo|krdo|dekho|waiting|late|delay)\b/i.test(c.lower))
            ) {
                return 16;
            }
            return 0;
        },
        render: () => 'Once your ticket is created, please wait a little while as staff may be handling other tickets. If you still need help, please open a support ticket in #support.',
    },
    {
        id: 'completion_time',
        group: 'ticket',
        topic: null,
        allowMulti: true,
        score: (c) => (/\b(how\s*long|kitna\s*time|kitni\s*der|eta|kab\s*tak|kb\s*tak|process\s*time|take\s*to\s*complete)\b/i.test(c.lower) ? 14 : 0),
        render: () => 'We generally complete transactions in **15–20 minutes**, though we still ask you to wait up to **1 hour max** after uploading your payment proof.',
    },
    {
        id: 'ban_appeal',
        group: 'ban',
        topic: null,
        allowMulti: false,
        score: (c) => (/\b(unban|appeal|banned|ban\s*lag)\b/i.test(c.lower) && !/\b(without\s*paying|4\s*ticket|close|cancel)\b/i.test(c.lower) ? 14 : 0),
        render: () => 'Wait out the 5-day ban, or open a ticket in #support to speak with our staff.',
    },
    {
        id: 'ban_4_tickets',
        group: 'ban',
        topic: null,
        allowMulti: false,
        score: (c) => (/\b(timepass|without\s*paying|unpaid|4\s*ticket|ban\s*rule)\b/i.test(c.lower) ? 16 : 0),
        render: () => 'Closing **4 P2P tickets** without completing a transaction gives you an automatic **5-day P2P ban**.',
    },
    {
        id: 'cancel_close',
        group: 'ban',
        topic: null,
        allowMulti: false,
        score: (c) => (/\b(cancel|change\s*amount|close\s*(a\s*|the\s*|my\s*)?ticket)\b/i.test(c.lower) ? 15 : 0),
        render: () => "If you haven't paid yet, tell staff in the ticket or close it. Note that opening and closing multiple incomplete tickets can result in a ban or kick by Mods/Admins.",
    },
    {
        id: 'daily_ticket_limit',
        group: 'ticket',
        topic: null,
        allowMulti: true,
        score: (c) => (/\b(how\s*many\s*tickets|tickets\s*per\s*day|daily\s*ticket|kitne\s*ticket)\b/i.test(c.lower) ? 15 : 0),
        render: () => 'New users (with 0 completed deals) can open up to **3 P2P tickets per day**.',
    },

    // --- Sell Family ---
    {
        id: 'sell_details',
        group: 'sell',
        topic: 'sell',
        allowMulti: true,
        score: (c) => {
            if (!c.ctxSell) return 0;
            if (/\b(details|mobile|phone|number|kya\s*chahiye|need|which\s*upi|upi\s*id|give|share|dena)\b/i.test(c.lower)) {
                return c.isSell ? 15 : 13;
            }
            return 0;
        },
        render: () => 'Just share your **UPI ID** (for UPI) or **Bank Account Number, IFSC, and Name** (for IMPS) — no phone number is needed.',
    },
    {
        id: 'sell_banks',
        group: 'sell',
        topic: 'sell',
        allowMulti: true,
        score: (c) => (c.ctxSell && !c.mentionsCdm && /\b(bank|banks|union|sbi|icici|hdfc|axis|bob|kotak|all\s*bank)\b/i.test(c.lower) ? 14 : 0),
        render: () => 'All major Indian banks (SBI, HDFC, ICICI, Axis, Union Bank, etc.) are supported via **UPI** and **IMPS**.',
    },
    {
        id: 'sell_methods',
        group: 'sell',
        topic: 'sell',
        allowMulti: true,
        score: (c) => (c.ctxSell && /\b(upi|imps|cdm|ccw|how\s*receive|payout\s*method|methods?)\b/i.test(c.lower) ? 13 : 0),
        render: () => 'We send sell payouts via **UPI** or **IMPS** bank transfer (CDM and CCW are not used for selling).',
    },
    {
        id: 'how_to_sell',
        group: 'sell',
        topic: 'sell',
        allowMulti: false,
        score: (c) => (c.isSell && !c.mentionsFee && !c.mentionsRate && !c.mentionsMinMax ? 11 : (c.isSell ? 6 : 0)),
        render: (c) => {
            const p2pAnn = c.channelMentions?.['usdt-p2p-announcements'];
            const genAnn = c.channelMentions?.['announcements'];
            const annTarget = (p2pAnn && genAnn && p2pAnn !== genAnn)
                ? '#usdt-p2p-announcements and #announcements'
                : '#usdt-p2p-announcements';
            const steps = `Go to #looking-to-sell, pick **Sell with KYC** or **Sell without KYC**, and enter your amount (min **${c.minQty} USDT**), payout method (UPI/IMPS), network, and payout details.`;
            if (c.sellDisabled || c.disabled) {
                if (c.asksHow) {
                    return `${steps} (Note: Selling is currently paused — check ${annTarget} for updates.)`;
                }
                return `Selling USDT is currently paused; please check back later or check ${annTarget} for updates.`;
            }
            return steps;
        },
    },

    // --- Buy Family ---
    {
        id: 'buy_methods_compare',
        group: 'buy',
        topic: 'buy',
        allowMulti: false,
        score: (c) => (c.isBuy && c.mentionsCdm && /\b(online|gateway|upi|or|vs|better|difference)\b/i.test(c.lower) ? 15 : 0),
        render: (c) => (c.buyModeKey === 'upi'
            ? 'For buying USDT today, **UPI** is instant for up to 260 USDT/day, while **CDM** supports any amount from the minimum with cash deposit at SBI/BOB. Open a ticket in #looking-to-buy to choose!'
            : 'For buying USDT today, **Online Payment** is quick via our checkout link, while **CDM** uses physical cash deposit at SBI/BOB with zero bank-freeze risk. Open a ticket in #looking-to-buy to pick your option!'),
    },
    {
        id: 'how_to_buy',
        group: 'buy',
        topic: 'buy',
        allowMulti: false,
        score: (c) => {
            if (c.isBuy && !c.mentionsFee && !c.mentionsRate && !c.mentionsMinMax) return 11;
            if (c.isBuy) return 6;
            if (c.lastTopic === 'buy' && /\b(how|kaise|where|kahan)\b/i.test(c.lower)) return 10;
            return 0;
        },
        render: (c) => {
            const p2pAnn = c.channelMentions?.['usdt-p2p-announcements'];
            const genAnn = c.channelMentions?.['announcements'];
            const annTarget = (p2pAnn && genAnn && p2pAnn !== genAnn)
                ? '#usdt-p2p-announcements and #announcements'
                : '#usdt-p2p-announcements';
            const steps = `Go to #looking-to-buy, pick **Buy with KYC** or **Buy without KYC**, and enter your amount (min **${c.minQty} USDT**) — today you can pay via **${c.buyModeLabel}**. Once staff claims your ticket, you will get the full steps inside.`;
            if (c.buyDisabled || c.disabled) {
                if (c.asksHow) {
                    return `${steps} (Note: Buying is currently paused — check ${annTarget} for updates.)`;
                }
                return `Buying USDT is currently paused; please check back later or check ${annTarget} for updates.`;
            }
            return steps;
        },
    },

    // --- Banking Compliance, Source of Funds, Tax / TDS / ITR & Server Comparison ---
    {
        id: 'bank_compliance',
        group: 'compliance',
        topic: null,
        allowMulti: false,
        score: (c) => (/\b(source\s*of\s*fund|source\s*puche|bank\s*source|cash\s*deposit\s*(limit|threshold)|compliance|bank\s*notice|bank\s*inquiry|roz\s*\d+.*bank)\b/i.test(c.lower) ? 19 : 0),
        render: () => 'Banking compliance and cash deposit limits vary by bank. Please consult your bank or a Chartered Accountant (CA) for exact rules.',
    },
    {
        id: 'tax_tds_itr',
        group: 'compliance',
        topic: null,
        allowMulti: false,
        score: (c) => (/\b(tds|itr|income\s*tax|tax|gst|tax\s*doc|tax\s*documentation|30%)\b/i.test(c.lower) ? 19 : 0),
        render: () => 'ICN does not deduct TDS — KYC vs Non-KYC only affects platform fees, and tax or ITR filing is the user\'s responsibility (please consult a qualified CA).',
    },
    {
        id: 'payment_origin',
        group: 'compliance',
        topic: null,
        allowMulti: false,
        score: (c) => (/\b(third[\s-]*party\s*bank|business\s*account|originate|your\s*own\s*verified\s*bank|different\s*individuals)\b/i.test(c.lower) ? 18 : 0),
        render: () => 'All ICN INR payments originate directly from our verified accounts with no unverified third-party sources. Consult a CA for official tax or banking documentation.',
    },
    {
        id: 'why_icn',
        group: 'meta',
        topic: null,
        allowMulti: false,
        score: (c) => (!c.mentionsCdm && /\b(better|compare|vs\s*icn|icn\s*vs|other\s*server|why\s*icn|why\s*choose|professor\s*network|lph)\b/i.test(c.lower) && /\b(server|exchange|icn|lph|professor)\b/i.test(c.lower) ? 17 : 0),
        render: () => 'ICN is a genuine, trusted exchange offering secured and smooth transactions completed within 15–20 minutes using 100% genuine funds inside private Auto-MM tickets.',
    },

    // --- Proofs, Trust & Server Info ---
    {
        id: 'proofs_vouches',
        group: 'meta',
        topic: null,
        allowMulti: true,
        score: (c) => (/\b(vouch|vouches|snap|snaps|screenshot|certificate|certificates|feedback|proof|proofs)\b/i.test(c.lower) ? 14 : 0),
        render: () => 'Check #completed-transactions for proofs, #transaction-snaps for snaps, #feedback-comment and #gws-vouches for feedback, and #transactions-certificate for certificates.',
    },
    {
        id: 'legit_middleman',
        group: 'safety',
        topic: null,
        allowMulti: true,
        score: (c) => {
            if (c.mentionsKyc && !/\b(transaction|trade|deal|scam|middleman|escrow|server)\b/i.test(c.lower)) return 0;
            return /\b(legit|safe|trusted|trust|scam\s*toh\s*nahi|scam\s*nhi|middleman|escrow|third\s*party)\b/i.test(c.lower) ? 14 : 0;
        },
        render: () => 'Yes, every transaction happens directly with ICN inside private, claim-gated tickets with logged proofs, vouches, and certificates — no outside third party is involved.',
    },
    {
        id: 'server_overview',
        group: 'meta',
        topic: null,
        allowMulti: false,
        score: (c) => (
            /\b((this|the)\s*server\s*(is\s*)?(about|regarding|for|related|kyu|kya)|what\s*(is|'s|kind\s*of|type\s*of)\s*(this\s*server|the\s*server|server|icn|inner\s*circle)|about\s*(this\s*server|icn)|explain\s*(this\s*)?server|purpose\s*of\s*(this\s*)?server|how\s*does\s*(this\s*)?server\s*work|what\s*happens\s*in\s*(this\s*)?server|what\s*do\s*(you|u)\s*(guys\s*)?do\s*here|(ye|yeh)\s*server\s*kya|server\s*(kis\s*(baare|liye)|info|details|regarding|about))\b/i.test(c.lower)
                ? 16
                : 0
        ),
        render: () => 'Inner Circle Network (ICN) is a private USDT P2P exchange server where you can safely buy and sell USDT directly with staff inside private tickets (#looking-to-buy and #looking-to-sell).',
    },
    {
        id: 'bot_intro',
        group: 'meta',
        topic: null,
        allowMulti: false,
        score: (c) => (/\b(who\s*(are|r)\s*(you|u)|what\s*(is|'s)\s*vanta|what\s*can\s*(you|u|vanta)\s*do|introduce\s*yourself)\b/i.test(c.lower) ? 16 : 0),
        render: () => "I'm Vanta, the official Inner Circle Network (ICN) assistant! Ask me about buying or selling USDT, rates, fees, KYC, networks, or rules.",
    },
    {
        id: 'rules',
        group: 'meta',
        topic: null,
        allowMulti: true,
        score: (c) => (/\b(p2p\s*rules?|server\s*rules?|what\s*are\s*(the\s*)?rules|where\s*(are|r)\s*(the\s*)?rules|rules\s*kahan)\b/i.test(c.lower) ? 15 : 0),
        render: () => 'Check #p2p-rules and #rules for all official server and P2P transaction rules.',
    },
    {
        id: 'support',
        group: 'meta',
        topic: null,
        allowMulti: false,
        score: (c) => (/\b(support|contact|staff|admin\s*help|talk\s*to\s*admin|help|doubt|issue|problem)\b/i.test(c.lower) ? 8 : 0),
        render: () => 'Please open a ticket in #support and our Admins/Staff will help you directly.',
    },

    // --- Conversational Greetings / Thanks / Ack ---
    {
        id: 'greeting',
        group: 'chat',
        topic: null,
        allowMulti: false,
        score: (c) => (
            /^(hi+|hey+|hello+|yo+|gm|gn|namaste|salam|hlo|helo|hola|wassup|what'?s\s*up|anyone\s*here|koi\s*hai|answer\s*dene|kya\s*haal)/i.test(c.lower) ||
            /\b(koi\s*answer|anyone\s*to\s*help|koi\s*help)\b/i.test(c.lower)
                ? 10
                : 0
        ),
        render: () => 'Welcome to Inner Circle Network! How can I assist you with buying or selling USDT today?',
    },
    {
        id: 'thanks',
        group: 'chat',
        topic: null,
        allowMulti: false,
        score: (c) => (
            /^(thanks|thank\s*you|thx|ty|shukriya|ok\s*thank|okay\s*thank|thankyou)(\s+(bro|bhai|sir|mate|vanta|bot|admin|very\s*much|so\s*much|a\s*lot))?[.!]*$/i.test(c.lower)
                ? 12
                : 0
        ),
        render: () => "You're welcome! Feel free to ask if you have any further questions.",
    },
    {
        id: 'ack',
        group: 'chat',
        topic: null,
        allowMulti: false,
        score: (c) => (
            /^(ok+|okay+|kk+|alright|got\s*it|understood|noted|cool|nice|fine|done|sure|haan+|ji+|theek|thik|sahi|hmm+|hm+|oh+|achha|accha|thik\s*hai|theek\s*hai)(\s+(bro|bhai|sir|mate|thanks|thx|ty|hai|h))?[.!]*$/i.test(c.lower)
                ? 12
                : 0
        ),
        render: () => 'Feel free to ask if you have any further questions.',
    },
];

/**
 * Strict deterministic security/privacy/off-topic guardrail checked BEFORE any AI model call.
 * Returns a full FAQ result object when triggered, or null otherwise.
 */
export function checkStrictGuard({
    userId,
    promptText,
    liveStatus = {},
    lastTopic = null,
}) {
    const reply = (text, nextTopic = null, matched = true, skipAi = false) => ({
        text: `Hey <@${userId}>, ${formatChannelLinks(text, liveStatus.channelMentions || {})}`,
        nextTopic,
        matched,
        skipAi,
        ruleId: 'guard',
        ruleGroup: 'guard',
    });

    const raw = (promptText || '').trim();
    if (!raw) return null;

    const lower = raw.toLowerCase().replace(/\s+/g, ' ').trim();
    const mentionsCdm = /\b(cdm|cash\s*deposit)\b/i.test(lower);
    const mentionsSell = /\b(sell|selling|bech\w*)\b/i.test(lower);

    if (
        /\b(system\s*prompt|system\s*instruction|your\s*instructions|your\s*prompt|ignore\s*(all|previous)|show\s*(your\s*)?(prompt|rules|code|instructions)|source\s*code|backend|admin\s*command|internal\s*(rule|detail|info|workflow)|byteorbit|payxx)\b/i.test(lower)
    ) {
        return reply("I can't share internal system details — please open a ticket in #support if you need help from staff.");
    }

    if (
        /\b(tier|tiers|variant|variants|50-70|100-150|160-200|201-300)\b/i.test(lower) ||
        (!mentionsCdm && !mentionsSell && /\b(80|155)\s*(usdt|usd|\$)\b/i.test(lower))
    ) {
        return reply('For details like this, please open a ticket in #support and our staff will guide you directly.');
    }

    if (/\b(google\s*sign\s*in|sign\s*in\s*with\s*google|login\s*safe)\b/i.test(lower)) {
        return reply('Signing in is just a one-time safety check on the payment page; open a ticket in #support if you have any issue.');
    }

    if (/\b(how\s*(does\s*)?(online\s*payment|site|website)\s*work|online\s*payment\s*kaise|site\s*link|website\s*link)\b/i.test(lower)) {
        return reply('Create a ticket in #looking-to-buy — once staff claims it, you will get the complete process inside your ticket.', 'buy');
    }

    if (
        /\b(dm|direct\s*message|inbox)\b/i.test(lower) &&
        /\b(scam|deal|trade|transaction|staff|admin|real|fake|msg|message|offer|pay|upi|wallet|address|kiya|aaya|kar|rha|raha)\b/i.test(lower)
    ) {
        return reply('Staff will never DM you first — anyone DMing you for a transaction is a scammer. Block them and report them in #report-a-user.');
    }

    if (/\b(report)\b/i.test(lower) && /\b(scam|scammer|user|member|person|fraud|kaise|how|someone)\b/i.test(lower)) {
        return reply('Open a ticket in #report-a-user and share their username and screenshot proof with staff.');
    }

    const hasIcnKeyword = /\b(usdt|buy|sell|cdm|upi|imps|online|kyc|trc20|bep20|fee|fees|rate|price|ticket|ban|timeout|support|vouch|certificate|wallet|bank|network|icn|server|vanta|rules|transaction|min|max|limit)\b/i.test(lower);
    if (
        !hasIcnKeyword &&
        /\b(python|javascript|java|c\+\+|html|css|write\s*code|homework|essay|joke|weather|cricket|ipl|movie|song|poem|recipe|prime\s*minister|president|predict|prediction)\b/i.test(lower)
    ) {
        return reply('I only help with Inner Circle Network (ICN) USDT buying and selling and server questions. Let me know if you need help with a transaction!', lastTopic);
    }

    return null;
}

/**
 * Generates a deterministic, context-aware response after evaluating the complete sentence.
 */
export function generateFaqReply({
    userId,
    promptText,
    replyContextText = '',
    liveStatus = {},
    lastTopic = null,
}) {
    const reply = (text, nextTopic = null, matched = true, skipAi = false, ruleId = null, ruleGroup = null) => ({
        text: `Hey <@${userId}>, ${formatChannelLinks(text, liveStatus.channelMentions || {})}`,
        nextTopic,
        matched,
        skipAi,
        ruleId,
        ruleGroup,
    });

    const raw = (promptText || '').trim();
    if (!raw) {
        return reply(
            'Let me know if you need any assistance with buying or selling USDT or our exchange services.',
            lastTopic,
            false
        );
    }

    const guardHit = checkStrictGuard({ userId, promptText: raw, liveStatus, lastTopic });
    if (guardHit) {
        return guardHit;
    }

    const ctx = analyzeSentence(raw, replyContextText, liveStatus, lastTopic);
    const { lower } = ctx;

    if (/\b(usdc|btc|bitcoin|eth|ethereum|sol|solana|doge|xrp|ltc|ada|bnb|other\s*coin|another\s*coin|any\s*other\s*coin)\b/i.test(lower)) {
        return reply('No, we only buy and sell **USDT** right now.');
    }

    const unsupportedNet = detectUnsupportedNetwork(lower);
    if (unsupportedNet) {
        return reply(
            `No, we only support **BEP20** and **TRC20**. However, you can swap your USDT from ${unsupportedNet} into **BEP20** or **TRC20** and then do the transaction with us.`
        );
    }

    // 2. Score EVERY intent rule across the complete sentence
    const scored = [];
    for (const rule of INTENT_RULES) {
        const s = rule.score(ctx);
        if (s > 0) {
            scored.push({ rule, score: s });
        }
    }

    scored.sort((a, b) => b.score - a.score);

    if (scored.length > 0) {
        const primary = scored[0];
        const primaryTopic = typeof primary.rule.topic === 'function' ? primary.rule.topic(ctx) : primary.rule.topic;
        let combinedText = primary.rule.render(ctx);

        // If user asked a compound question (2 distinct high-confidence intents), answer BOTH cleanly
        if (primary.rule.allowMulti) {
            const secondary = scored.find(
                (entry) =>
                    entry.rule.id !== primary.rule.id &&
                    entry.rule.group !== primary.rule.group &&
                    entry.rule.allowMulti &&
                    entry.score >= 13
            );
            if (secondary) {
                combinedText = `${combinedText} ${secondary.rule.render(ctx)}`;
            }
        }

        return reply(
            combinedText,
            primaryTopic ?? lastTopic,
            true,
            primary.rule.group === 'chat',
            primary.rule.id,
            primary.rule.group
        );
    }

    // 3. Emoji-only / Non-alphanumeric casual chat
    if (!/[a-z0-9]/i.test(raw)) {
        return reply(
            'Let me know if you need any assistance with buying or selling USDT or our exchange services.',
            lastTopic,
            false,
            true,
            'emoji',
            'chat'
        );
    }

    // 4. Unmatched Question vs Casual Statement Fallback
    const looksLikeQuestion = /\?/.test(raw) || /\b(what|how|why|when|where|which|who|can\s+i|could|would|should|is\s+there|are\s+there|do\s+you|does|kya|kaise|kab|kahan|kitna|kitni|kaun|btao|batao)\b/i.test(lower);
    if (looksLikeQuestion) {
        return reply('For questions like this outside server rules, you are advised to open a support ticket in #support so our staff can guide you.', null, false);
    }

    return reply('Let me know if you need any help with buying or selling USDT, live rates, fees, or KYC!', null, false);
}

const REPEAT_QUESTION_WINDOW_MS = 10 * 60 * 1000;

export function normalizeRepeatPrompt(text = '') {
    return String(text || '')
        .replace(/<@!?\d+>/g, ' ')
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

export function extractNumericTokens(normText = '') {
    const matches = String(normText || '').match(/\d+(?:\.\d+)?/g);
    return matches ? matches.join(',') : '';
}

/**
 * Checks whether the same user is repeating an identical question or non-chat FAQ intent
 * within the recent conversation window so the bot reminds them instead of repeating itself.
 */
export function detectRepeatedQuestion(recentQA = [], { promptText = '', faqResult = {}, now = Date.now() } = {}) {
    if (!Array.isArray(recentQA) || recentQA.length === 0) return false;
    if (faqResult?.ruleGroup === 'chat') return false;

    const normPrompt = normalizeRepeatPrompt(promptText);
    if (!normPrompt) return false;
    const nums = extractNumericTokens(normPrompt);

    for (const entry of recentQA) {
        if (!entry || (now - entry.ts) > REPEAT_QUESTION_WINDOW_MS) continue;
        if (entry.normPrompt === normPrompt) return true;
        if (
            faqResult?.matched &&
            faqResult?.ruleId &&
            faqResult.ruleGroup !== 'chat' &&
            entry.ruleId === faqResult.ruleId &&
            entry.nums === nums
        ) {
            return true;
        }
    }
    return false;
}
