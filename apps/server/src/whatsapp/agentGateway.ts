import crypto from 'crypto';
import { getDb } from '../db/connection.js';
import { parseWithGemini } from '../ai/gemini.js';
import { analyzeReceiptImage } from '../ai/receiptOcr.js';
import type { QueryType } from '../ai/zeroAiEngine.js';
import {
  findPartiesByName,
  createParty,
  getAllParties,
  getReceivables,
  getPayables,
} from '../ledger/partyManager.js';
import {
  recordLedgerTransaction,
  getDashboardKpis,
  getTodaySummary,
  getMonthlySummary,
  getPendingInvoices,
  getCashAndBankBalances,
  getRecentTransactions,
  undoLastTransaction,
} from '../ledger/engine.js';
import { WhatsAppAgentInbound, WhatsAppAgentOutbound } from '@w2l/shared';

interface SessionRow {
  id: string;
  user_identifier: string;
  state: 'IDLE' | 'AWAITING_DISAMBIGUATION' | 'AWAITING_CONFIRMATION';
  pending_payload: string | null;
  expires_at: string;
}

const MENU_FOOTER = `\n\n_Reply *0* or *menu* for main menu._`;

function getCurrencySymbol(): string {
  try {
    const db = getDb();
    const row = db.prepare('SELECT currency_symbol FROM user_profile LIMIT 1').get() as { currency_symbol: string } | undefined;
    return row?.currency_symbol || 'Rs.';
  } catch {
    return 'Rs.';
  }
}

function buildWelcomeMenuText(): string {
  return (
    `👋 *Assalam-o-Alaikum!* Welcome to *W2L Smart Ledger* (Zero-AI Fast Accounting)\n\n` +
    `Reply with a number (*1–10*) for instant reports:\n\n` +
    `1️⃣ *Today's Sales*\n` +
    `2️⃣ *Today's Expenses*\n` +
    `3️⃣ *Today's Profit & Cash Summary*\n` +
    `4️⃣ *Monthly Business Report*\n` +
    `5️⃣ *Receivables (Who Owes Me)*\n` +
    `6️⃣ *Payables (Who I Owe)*\n` +
    `7️⃣ *Pending & Overdue Invoices*\n` +
    `8️⃣ *Recent Transactions (Last 5)*\n` +
    `9️⃣ *Party / Contact Balance Lookup*\n` +
    `🔟 *Entry Guide & Quick Shortcuts*\n\n` +
    `💡 _Or type any entry directly:_\n` +
    `• *"Paid 1200 cash for petrol"*\n` +
    `• *"Received 5000 from Ali via bank"*\n` +
    `• *"+5000 ali bank"* or *"-800 lunch"*`
  );
}

function buildPartyStatementReply(partyQuery: string, curr: string): WhatsAppAgentOutbound {
  const parties = findPartiesByName(partyQuery);
  if (parties.length === 0) {
    return {
      status: 'success',
      reply: {
        text: `ℹ️ No records found for *"${partyQuery}"* in your contacts.${MENU_FOOTER}`,
        requires_action: false,
      },
    };
  }
  if (parties.length === 1) {
    const p = parties[0];
    const statusText =
      p.current_balance > 0
        ? `Receivable (They owe you)`
        : p.current_balance < 0
          ? `Payable (You owe them)`
          : `Settled (Clear)`;
    return {
      status: 'success',
      reply: {
        text:
          `📒 *Ledger Statement — ${p.name}${p.tag ? ' (' + p.tag + ')' : ''}*\n\n` +
          `• Current Balance: *${curr} ${Math.abs(p.current_balance).toLocaleString()}*\n` +
          `• Status: *${statusText}*\n` +
          `• Phone: ${p.phone || 'N/A'}` +
          MENU_FOOTER,
        requires_action: false,
      },
    };
  }

  const list = parties
    .map(
      (p, i) =>
        `${i + 1}️⃣ *${p.name}* (${p.tag || 'General'}) — Bal: *${curr} ${p.current_balance.toLocaleString()}*`
    )
    .join('\n');

  return {
    status: 'success',
    reply: {
      text: `📒 Found multiple contacts for *"${partyQuery}"*:\n\n${list}${MENU_FOOTER}`,
      requires_action: false,
    },
  };
}

