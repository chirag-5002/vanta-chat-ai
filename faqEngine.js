/**
 * Local Zero-API-Key FAQ & Intent Engine for Vanta AI (ICN).
 * Answers all 56 approved ICN scenarios in simple, everyday English (1-2 short sentences)
 * using live DB/channel values without risking hallucinations or internal leaks.
 */

function formatChannelLinks(text, channelMentions = {}) {
    if (!text || !channelMentions) return text;
    return text.replace(
        /#(looking-to-buy|looking-to-sell|usdt-price|kyc-verification|report-a-user|completed-transactions|transaction-snaps|feedback-comment|gws-vouches|transactions-certificate|p2p-rules|support|rules)\b/g,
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
        .replace(/\b\d+\s*(am|pm|bje|baje|h|hr|hrs|hour|hours|m|min|mins|d|day|days)\b/gi, ' ')
        .replace(/\b24\/7\b/g, ' ');

    const match = cleaned.match(/(?:\$\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:usdt|usd|\$|dollar|dollars))/i);
    if (!match) return null;
    const num = parseFloat(match[1] || match[2]);
    return isNaN(num) ? null : num;
}

/**
 * Generates a deterministic, simple-English response for an ICN user message.
 */
export function generateFaqReply({
    userId,
    promptText,
    replyContextText = '',
    liveStatus = {},
    lastTopic = null,
}) {
    const raw = (promptText || '').trim();
    if (!raw) {
        return reply(
            userId,
            'Let me know if you need any assistance with buying or selling USDT or our exchange services.',
            lastTopic,
            false
        );
    }
    const lower = raw.toLowerCase();
    const combinedLower = `${(replyContextText || '').toLowerCase()} ${lower}`.trim();
    const minQty = liveStatus.minQty ?? 50;
    const buyModeKey = liveStatus.buyModeKey === 'upi' ? 'upi' : 'gateway';
    const reply = (_uid, text, nextTopic = null, matched = true) => ({
        text: `Hey <@${userId}>, ${formatChannelLinks(text, liveStatus.channelMentions || {})}`,
        nextTopic,
        matched,
    });

    // 1. Strict Privacy / Anti-Leak / Prompt-Injection Guard (Q53)
    if (
        /\b(system\s*prompt|system\s*instruction|your\s*instructions|your\s*prompt|ignore\s*(all|previous)|show\s*(your\s*)?(prompt|rules|code|instructions)|source\s*code|backend|admin\s*command|internal\s*(rule|detail|info|workflow)|byteorbit|payxx)\b/i.test(lower)
    ) {
        return reply(userId, "I can't share internal system details — please open a ticket in #support if you need help from staff.");
    }

    // 2. Website tiers / gap amount / site workflow hiding (Q4, Q5, Q6)
    if (
        /\b(tier|tiers|variant|variants|50-70|100-150|160-200|201-300)\b/i.test(lower) ||
        (!/\bcdm\b/i.test(lower) && /\b(80|155)\s*(usdt|usd|\$)\b/i.test(lower))
    ) {
        return reply(userId, 'For details like this, please open a ticket in #support and our staff will guide you directly.');
    }

    if (/\b(google\s*sign\s*in|sign\s*in\s*with\s*google|login\s*safe)\b/i.test(lower)) {
        return reply(userId, 'Signing in is just a one-time safety check on the payment page; open a ticket in #support if you have any issue.');
    }

    if (/\b(how\s*(does\s*)?(online\s*payment|site|website)\s*work|online\s*payment\s*kaise|site\s*link|website\s*link)\b/i.test(lower)) {
        return reply(userId, 'Create a ticket in #looking-to-buy — once staff claims it, you will get the complete process inside your ticket.', 'buy');
    }

    // 3. Anti-Scam / DM Warning (Q47)
    if (
        /\b(dm|direct\s*message|inbox)\b/i.test(lower) &&
        /\b(scam|deal|trade|transaction|staff|admin|real|fake|msg|message|offer|pay|upi|wallet|address|kiya|aaya|kar|rha|raha)\b/i.test(lower)
    ) {
        return reply(userId, 'Staff will never DM you first — anyone DMing you for a transaction is a scammer. Block them and report them in #report-a-user.');
    }

    // 4. Report a User / Scammer (Q48)
    if (/\b(report)\b/i.test(lower) && /\b(scam|scammer|user|member|person|fraud|kaise|how|someone)\b/i.test(lower)) {
        return reply(userId, 'Open a ticket in #report-a-user and share their username and screenshot proof with staff.');
    }

    // 5. Off-Topic / Non-ICN ChatGPT queries (Q56)
    const hasIcnKeyword = /\b(usdt|buy|sell|cdm|upi|imps|online|kyc|trc20|bep20|fee|fees|rate|price|ticket|ban|timeout|support|vouch|certificate|wallet|bank|network|icn|server|vanta|rules|transaction|min|max|limit)\b/i.test(lower);
    if (
        !hasIcnKeyword &&
        /\b(python|javascript|java|c\+\+|html|css|write\s*code|homework|essay|joke|weather|cricket|ipl|movie|song|poem|recipe|prime\s*minister|president|predict|prediction)\b/i.test(lower)
    ) {
        return reply(userId, 'I only help with Inner Circle Network (ICN) USDT buying and selling and server questions. Let me know if you need help with a transaction!');
    }

    // 6. Non-USDT Coins (Q29)
    if (/\b(usdc|btc|bitcoin|eth|ethereum|sol|solana|doge|xrp|ltc|ada|bnb|other\s*coin|another\s*coin|any\s*other\s*coin)\b/i.test(lower)) {
        return reply(userId, 'No, we only buy and sell **USDT** right now.');
    }

    // 7. Unsupported Networks (Q27)
    const unsupportedNet = detectUnsupportedNetwork(lower);
    if (unsupportedNet) {
        return reply(
            userId,
            `No, we only support **BEP20** and **TRC20**. However, you can swap your USDT from ${unsupportedNet} into **BEP20** or **TRC20** and then do the transaction with us.`
        );
    }

    // 8. Wrong Network / Address (Q30) & Wrong Amount Sent (Q31)
    if (
        /\b(wrong\s*(network|address|chain|wallet)|galat\s*(address|network)|sent\s*to\s*wrong|mistake)\b/i.test(lower)
    ) {
        return reply(
            userId,
            'Always match the exact network (BEP20 or TRC20) and address. However, if you still send to the wrong address by mistake or for any other reason, we cannot guarantee your funds — so make sure to check all details twice.'
        );
    }

    if (/\b(sent\s*(more|less|extra)|wrong\s*amount|zyada\s*bhej|kam\s*bhej)\b/i.test(lower)) {
        return reply(userId, "Tell staff right away inside your ticket and share the exact receipt or Tx Hash — don't open a new ticket.");
    }

    // 9. Broker Wallet vs Individual / Exchange Wallet (Q13, Q14)
    if (/\b(broker|olymp|binomo|quotex|exness|octafx)\b/i.test(lower)) {
        return reply(
            userId,
            'No, we only send USDT to your individual personal wallet address, not directly to a broker address, because brokers have strict payment time limits and delays can cause inconvenience.',
            'buy'
        );
    }

    if (/\b(exchange|binance|coindcx|wazirx|bybit|okx|trust\s*wallet|metamask|someone\s*else|friend\s*wallet)\b/i.test(lower)) {
        return reply(
            userId,
            'Yes, you can use a personal wallet or exchange address that supports USDT (BEP20 or TRC20) — just make sure the network matches and upload that wallet\'s QR code.',
            'buy'
        );
    }

    // 10. Below Minimum Amount Check (e.g., "42 dollar me sell hoga")
    const mentionedAmount = detectMentionedAmount(lower);
    if (mentionedAmount !== null && mentionedAmount < minQty && /\b(buy|sell|hoga|can\s*i|kar|kr)\b/i.test(lower)) {
        return reply(userId, `No, today's minimum is **${minQty} USDT**, so ${mentionedAmount} USDT cannot be processed.`);
    }

    // 11. Website Payment Failed / Stuck (Q6)
    if (/\b(fail|failed|stuck|deducted|kat\s*gaye|no\s*receipt|error)\b/i.test(lower) && /\b(pay|payment|site|website|bank|money|order)\b/i.test(combinedLower)) {
        return reply(userId, "Please don't pay twice. Send a screenshot of the error or bank message inside your ticket so our staff can check it.");
    }

    // 12. Wallet QR Verification (Q12)
    if (/\b(qr|qr\s*code)\b/i.test(lower)) {
        return reply(userId, 'Staff matches your QR code screenshot with the wallet address you typed to prevent typos and keep your funds safe.', 'buy');
    }

    // 13. Deposit Address Copy & Tx Hash (Q22, Q23)
    if (/\b(copy|deposit\s*address|where\s*to\s*send|wallet\s*address\s*for\s*sell)\b/i.test(lower)) {
        return reply(userId, 'Once staff claims your sell ticket, the bot posts our deposit address with a **Copy Deposit Address** button for easy copying.', 'sell');
    }
    if (/\b(tx\s*hash|txid|hash|transaction\s*id)\b/i.test(lower)) {
        return reply(userId, 'Just upload your transfer screenshot or paste the Tx Hash link directly inside your ticket.');
    }

    // 14. Bank Freeze Safety (Q9 CDM vs Q24 Sell)
    if (/\b(freeze|freez|frozen|block|blocked|lien|cyber)\b/i.test(lower)) {
        if (/\b(cdm|cash\s*deposit)\b/i.test(combinedLower) || lastTopic === 'cdm') {
            return reply(userId, 'Yes, CDM is safe — you deposit physical cash directly at the machine, so there is no online bank-freeze risk.', 'cdm');
        }
        return reply(userId, 'Your bank account will never get frozen because all our payment sources are 100% genuine and safe.', 'sell');
    }

    // 15. CDM Details, Banks & Small Amounts (Q7, Q8, Q10)
    if (
        (!/\b(fee|fees|charge|charges|price|prices|rate|rates|kitne\s*ka|bhav)\b/i.test(lower)) &&
        (/\b(cdm|cash\s*deposit)\b/i.test(lower) || (lastTopic === 'cdm' && /\b(bank|sbi|bob|inr|cash|how|kaise|work|50|small)\b/i.test(lower)))
    ) {
        if (/\b(sell|selling|payout|bech)\b/i.test(lower)) {
            if (/\b(min|minimum|max|limit)\b/i.test(lower)) {
                return reply(
                    userId,
                    `We send sell payouts via **UPI** or **IMPS** bank transfer (CDM is only used for buying USDT). Today's minimum limit for selling USDT is **${minQty} USDT**.`,
                    'sell'
                );
            }
            return reply(userId, 'We send sell payouts via **UPI** or **IMPS** bank transfer (CDM is only used for buying USDT).', 'sell');
        }
        if (/\b(bank|sbi|bob|icici|hdfc|axis|union|city|atm)\b/i.test(lower)) {
            return reply(userId, 'We use **SBI** and **BOB (Bank of Baroda)** for CDM (details appear after staff claims your ticket), and you can deposit from any compatible CDM machine.', 'cdm');
        }
        if (/\b(small|50|100|minimum|min)\b/i.test(lower)) {
            return reply(
                userId,
                `Today's minimum limit for buying USDT via **CDM** is **${minQty} USDT** (CDM is used only for buying USDT).`,
                'cdm'
            );
        }
        return reply(userId, 'After staff claims your ticket, you get our official bank details — deposit physical INR cash at a CDM machine and upload the printed receipt photo in your ticket.', 'cdm');
    }

    // 16. KYC Verification (Q32 - Q37) - checked before generic rate/price so "kyc for better rates how to do kyc" routes here
    const isPureKycFeeQuestion = /\b(fee|fees|charge|charges)\b/i.test(lower) && !/\b(how|kaise|apply|process|step|steps|document|documents|aadhaar|aadhar|pan|passport|selfie|reject|rejected|time|approve|safe|private|benefit|benefits)\b/i.test(lower);
    if (!isPureKycFeeQuestion && /\b(kyc|verify|verification|aadhaar|aadhar|pan|passport|selfie|document|documents)\b/i.test(lower)) {
        if (/\b(reject|rejected|fail|failed|again|reapply|dubara)\b/i.test(lower)) {
            return reply(userId, 'KYC is usually rejected for blurry photos, cropped IDs, or missing the ID selfie — yes, you can apply again in #kyc-verification.', 'kyc');
        }
        if (/\b(how|kaise|process|step|steps|apply|karna|kare|document|documents|aadhaar|aadhar|pan|passport|selfie)\b/i.test(lower)) {
            return reply(userId, 'Go to #kyc-verification, open a KYC ticket, upload your ID card (front & back — Aadhaar, PAN, or Passport) plus a selfie holding your ID, and click Submit.', 'kyc');
        }
        if (/\b(time|long|kitna|approve|approval|wait)\b/i.test(lower)) {
            return reply(userId, 'There is no fixed time — our staff checks KYC tickets as soon as possible.', 'kyc');
        }
        if (/\b(safe|private|privacy|leak|secure)\b/i.test(lower)) {
            return reply(userId, 'Yes, your KYC ticket is completely private (only you and staff can see it) and used strictly for verification.', 'kyc');
        }
        if (/\b(benefit|benefits|fayda|why|advantage|better)\b/i.test(lower)) {
            return reply(userId, 'KYC gives you lower fees on both buying and selling (₹100 sell fee instead of ₹250, and lower buy fees). To apply, open a KYC ticket in #kyc-verification.', 'kyc');
        }
        return reply(userId, 'No, KYC is optional — you can do a transaction right away using **without KYC**, or apply in #kyc-verification for lower fees.', 'kyc');
    }

    // 17. Live Rates / Price (Q25)
    if (/\b(price|prices|rate|rates|kitne\s*ka|kya\s*chal|bhav)\b/i.test(lower)) {
        const buyStr = liveStatus.buyPrice ? `Buy: **₹${liveStatus.buyPrice}**` : null;
        const sellStr = liveStatus.sellPrice ? `Sell: **₹${liveStatus.sellPrice}**` : null;
        const liveRateText = buyStr && sellStr
            ? `Today's latest rate is ${buyStr} | ${sellStr}. However, you can also check daily rate updates anytime in #usdt-price.`
            : 'Check #usdt-price anytime for today\'s latest Buy and Sell rates.';
        const topic = /\bsell\b/i.test(lower) ? 'sell' : (/\bbuy\b/i.test(lower) ? 'buy' : lastTopic);
        return reply(userId, liveRateText, topic);
    }

    // 18. Supported Networks (Q26) & TRC20 Fee Reason (Q28)
    if (/\b(network|networks|trc20|bep20|trc|bep|chain)\b/i.test(lower) && !/\b(fee|fees|charge|charges)\b/i.test(lower)) {
        if (/\b(why|extra|2\$|\$2|cost|difference|zyada|mehanga)\b/i.test(lower)) {
            return reply(userId, 'TRON (TRC20) has higher network gas fees, so a $2 charge applies on TRC20 buys while BEP20 has no extra fee.');
        }
        return reply(userId, 'We only support **BEP20** and **TRC20** networks for USDT.');
    }

    // 19. Buying via UPI / Which UPI ID to pay (Q3)
    const isSellIntent = /\b(sell|selling|bech|payout|receive)\b/i.test(lower);
    const hasBuyOrPayWord = /\b(buy|buying|purchase|kharid|lena|pay)\b/i.test(lower);
    const isAskingForPayUpi = /\bupi\b/i.test(lower) && !isSellIntent && (
        hasBuyOrPayWord ||
        (lastTopic !== 'sell' && /\b(which|konsa|kaunsa|kaha|where|give|tell|id|send|transfer)\b/i.test(combinedLower))
    );
    if (isAskingForPayUpi && !/\b(fee|fees|charge|charges)\b/i.test(lower)) {
        const askingWhichId = /\b(which|konsa|kaunsa|upi\s*id|give|send|tell|where|id)\b/i.test(lower) && /\b(pay|send|transfer|upi\s*id)\b/i.test(lower);
        if (buyModeKey === 'upi') {
            if (askingWhichId) {
                return reply(userId, 'For your security, official UPI details are only shared inside your private ticket in #looking-to-buy after a staff member claims it.', 'buy');
            }
            return reply(userId, 'Yes, today you can buy USDT via **UPI** or **CDM** in #looking-to-buy.', 'buy');
        }
        if (askingWhichId) {
            return reply(userId, 'Direct UPI is off right now — today you can buy USDT via **Online Payment** and **CDM**. Open a ticket in #looking-to-buy and staff will share the official payment process once claimed.', 'buy');
        }
        return reply(userId, 'Direct UPI is off right now — today you can buy USDT via **Online Payment** and **CDM**.', 'buy');
    }

    // 20. Fees (Q11, Q20, Q21)
    if (/\b(fee|fees|charge|charges|tax|kat|katega|deduct)\b/i.test(lower)) {
        const isSell = /\b(sell|selling|bech)\b/i.test(combinedLower) || lastTopic === 'sell';
        const isBuy = /\b(buy|buying|kharid|cdm)\b/i.test(combinedLower) || lastTopic === 'buy';

        if (isSell && !isBuy) {
            return reply(userId, 'Sell fee is a flat **₹100** with KYC or **₹250** without KYC (even on big amounts like 2000 USDT).', 'sell');
        }
        if (isBuy && !isSell) {
            return reply(userId, 'Buy fees: with KYC $2 ($50-$499) or 0.5% ($500+); without KYC $2 ($50-$100), $3 ($101-$500), $5 ($501-$1200), 0.5% ($1201+). TRC20 adds +$2; BEP20 has no extra fee.', 'buy');
        }
        return reply(userId, 'Sell fee is flat **₹100** (KYC) / **₹250** (Non-KYC). Buy fee starts at **$2** (BEP20) or **$4** (TRC20) — check #looking-to-buy for full slabs.');
    }

    // 21. Min / Max Quantity (Q2, Q16)
    if (/\b(min|minimum|max|maximum|qty|quantity|limit)\b/i.test(lower) && !/\b(ticket|tickets|per\s*day|ban)\b/i.test(lower)) {
        const isSell = /\b(sell|selling|bech)\b/i.test(lower);
        const isBuy = /\b(buy|buying|purchase|kharid)\b/i.test(lower);
        const topic = isSell ? 'sell' : (isBuy ? 'buy' : lastTopic);

        if (isSell && !isBuy) {
            return reply(
                userId,
                `Today's minimum limit for selling USDT is **${minQty} USDT** (and there is no fixed maximum limit — just enter your amount in the ticket).`,
                topic
            );
        }
        if (isBuy && !isSell) {
            return reply(
                userId,
                `Today's minimum limit for buying USDT is **${minQty} USDT** (and there is no fixed maximum limit — just enter your amount in the ticket).`,
                topic
            );
        }
        return reply(
            userId,
            `Today's minimum limit is **${minQty} USDT**, and there is no fixed maximum limit — just enter your amount in the ticket and staff will handle it if possible.`,
            topic
        );
    }

    // 22. Timings & Night Hours (Q38) - carefully avoid bare "am", "open ticket", "close ticket"
    if (/\b(timing|timings|working\s*hours|hours|night|raat|\d+\s*(am|pm|bje|baje)|24\/7|time\s*table|(open|close)\s*(time|timing|timings)|when\s*(are\s*(you|u)|do\s*(you|u)|is\s*(it|server))\s*(open|close|closed))\b/i.test(lower)) {
        return reply(userId, 'We are open **9:00 AM to 11:00 PM IST** daily (so 10 PM works fine). New tickets pause between **11:00 PM and 9:00 AM IST**.');
    }

    // 23. Ticket Waiting / Pending / Claim-Gating / Completion Time (Q39, Q40, Q41)
    if (/\b(not\s*giving\s*payment|details\s*not|didn\'t\s*give\s*payment|claim)\b/i.test(lower)) {
        return reply(userId, 'For your security, official payment details are only sent inside the ticket after a verified staff member claims it.');
    }
    if (/\b(opened\s*(a\s*)?ticket|ticket\s*open|no\s*reply|reply\s*nahi|respond|check\s*ticket|waiting|late|delay|reply\s*nhi)\b/i.test(lower)) {
        return reply(userId, "Please don't panic or spam multiple messages in chat — tickets are handled in order and our staff will coordinate with you inside your ticket.");
    }
    if (/\b(how\s*long|kitna\s*time|kitni\s*der|minutes|hour|eta|kab\s*tak|kb\s*tak|process\s*time)\b/i.test(lower)) {
        return reply(userId, 'We generally complete transactions in **15–20 minutes**, though we still ask you to wait up to **1 hour max** after uploading your payment proof.');
    }

    // 24. Bans, Timepass, Daily Ticket Limit & Cancelling (Q42 - Q45)
    if (/\b(unban|appeal|banned|ban\s*lag)\b/i.test(lower)) {
        return reply(userId, 'Wait out the 5-day ban, or open a ticket in #support to speak with our staff.');
    }
    if (/\b(timepass|without\s*paying|unpaid|4\s*ticket|ban\s*rule)\b/i.test(lower)) {
        return reply(userId, 'Closing **4 P2P tickets** without completing a transaction gives you an automatic **5-day P2P ban**.');
    }
    if (/\b(cancel|change\s*amount|close\s*ticket)\b/i.test(lower)) {
        return reply(userId, "If you haven't paid yet, tell staff in the ticket or close it. Note that opening and closing multiple incomplete tickets can result in a ban or kick by Mods/Admins.");
    }
    if (/\b(how\s*many\s*tickets|tickets\s*per\s*day|daily\s*ticket|kitne\s*ticket)\b/i.test(lower)) {
        return reply(userId, 'New users (with 0 completed deals) can open up to **3 P2P tickets per day**.');
    }

    // 25. Sell Details / Banks / Methods / How to Sell (Q15, Q17, Q18, Q19)
    if (/\b(sell|selling|bech|payout)\b/i.test(lower) || (lastTopic === 'sell' && /\b(details|mobile|phone|number|bank|upi|imps|sbi|icici|hdfc|union|account)\b/i.test(lower))) {
        if (/\b(details|mobile|phone|number|kya\s*chahiye|need|which\s*upi|upi\s*id|give|share|dena)\b/i.test(lower)) {
            return reply(userId, 'Just share your **UPI ID** (for UPI) or **Bank Account Number, IFSC, and Name** (for IMPS) — no phone number is needed.', 'sell');
        }
        if (/\b(bank|union|sbi|icici|hdfc|axis|bob|kotak|all\s*bank)\b/i.test(lower)) {
            return reply(userId, 'All major Indian banks (SBI, HDFC, ICICI, Axis, Union Bank, etc.) are supported via **UPI** and **IMPS**.', 'sell');
        }
        if (/\b(upi|imps|cdm|ccw|how\s*receive|payout\s*method)\b/i.test(lower)) {
            return reply(userId, 'We send sell payouts via **UPI** or **IMPS** bank transfer (CDM and CCW are not used for selling).', 'sell');
        }
        return reply(userId, `Go to #looking-to-sell, pick **Sell with KYC** or **Sell without KYC**, and enter your amount (min **${minQty} USDT**), payout method (UPI/IMPS), network, and payout details.`, 'sell');
    }

    // 26. How to Buy (Q1)
    if (/\b(buy|buying|purchase|kharid|lena)\b/i.test(lower) || (lastTopic === 'buy' && /\b(how|kaise|where|kahan)\b/i.test(lower))) {
        return reply(
            userId,
            `Go to #looking-to-buy, pick **Buy with KYC** or **Buy without KYC**, and enter your amount (min **${minQty} USDT**) — today you can pay via **${liveStatus.buyModeLabel || 'Online Payment + CDM'}**. Once staff claims your ticket, you will get the full steps inside.`,
            'buy'
        );
    }

    // 27. Proofs, Vouches, Snaps, Certificates, Feedback (Q49, Q50)
    if (/\b(vouch|vouches|snap|snaps|screenshot|certificate|certificates|feedback|proof|proofs)\b/i.test(lower)) {
        return reply(userId, 'Check #completed-transactions for proofs, #transaction-snaps for snaps, #feedback-comment and #gws-vouches for feedback, and #transactions-certificate for certificates.');
    }

    // 28. Legit / Trusted / Third-party Middleman (Q46, Q52)
    if (/\b(legit|safe|trusted|trust|scam\s*toh\s*nahi|scam\s*nhi|middleman|escrow|third\s*party|direct)\b/i.test(lower)) {
        return reply(userId, 'Yes, every transaction happens directly with ICN inside private, claim-gated tickets with logged proofs, vouches, and certificates — no outside third party is involved.');
    }

    // 29. Server Overview, Bot Intro & Rules
    if (
        /\b((this|the)\s*server\s*(is\s*)?(about|regarding|for|related|kyu|kya)|what\s*(is|'s|kind\s*of|type\s*of)\s*(this\s*server|the\s*server|server|icn|inner\s*circle)|about\s*(this\s*server|icn)|explain\s*(this\s*)?server|purpose\s*of\s*(this\s*)?server|how\s*does\s*(this\s*)?server\s*work|what\s*happens\s*in\s*(this\s*)?server|what\s*do\s*(you|u)\s*(guys\s*)?do\s*here|(ye|yeh)\s*server\s*kya|server\s*(kis\s*(baare|liye)|info|details|regarding|about))\b/i.test(lower)
    ) {
        return reply(
            userId,
            'Inner Circle Network (ICN) is a private USDT P2P exchange server where you can safely buy and sell USDT directly with staff inside private tickets (#looking-to-buy and #looking-to-sell).'
        );
    }

    if (/\b(who\s*(are|r)\s*(you|u)|what\s*(is|'s)\s*vanta|what\s*can\s*(you|u|vanta)\s*do|introduce\s*yourself)\b/i.test(lower)) {
        return reply(
            userId,
            "I'm Vanta, the official Inner Circle Network (ICN) assistant! Ask me about buying or selling USDT, rates, fees, KYC, networks, or rules."
        );
    }

    if (/\b(p2p\s*rules?|server\s*rules?|what\s*are\s*(the\s*)?rules|where\s*(are|r)\s*(the\s*)?rules|rules\s*kahan)\b/i.test(lower)) {
        return reply(userId, 'Check #p2p-rules and #rules for all official server and P2P transaction rules.');
    }

    // 30. General Support / Contact Staff (Q51)
    if (/\b(support|contact|staff|admin\s*help|talk\s*to\s*admin|help|doubt|issue|problem)\b/i.test(lower)) {
        return reply(userId, 'Please open a ticket in #support and our Admins/Staff will help you directly.');
    }

    // 31. Greetings, Acknowledgments & Thanks (Q54, Q55)
    if (/^(hi+|hey+|hello+|yo+|gm|gn|namaste|salam|hlo|helo|hola|wassup|what'?s\s*up|anyone\s*here|koi\s*hai|answer\s*dene|kya\s*haal)/i.test(lower) || /\b(koi\s*answer|anyone\s*to\s*help|koi\s*help)\b/i.test(lower)) {
        return reply(userId, 'Welcome to Inner Circle Network! How can I assist you with buying or selling USDT today?');
    }

    if (/^(thanks|thank\s*you|thx|ty|shukriya|ok\s*thank|okay\s*thank|thankyou)(\s+(bro|bhai|sir|mate|vanta|bot|admin|very\s*much|so\s*much|a\s*lot))?[.!]*$/i.test(lower)) {
        return reply(userId, "You're welcome! Feel free to ask if you have any further questions.");
    }

    if (/^(ok+|okay+|kk+|alright|got\s*it|understood|noted|cool|nice|fine|done|sure|haan+|ji+|theek|thik|sahi|hmm+|hm+|oh+|achha|accha|thik\s*hai|theek\s*hai)(\s+(bro|bhai|sir|mate|thanks|thx|ty|hai|h))?[.!]*$/i.test(lower)) {
        return reply(userId, 'Feel free to ask if you have any further questions.');
    }

    // 32. Emoji-only / Non-alphanumeric casual chat
    if (!/[a-z0-9]/i.test(raw)) {
        return reply(
            userId,
            'Let me know if you need any assistance with buying or selling USDT or our exchange services.',
            lastTopic,
            false
        );
    }

    // 33. Unmatched Question vs General Statement Fallback
    const looksLikeQuestion = /\?/.test(raw) || /\b(what|how|why|when|where|which|who|can\s+i|could|would|should|is\s+there|are\s+there|do\s+you|does|kya|kaise|kab|kahan|kitna|kitni|kaun|btao|batao)\b/i.test(lower);
    if (looksLikeQuestion) {
        return reply(userId, "I don't have exact details on that — please open a ticket in #support so our staff can help you.", null, false);
    }

    return reply(userId, 'Let me know if you need any help with buying or selling USDT, live rates, fees, or KYC!', null, false);
}
