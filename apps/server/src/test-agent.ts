import sharp from 'sharp';
import { handleWhatsAppMessage } from './whatsapp/agentGateway.js';
import { terminateOcrWorker } from './ai/receiptOcr.js';
import { getDashboardKpis } from './ledger/engine.js';
import { seedDatabase } from './db/seed.js';
import { config } from './config.js';

let passed = 0;
let failed = 0;

function assert(name: string, condition: boolean, detail?: string) {
  if (condition) {
    passed++;
    console.log(`✅ PASS: ${name}`);
  } else {
    failed++;
    console.error(`❌ FAIL: ${name}${detail ? ' — ' + detail : ''}`);
  }
}

async function send(text: string, userId = 'test_user_001') {
  return handleWhatsAppMessage({
    message_id: 'test_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    timestamp: Date.now(),
    sender: { user_id: userId, display_name: 'Shopkeeper' },
    type: 'text',
    content: { text },
  });
}

async function runTestSuite() {
  console.log('🧪 =================================================');
  console.log('🚀 W2L Zero-AI High-Scale & 10-Menu Test Suite');
  console.log('====================================================\n');

  seedDatabase();

  console.log(`🔑 Mode: ${config.geminiApiKey ? 'Hybrid Gemini + Zero-AI' : '100% Free Zero-AI Engine'}`);
  console.log(`📡 WhatsApp Key: ${config.whatsappAgentApiKey ? 'Configured' : 'Default'}\n`);

  // 1. Greeting -> 10-option Assalam-o-Alaikum Welcome Menu
  const rGreet = await send('Assalam-o-Alaikum');
  assert('Greeting shows Assalam-o-Alaikum 10-option menu', rGreet.status === 'success' && rGreet.reply.text.includes('1️⃣') && rGreet.reply.text.includes('🔟'));

  // 2. Test all 10 Menu Options (1..10)
  const menuChecks: Array<[string, string]> = [
    ['1', "Today's Sales"],
    ['2', "Today's Expenses"],
    ['3', "Today's Profit & Summary"],
    ['4', 'Monthly Business Report'],
    ['5', 'Receivables'],
    ['6', 'Payables'],
    ['7', 'Pending'],
    ['8', 'Recent Transactions'],
    ['9', 'Party Balance Lookup'],
    ['10', 'Entry Guide & Quick Shortcuts'],
  ];

  for (const [opt, expectedText] of menuChecks) {
    const res = await send(opt);
    assert(`Menu Option ${opt} (${expectedText})`, res.reply.text.includes(expectedText), res.reply.text.slice(0, 100));
    // If Option 9 opened party lookup session, test replying with a party name!
    if (opt === '9') {
      const lookupRes = await send('Pixel Studio');
      assert('Menu Option 9 follow-up party lookup (Pixel Studio)', lookupRes.status === 'success' && lookupRes.reply.text.includes('Pixel Studio'));
    }
  }

  // 3. Natural Language Queries (English + Roman Urdu)
  const rTodaySale = await send('aaj ki sale kitni hui?');
  assert('Roman Urdu query ("aaj ki sale kitni hui?")', rTodaySale.reply.text.includes("Today's Sales"));

  const rWhoOwes = await send('who owes me money?');
  assert('English query ("who owes me money?")', rWhoOwes.reply.text.includes('Receivables'));

  const rBalShortcut = await send('bal novatech');
  assert('Shortcut query ("bal novatech")', rBalShortcut.reply.text.includes('NovaTech'));

  // 4. Power-User Shortcuts (+ / -)
  const rPlus = await send('+5000 pixel bank');
  assert('Power-user income shortcut ("+5000 pixel bank")', rPlus.status === 'success' && rPlus.reply.text.includes('INCOME') && rPlus.reply.text.includes('BANK') && rPlus.reply.text.includes('5,000'));

  const rMinus = await send('-800 chai');
  assert('Power-user expense shortcut ("-800 chai")', rMinus.status === 'success' && rMinus.reply.text.includes('EXPENSE') && rMinus.reply.text.includes('Entertainment'));

  // 5. Undo Last Entry
  const rUndo = await send('undo');
  assert('Undo last transaction ("undo")', rUndo.status === 'success' && rUndo.reply.text.includes('Last Entry Undone'));

  // 6. Roman Urdu Credit Sale + Dynamic New Party Creation
  const rUrduCredit = await send('Hamza ko 2.5k udhar diya');
  assert('Roman Urdu credit sale + new party ("Hamza ko 2.5k udhar diya")', rUrduCredit.status === 'success' && rUrduCredit.reply.text.includes('CREDIT_SALE') && rUrduCredit.reply.text.includes('2,500') && rUrduCredit.reply.text.includes('Hamza'));
  await send('undo'); // clean up test tx

  // 7. Fuzzy Typo Matching + Disambiguation Flow ("bilaal" -> 2 Bilals -> reply "1")
  const rFuzzy = await send('Give 1500 to Bilaal');
  assert('Fuzzy party typo ("Bilaal") triggers 2-Bilal disambiguation', rFuzzy.status === 'clarification_needed' && rFuzzy.reply.text.includes('Multiple contacts found'));

  if (rFuzzy.status === 'clarification_needed') {
    const rPick = await send('1');
    assert('Disambiguation reply "1" commits transaction (no clash with Menu 1)', rPick.status === 'success' && rPick.reply.text.includes('Entry Confirmed') && rPick.reply.text.includes('Bilal'));
    await send('undo'); // clean up test tx
  }

  // Clean up +5000 test tx
  await send('undo');

  // 8. Receipt OCR Tests: Clear Receipt vs. Blurry Receipt
  const receiptSvg = `
    <svg width="800" height="500" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#ffffff"/>
      <text x="60" y="90" font-family="Arial, sans-serif" font-size="42" font-weight="bold" fill="#000000">SHELL PETROL STATION</text>
      <text x="60" y="150" font-family="Arial, sans-serif" font-size="28" fill="#111111">Date: 28-11-2026   Cash Receipt</text>
      <text x="60" y="230" font-family="Arial, sans-serif" font-size="30" fill="#111111">Super Petrol Fuel 15L       Rs 3,450</text>
      <line x1="60" y1="280" x2="740" y2="280" stroke="#000000" stroke-width="3"/>
      <text x="60" y="350" font-family="Arial, sans-serif" font-size="40" font-weight="bold" fill="#000000">Grand Total: Rs 3,450</text>
      <text x="60" y="420" font-family="Arial, sans-serif" font-size="24" fill="#222222">Thank you for visiting</text>
    </svg>
  `;

  const clearPng = await sharp(Buffer.from(receiptSvg)).png().toBuffer();
  const blurryPng = await sharp(clearPng).blur(12).png().toBuffer();

  const rBlurry = await handleWhatsAppMessage({
    message_id: 'test_img_blurry',
    timestamp: Date.now(),
    sender: { user_id: 'test_user_001', display_name: 'Shopkeeper' },
    type: 'image',
    content: {
      text: '',
      mime_type: 'image/png',
      media_base64: blurryPng.toString('base64'),
    },
  });
  assert(
    'Blurry receipt image is rejected with rescan prompt',
    rBlurry.status === 'clarification_needed' && /blurry|rescan/i.test(rBlurry.reply.text),
    rBlurry.reply.text.slice(0, 120)
  );

  const rClear = await handleWhatsAppMessage({
    message_id: 'test_img_clear',
    timestamp: Date.now(),
    sender: { user_id: 'test_user_001', display_name: 'Shopkeeper' },
    type: 'image',
    content: {
      text: '',
      mime_type: 'image/png',
      media_base64: clearPng.toString('base64'),
    },
  });
  assert(
    'Clear receipt image OCR extracts Rs 3,450 + Shell Petrol + Utilities',
    rClear.status === 'success' &&
      rClear.reply.text.includes('3,450') &&
      rClear.reply.text.includes('Utilities') &&
      rClear.reply.text.includes('Receipt Scanned'),
    rClear.reply.text.slice(0, 160)
  );
  if (rClear.status === 'success') {
    await send('undo'); // clean up test receipt tx
  }

  await terminateOcrWorker();

  const kpis = getDashboardKpis();
  console.log('\n====================================================');
  console.log(`📊 Test Summary: ${passed} passed, ${failed} failed`);
  console.log(`💰 Live Ledger — Revenue: Rs ${kpis.total_revenue.value.toLocaleString()} | Expenses: Rs ${kpis.total_expenses.value.toLocaleString()} | Net Profit: Rs ${kpis.net_profit.value.toLocaleString()}`);
  console.log('====================================================');

  if (failed > 0) {
    process.exit(1);
  }
}

runTestSuite().catch((err) => {
  console.error(err);
  process.exit(1);
});