function executeQueryReport(
  queryType: QueryType,
  curr: string,
  userId: string,
  partyName?: string
): WhatsAppAgentOutbound {
  const db = getDb();

  switch (queryType) {
    case 'TODAY_SALES': {
      const today = getTodaySummary();
      return {
        status: 'success',
        reply: {
          text:
            `💰 *Today's Sales (${today.date})*\n\n` +
            `• Total Sales / Income: *${curr} ${today.sales.toLocaleString()}*\n` +
            `• Sale Entries Today: *${today.sales_count}*\n` +
            `• Today's Net Cash Flow: *${curr} ${today.net_cash.toLocaleString()}*\n` +
            `• Today's Net Bank Flow: *${curr} ${today.net_bank.toLocaleString()}*` +
            MENU_FOOTER,
          requires_action: false,
        },
      };
    }

    case 'TODAY_EXPENSES': {
      const today = getTodaySummary();
      return {
        status: 'success',
        reply: {
          text:
            `📉 *Today's Expenses (${today.date})*\n\n` +
            `• Total Expenses Today: *${curr} ${today.expenses.toLocaleString()}*\n` +
            `• Expense Entries Today: *${today.expenses_count}*` +
            MENU_FOOTER,
          requires_action: false,
        },
      };
    }

    case 'TODAY_SUMMARY': {
      const today = getTodaySummary();
      const liquid = getCashAndBankBalances();
      const profitIcon = today.net_profit >= 0 ? '🟢' : '🔴';
      return {
        status: 'success',
        reply: {
          text:
            `📊 *Today's Profit & Summary (${today.date})*\n\n` +
            `• 💰 Sales: *${curr} ${today.sales.toLocaleString()}* (${today.sales_count} entries)\n` +
            `• 📉 Expenses: *${curr} ${today.expenses.toLocaleString()}* (${today.expenses_count} entries)\n` +
            `• ${profitIcon} Net Profit Today: *${curr} ${today.net_profit.toLocaleString()}*\n\n` +
            `💼 *Live Balances:*\n` +
            `• Cash on Hand: *${curr} ${liquid.cash.toLocaleString()}*\n` +
            `• Bank Balance: *${curr} ${liquid.bank.toLocaleString()}*` +
            MENU_FOOTER,
          requires_action: false,
        },
      };
    }

    case 'MONTHLY_REPORT': {
      const m = getMonthlySummary();
      const profitIcon = m.net_profit >= 0 ? '🟢' : '🔴';
      return {
        status: 'success',
        reply: {
          text:
            `📅 *Monthly Business Report (${m.month})*\n\n` +
            `• 💰 Total Revenue: *${curr} ${m.sales.toLocaleString()}* (${m.sales_count} entries)\n` +
            `• 📉 Total Expenses: *${curr} ${m.expenses.toLocaleString()}* (${m.expenses_count} entries)\n` +
            `• ${profitIcon} Net Monthly Profit: *${curr} ${m.net_profit.toLocaleString()}*\n` +
            `• 🔥 Top Expense: *${m.top_expense_category}* (${curr} ${m.top_expense_amount.toLocaleString()})` +
            MENU_FOOTER,
          requires_action: false,
        },
      };
    }

    case 'RECEIVABLES': {
      const list = getReceivables();
      if (list.length === 0) {
        return {
          status: 'success',
          reply: {
            text: `✅ *Receivables*\n\nNo outstanding receivables — all customers are settled!${MENU_FOOTER}`,
            requires_action: false,
          },
        };
      }
      const total = list.reduce((s, p) => s + p.current_balance, 0);
      const lines = list
        .slice(0, 10)
        .map((p, i) => `${i + 1}. *${p.name}*${p.tag ? ` (${p.tag})` : ''} — *${curr} ${p.current_balance.toLocaleString()}*`)
        .join('\n');
      return {
        status: 'success',
        reply: {
          text:
            `📥 *Receivables (Who Owes Me)*\n\n${lines}\n\n` +
            `• Total Receivable: *${curr} ${total.toLocaleString()}*` +
            MENU_FOOTER,
          requires_action: false,
        },
      };
    }

    case 'PAYABLES': {
      const list = getPayables();
      if (list.length === 0) {
        return {
          status: 'success',
          reply: {
            text: `✅ *Payables*\n\nNo outstanding payables — you owe nothing!${MENU_FOOTER}`,
            requires_action: false,
          },
        };
      }
      const total = list.reduce((s, p) => s + Math.abs(p.current_balance), 0);
      const lines = list
        .slice(0, 10)
        .map((p, i) => `${i + 1}. *${p.name}*${p.tag ? ` (${p.tag})` : ''} — *${curr} ${Math.abs(p.current_balance).toLocaleString()}*`)
        .join('\n');
      return {
        status: 'success',
        reply: {
          text:
            `📤 *Payables (Who I Owe)*\n\n${lines}\n\n` +
            `• Total Payable: *${curr} ${total.toLocaleString()}*` +
            MENU_FOOTER,
          requires_action: false,
        },
      };
    }

    case 'PENDING_INVOICES': {
      const invoices = getPendingInvoices();
      if (invoices.length === 0) {
        return {
          status: 'success',
          reply: {
            text: `✅ *Pending Invoices*\n\nAll invoices are paid! No pending or overdue bills.${MENU_FOOTER}`,
            requires_action: false,
          },
        };
      }
      const total = invoices.reduce((s, inv) => s + inv.amount, 0);
      const lines = invoices
        .map((inv) => {
          const badge = inv.status === 'OVERDUE' ? '🔴 OVERDUE' : '🟡 PENDING';
          return `• *${inv.invoice_number}* — ${inv.client} | *${curr} ${inv.amount.toLocaleString()}* (${badge}, Due: ${inv.due_date})`;
        })
        .join('\n');
      return {
        status: 'success',
        reply: {
          text:
            `🧾 *Pending & Overdue Invoices (${invoices.length})*\n\n${lines}\n\n` +
            `• Total Pending Value: *${curr} ${total.toLocaleString()}*` +
            MENU_FOOTER,
          requires_action: false,
        },
      };
    }

    case 'RECENT_TX': {
      const rows = getRecentTransactions(5) as Array<{
        description: string;
        debit: number;
        credit: number;
        account_type: string;
        date: string;
      }>;
      if (rows.length === 0) {
        return {
          status: 'success',
          reply: {
            text: `📋 *Recent Transactions*\n\nNo transactions recorded yet.${MENU_FOOTER}`,
            requires_action: false,
          },
        };
      }
      const lines = rows
        .map((r, i) => {
          const isRev = r.account_type === 'REVENUE';
          const amt = isRev ? r.credit : r.debit;
          const icon = isRev ? '🟢 +' : '🔴 -';
          const d = r.date ? r.date.slice(0, 10) : '';
          return `${i + 1}. ${icon}${curr} ${amt.toLocaleString()} — ${r.description} _(${d})_`;
        })
        .join('\n');
      return {
        status: 'success',
        reply: {
          text: `📋 *Recent Transactions (Last 5)*\n\n${lines}${MENU_FOOTER}`,
          requires_action: false,
        },
      };
    }

    case 'PARTY_LOOKUP': {
      if (partyName) {
        return buildPartyStatementReply(partyName, curr);
      }
      // Ask user for party name via session state
      const sessionId = 'ses_' + Date.now().toString(36);
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
      db.prepare(`
        INSERT OR REPLACE INTO agent_sessions (id, user_identifier, state, pending_payload, expires_at)
        VALUES (?, ?, 'AWAITING_CONFIRMATION', ?, ?)
      `).run(sessionId, userId, JSON.stringify({ action: 'PARTY_LOOKUP' }), expiresAt);

      return {
        status: 'clarification_needed',
        reply: {
          text: `🔍 *Party Balance Lookup*\n\nWhich contact's ledger would you like to check? Reply with their name (e.g., *Bilal*, *Pixel Studio*, *NovaTech*):`,
          requires_action: true,
        },
      };
    }

    case 'HELP_SHORTCUTS': {
      return {
        status: 'success',
        reply: {
          text:
            `📖 *Entry Guide & Quick Shortcuts*\n\n` +
            `⚡ *1-Second Shortcuts:*\n` +
            `• \`+5000 ali bank\` → Record Income (Bank)\n` +
            `• \`-1200 petrol\` → Record Expense (Cash)\n` +
            `• \`bal bilal\` → Check Party Balance\n` +
            `• \`undo\` → Reverse last entry\n` +
            `• \`menu\` or \`0\` → Open Main Menu\n\n` +
            `💬 *Natural Language Examples:*\n` +
            `• *"Paid 1500 cash for electricity bill"*\n` +
            `• *"Received 10k from Ali via bank"*\n` +
            `• *"Sold 5000 goods to Bilal on credit"*\n` +
            `• *"What are today's sales?"*` +
            MENU_FOOTER,
          requires_action: false,
        },
      };
    }

    case 'GENERAL_SUMMARY':
    default: {
      const kpis = getDashboardKpis();
      const liquid = getCashAndBankBalances();
      return {
        status: 'success',
        reply: {
          text:
            `📊 *Overall Business Finance Summary*\n\n` +
            `• 💰 *Total Revenue:* ${curr} ${kpis.total_revenue.value.toLocaleString()}\n` +
            `• 📉 *Total Expenses:* ${curr} ${kpis.total_expenses.value.toLocaleString()}\n` +
            `• 🟢 *Net Profit:* ${curr} ${kpis.net_profit.value.toLocaleString()}\n` +
            `• ⏳ *Pending Invoices:* ${kpis.pending_invoices.count} (${curr} ${kpis.pending_invoices.total_value.toLocaleString()})\n` +
            `• 💵 *Cash:* ${curr} ${liquid.cash.toLocaleString()} | 🏦 *Bank:* ${curr} ${liquid.bank.toLocaleString()}` +
            MENU_FOOTER,
          requires_action: false,
        },
      };
    }
  }
}

const MENU_OPTION_TO_QUERY: Record<number, QueryType> = {
  1: 'TODAY_SALES',
  2: 'TODAY_EXPENSES',
  3: 'TODAY_SUMMARY',
  4: 'MONTHLY_REPORT',
  5: 'RECEIVABLES',
  6: 'PAYABLES',
  7: 'PENDING_INVOICES',
  8: 'RECENT_TX',
  9: 'PARTY_LOOKUP',
  10: 'HELP_SHORTCUTS',
};

export async function handleWhatsAppMessage(inbound: WhatsAppAgentInbound): Promise<WhatsAppAgentOutbound> {
  const db = getDb();
  const curr = getCurrencySymbol();
  const userId = inbound.sender.user_identifier || inbound.sender.user_id || 'default_user';
  const text = inbound.content.text || '';
  const now = new Date();

  // 1. Check existing active session for this user
  const session = db.prepare(`
    SELECT * FROM agent_sessions
    WHERE user_identifier = ? AND expires_at > ?
    ORDER BY updated_at DESC
    LIMIT 1
  `).get(userId, now.toISOString()) as SessionRow | undefined;

  // 1A. Handle Multi-step Disambiguation (e.g., resolving 2 Bilals) — highest priority!
  if (session && session.state === 'AWAITING_DISAMBIGUATION' && session.pending_payload) {
    const payload = JSON.parse(session.pending_payload);
    const trimmed = text.trim();
    const chosenIndex = parseInt(trimmed, 10);

    if (!isNaN(chosenIndex) && chosenIndex > 0 && chosenIndex <= payload.candidates.length) {
      const selectedParty = payload.candidates[chosenIndex - 1];

      const tx = recordLedgerTransaction({
        type: payload.type || 'EXPENSE',
        amount: payload.amount,
        category: payload.category || 'Misc',
        payment_method: payload.payment_method || 'CASH',
        party_id: selectedParty.id,
        party_name: selectedParty.name + (selectedParty.tag ? ` (${selectedParty.tag})` : ''),
        description: `${payload.type}: ${curr} ${payload.amount} with ${selectedParty.name} (${selectedParty.tag || 'General'})`,
        source_channel: 'WHATSAPP_TEXT',
        raw_input: text,
      });

      db.prepare('DELETE FROM agent_sessions WHERE user_identifier = ?').run(userId);

      return {
        status: 'success',
        reply: {
          text:
            `✅ *Entry Confirmed*\n\n` +
            `• Party: *${selectedParty.name}${selectedParty.tag ? ` (${selectedParty.tag})` : ''}*\n` +
            `• Amount: *${curr} ${payload.amount.toLocaleString()}*\n` +
            `• Category: *${payload.category}*\n` +
            `• Type: *${payload.type}*\n\n` +
            `Transaction #${tx.txId.substring(0, 8)} recorded successfully in your Ledger.`,
          requires_action: false,
        },
        recorded_transaction: tx,
      };
    } else if (/^(0|menu|cancel)$/i.test(trimmed)) {
      db.prepare('DELETE FROM agent_sessions WHERE user_identifier = ?').run(userId);
      return {
        status: 'success',
        reply: { text: buildWelcomeMenuText(), requires_action: false },
      };
    } else {
      return {
        status: 'clarification_needed',
        reply: {
          text: `⚠️ Please enter a valid number (1 to ${payload.candidates.length}) to select the intended party, or reply *cancel*.`,
          requires_action: true,
        },
      };
    }
  }

  // 1B. Handle Party Lookup prompt (from Menu Option 9)
  if (session && session.state === 'AWAITING_CONFIRMATION' && session.pending_payload) {
    const payload = JSON.parse(session.pending_payload);
    if (payload.action === 'PARTY_LOOKUP') {
      db.prepare('DELETE FROM agent_sessions WHERE user_identifier = ?').run(userId);
      const trimmed = text.trim();
      if (/^(0|menu|cancel)$/i.test(trimmed)) {
        return {
          status: 'success',
          reply: { text: buildWelcomeMenuText(), requires_action: false },
        };
      }
      return buildPartyStatementReply(trimmed, curr);
    }
  }

  // 2. Load known parties dynamically from DB for Zero-AI fuzzy matching
  const knownParties = getAllParties().map((p) => p.name);

  // 2B. Handle Receipt / Bill Image Uploads with Free Local OCR + Blur Detection
  if (inbound.type === 'image' && inbound.content.media_base64) {
    const ocr = await analyzeReceiptImage(inbound.content.media_base64, inbound.content.mime_type);

    if (!ocr.ok) {
      return {
        status: 'clarification_needed',
        reply: {
          text: `${ocr.userMessage || '⚠️ Receipt image was unclear. Please rescan and resend.'}${MENU_FOOTER}`,
          requires_action: true,
        },
      };
    }

    // Feed OCR text + optional user caption into Zero-AI classifier to detect category/payment/type
    const combinedText = [inbound.content.text, ocr.vendorName, ocr.rawText].filter(Boolean).join(' ');
    const classified = await parseWithGemini({ text: combinedText }, { knownParties });

    const amount = ocr.extractedTotal!;
    const txType = classified.type === 'INCOME' ? 'INCOME' : 'EXPENSE';
    const category = classified.category && classified.category !== 'Sales' ? classified.category : 'Misc';
    const paymentMethod = classified.payment_method || 'CASH';
    const vendorLabel = ocr.vendorName || classified.party_name || 'Receipt Vendor';

    const tx = recordLedgerTransaction({
      type: txType,
      amount,
      category,
      payment_method: paymentMethod,
      description: `Receipt Scan: ${vendorLabel} (${category})`,
      source_channel: 'WHATSAPP_IMAGE',
      raw_input: (ocr.rawText || '').slice(0, 500),
    });

    // Save receipt metadata into receipts table
    try {
      db.prepare(`
        INSERT INTO receipts (id, transaction_id, file_path, file_hash, ocr_raw_text, extracted_total)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        'rcpt_' + crypto.randomUUID(),
        tx.txId,
        ocr.filePath || '',
        ocr.fileHash || '',
        ocr.rawText || '',
        amount
      );
    } catch (err) {
      console.warn('⚠️ Could not save receipt metadata row:', err);
    }

    return {
      status: 'success',
      reply: {
        text:
          `📸 *Receipt Scanned & Recorded!*\n\n` +
          `• *Vendor:* ${vendorLabel}\n` +
          `• *Amount:* *${curr} ${amount.toLocaleString()}*\n` +
          `• *Category:* ${category}\n` +
          `• *Payment:* ${paymentMethod}\n` +
          `• *OCR Quality:* ${ocr.confidence}% confidence (Sharpness: ${ocr.sharpnessScore})\n` +
          `• *Tx ID:* #${tx.txId.substring(0, 8)}\n\n` +
          `Your live dashboard has been updated. _Reply *undo* to reverse or *0* for menu._`,
        requires_action: false,
      },
      recorded_transaction: tx,
    };
  }

  // 3. Parse incoming message with Zero-AI Engine (instant, free) or Gemini hybrid fallback
  const extracted = await parseWithGemini(
    {
      text: inbound.content.text,
      audioBase64: inbound.content.media_base64 && inbound.type === 'audio' ? inbound.content.media_base64 : undefined,
      imageBase64: inbound.content.media_base64 && inbound.type === 'image' ? inbound.content.media_base64 : undefined,
      mimeType: inbound.content.mime_type,
    },
    { knownParties }
  );

  // 4. Handle Greeting / Main Welcome Menu (10 Options)
  if (extracted.intent === 'GREETING') {
    return {
      status: 'success',
      reply: {
        text: buildWelcomeMenuText(),
        requires_action: false,
      },
    };
  }

  // 5. Handle Direct Menu Selection (1–10)
  if (extracted.intent === 'MENU_ACTION' && extracted.menu_option) {
    const queryType = MENU_OPTION_TO_QUERY[extracted.menu_option];
    if (queryType) {
      return executeQueryReport(queryType, curr, userId);
    }
  }

  // 6. Handle Undo Last Entry
  if (extracted.intent === 'UNDO') {
    const undone = undoLastTransaction();
    if (!undone) {
      return {
        status: 'success',
        reply: {
          text: `ℹ️ No recent transaction found to undo.${MENU_FOOTER}`,
          requires_action: false,
        },
      };
    }
    return {
      status: 'success',
      reply: {
        text: `↩️ *Last Entry Undone*\n\nRemoved: _${undone.description}_ (#${undone.id.substring(0, 8)})${MENU_FOOTER}`,
        requires_action: false,
      },
    };
  }

  // 7. Handle Financial Questions (Natural Language Q&A)
  if (extracted.intent === 'QUESTION') {
    const queryType = extracted.query_type || (extracted.party_name ? 'PARTY_LOOKUP' : 'GENERAL_SUMMARY');
    return executeQueryReport(queryType, curr, userId, extracted.party_name);
  }

  // 8. Handle Transactions
  if (extracted.intent === 'TRANSACTION') {
    if (!extracted.amount || extracted.amount <= 0) {
      return {
        status: 'clarification_needed',
        reply: {
          text: `⚠️ I could not recognize the amount. Please specify the amount, e.g.: *"Paid 500 for tea"* or *"+5000 ali bank"*.${MENU_FOOTER}`,
          requires_action: true,
        },
      };
    }

    let targetPartyId: string | undefined;
    let targetPartyName = extracted.party_name;

    if (extracted.party_name) {
      const matches = findPartiesByName(extracted.party_name);

      if (matches.length > 1) {
        const sessionId = 'ses_' + Date.now().toString(36);
        const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

        db.prepare('DELETE FROM agent_sessions WHERE user_identifier = ?').run(userId);
        db.prepare(`
          INSERT INTO agent_sessions (id, user_identifier, state, pending_payload, expires_at)
          VALUES (?, ?, 'AWAITING_DISAMBIGUATION', ?, ?)
        `).run(
          sessionId,
          userId,
          JSON.stringify({
            amount: extracted.amount,
            type: extracted.type,
            category: extracted.category,
            payment_method: extracted.payment_method,
            candidates: matches,
          }),
          expiresAt
        );

        const optionsText = matches
          .map((m, idx) => `${idx + 1}️⃣ *${m.name}* (${m.tag || 'General'}) — Current Bal: ${curr} ${m.current_balance.toLocaleString()}`)
          .join('\n');

        return {
          status: 'clarification_needed',
          reply: {
            text: `⚠️ *Multiple contacts found for "${extracted.party_name}"*:\n\n${optionsText}\n\n*Which one do you mean?* (Reply *1* to *${matches.length}*)`,
            requires_action: true,
            suggested_actions: matches.map((_, i) => String(i + 1)),
          },
        };
      } else if (matches.length === 1) {
        targetPartyId = matches[0].id;
        targetPartyName = matches[0].name + (matches[0].tag ? ` (${matches[0].tag})` : '');
      } else {
        const newParty = createParty(extracted.party_name, '', 'Client');
        targetPartyId = newParty.id;
      }
    }

    const tx = recordLedgerTransaction({
      type: extracted.type || 'EXPENSE',
      amount: extracted.amount,
      category: extracted.category || 'Misc',
      payment_method: extracted.payment_method || 'CASH',
      party_id: targetPartyId,
      party_name: targetPartyName,
      description: `${extracted.type}: ${curr} ${extracted.amount} (${extracted.category})${targetPartyName ? ' - ' + targetPartyName : ''}`,
      source_channel: inbound.type === 'audio' ? 'WHATSAPP_VOICE' : inbound.type === 'image' ? 'WHATSAPP_IMAGE' : 'WHATSAPP_TEXT',
      raw_input: text,
    });

    const typeEmoji = extracted.type === 'INCOME' || extracted.type === 'CREDIT_SALE' ? '💰' : '📉';

    return {
      status: 'success',
      reply: {
        text:
          `✅ *Entry Recorded in Ledger*\n\n` +
          `${typeEmoji} *Type:* ${extracted.type}\n` +
          `• *Amount:* *${curr} ${extracted.amount.toLocaleString()}*\n` +
          `• *Category:* ${extracted.category}\n` +
          `• *Payment:* ${extracted.payment_method}\n` +
          `${targetPartyName ? `• *Party:* ${targetPartyName}\n` : ''}` +
          `• *Tx ID:* #${tx.txId.substring(0, 8)}\n\n` +
          `Your live dashboard has been updated. _Reply *undo* to reverse or *0* for menu._`,
        requires_action: false,
      },
      recorded_transaction: tx,
    };
  }

  return {
    status: 'success',
    reply: {
      text: `Received: "${text}". Send an expense/sale or reply *menu* to see all 10 options!`,
      requires_action: false,
    },
  };
}
