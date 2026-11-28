export type QueryType =
  | 'TODAY_SALES'
  | 'TODAY_EXPENSES'
  | 'TODAY_SUMMARY'
  | 'MONTHLY_REPORT'
  | 'RECEIVABLES'
  | 'PAYABLES'
  | 'PENDING_INVOICES'
  | 'RECENT_TX'
  | 'PARTY_LOOKUP'
  | 'HELP_SHORTCUTS'
  | 'GENERAL_SUMMARY';

export interface ExtractedFinancialIntent {
  intent: 'TRANSACTION' | 'QUESTION' | 'CLARIFICATION' | 'GREETING' | 'MENU_ACTION' | 'UNDO';
  type?: 'INCOME' | 'EXPENSE' | 'TRANSFER' | 'CREDIT_SALE' | 'CREDIT_PURCHASE';
  amount?: number;
  category?: string;
  party_name?: string;
  payment_method?: 'CASH' | 'BANK' | 'CREDIT_UDHAR';
  notes?: string;
  question_query?: string;
  query_type?: QueryType;
  menu_option?: number;
  confidence: number;
}

export interface ZeroAiContext {
  knownParties?: string[];
}

// Stopwords that should never be mistaken for a person/party name
const PARTY_STOPWORDS = new Set([
  'cash', 'bank', 'online', 'transfer', 'easypaisa', 'jazzcash', 'raast', 'sadapay', 'nayapay',
  'credit', 'udhar', 'udhaar', 'naqad', 'petrol', 'fuel', 'diesel', 'tea', 'chai', 'food', 'lunch',
  'dinner', 'breakfast', 'bill', 'electricity', 'bijli', 'gas', 'water', 'internet', 'wifi', 'rent',
  'kiraya', 'salary', 'tankhwa', 'software', 'figma', 'cloud', 'hosting', 'ads', 'marketing', 'google',
  'facebook', 'meta', 'stationery', 'paper', 'office', 'goods', 'stock', 'maal', 'inventory', 'shop',
  'dukan', 'today', 'aaj', 'aj', 'kal', 'yesterday', 'month', 'mahina', 'sale', 'sales', 'income',
  'expense', 'kharcha', 'kharch', 'profit', 'munafa', 'balance', 'summary', 'report', 'hisab', 'khata',
  'rs', 'pkr', 'usd', 'rupees', 'rupay', 'paid', 'received', 'recieved', 'gave', 'give', 'sent', 'got',
  'diya', 'diye', 'liya', 'liye', 'mila', 'mile', 'bheja', 'bheje', 'wasool', 'bought', 'sold', 'for',
  'from', 'to', 'se', 'ko', 'ka', 'ki', 'ke', 'me', 'mein', 'on', 'via', 'by', 'in', 'my', 'the', 'a', 'an',
  'customer', 'client', 'vendor', 'supplier', 'shopkeeper', 'freelancer', 'developer', 'courier', 'delivery',
]);

// Lightweight Levenshtein distance for typo-tolerant fuzzy party matching (zero dependencies)
function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  const dp: number[] = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = i - 1;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[b.length];
}

function normalizeText(raw: string): string {
  return raw
    .replace(/\u200B/g, '')
    .replace(/[،؛؟]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractAmount(lower: string): number {
  // 1. Lakh / Lac (e.g., "1.5 lakh", "2 lac")
  const lakhMatch = lower.match(/(\d+(?:\.\d+)?)\s*(?:lakh|lac|lakhs)\b/i);
  if (lakhMatch) {
    return Math.round(parseFloat(lakhMatch[1]) * 100000);
  }

  // 2. Thousands ("5k", "2.5 k", "5 hazaar", "3 hazar")
  const kMatch = lower.match(/(\d+(?:\.\d+)?)\s*(?:k|hazaar|hazar)\b/i);
  if (kMatch) {
    return Math.round(parseFloat(kMatch[1]) * 1000);
  }

  // 3. Standard currency or plain numbers ("Rs 5,000", "PKR 1200", "$200", "5000")
  const numMatch = lower.match(/(?:rs\.?|pkr|\$|rupees?)?\s*(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)/i);
  if (numMatch) {
    return parseFloat(numMatch[1].replace(/,/g, ''));
  }

  return 0;
}

function matchPartyName(text: string, knownParties: string[] = []): string | undefined {
  const lower = text.toLowerCase();

  // Stage A: Exact or substring match against known DB parties (longest name first)
  const uniqueKnown = Array.from(new Set(knownParties.filter(Boolean))).sort((a, b) => b.length - a.length);
  for (const party of uniqueKnown) {
    const pLower = party.toLowerCase();
    // Match full party name or first word (e.g. "pixel" matches "Pixel Studio")
    const firstWord = pLower.split(/\s+/)[0];
    const fullRegex = new RegExp(`\\b${pLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    if (fullRegex.test(lower)) {
      return party;
    }
    if (firstWord.length >= 3 && !PARTY_STOPWORDS.has(firstWord)) {
      const firstWordRegex = new RegExp(`\\b${firstWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      if (firstWordRegex.test(lower)) {
        return firstWord.charAt(0).toUpperCase() + firstWord.slice(1);
      }
    }
  }

  // Stage B: Fuzzy match against known DB parties (tolerates 1 typo for words >= 4 chars)
  const tokens = lower.replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((t) => t.length >= 4 && !PARTY_STOPWORDS.has(t));
  for (const token of tokens) {
    for (const party of uniqueKnown) {
      const firstWord = party.toLowerCase().split(/\s+/)[0];
      if (firstWord.length >= 4 && levenshtein(token, firstWord) <= 1) {
        return firstWord.charAt(0).toUpperCase() + firstWord.slice(1);
      }
    }
  }

  // Stage C: Dynamic extraction of NEW party names using English & Roman Urdu prepositions
  // e.g., "to Hamza", "from Usman", "Hamza ko", "Usman se"
  const prepPatterns = [
    /\b(?:to|from)\s+([a-z][a-z0-9_]{2,}(?:\s+[a-z][a-z0-9_]{2,})?)/i,
    /\b([a-z][a-z0-9_]{2,})\s+(?:ko|se|ka|ki|ke)\b/i,
  ];

  for (const pattern of prepPatterns) {
    const match = text.match(pattern);
    if (match && match[1]) {
      const candidateWords = match[1]
        .trim()
        .split(/\s+/)
        .filter((w) => !PARTY_STOPWORDS.has(w.toLowerCase()) && !/^\d/.test(w));
      if (candidateWords.length > 0) {
        return candidateWords
          .slice(0, 2)
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
          .join(' ');
      }
    }
  }

  return undefined;
}

function classifyCategory(lower: string, txType: string): string {
  if (txType === 'INCOME' || txType === 'CREDIT_SALE') {
    return 'Sales';
  }

  const rules: Array<{ category: string; keywords: string[] }> = [
    {
      category: 'Utilities',
      keywords: ['petrol', 'fuel', 'diesel', 'bill', 'electric', 'electricity', 'bijli', 'gas', 'water', 'pani', 'internet', 'wifi', 'rent', 'kiraya', 'mobile', 'load', 'balance'],
    },
    {
      category: 'Software',
      keywords: ['software', 'figma', 'cloud', 'hosting', 'domain', 'server', 'aws', 'subscription', 'saas', 'tool', 'api', 'app'],
    },
    {
      category: 'Marketing',
      keywords: ['ads', 'ad', 'marketing', 'google ads', 'facebook', 'meta', 'boost', 'promo', 'banner', 'flyer', 'campaign'],
    },
    {
      category: 'Contractors',
      keywords: ['developer', 'freelancer', 'salary', 'tankhwa', 'wages', 'mazdoori', 'courier', 'delivery', 'rider', 'contractor', 'electrician', 'plumber', 'staff'],
    },
    {
      category: 'Entertainment',
      keywords: ['food', 'tea', 'chai', 'lunch', 'dinner', 'breakfast', 'nashta', 'khana', 'coffee', 'snacks', 'biryani', 'guest', 'mehman'],
    },
    {
      category: 'Inventory',
      keywords: ['stock', 'maal', 'goods', 'inventory', 'purchase', 'wholesale', 'cloth', 'kapra', 'items', 'supplier', 'raw material'],
    },
  ];

  for (const rule of rules) {
    for (const kw of rule.keywords) {
      if (lower.includes(kw)) {
        return rule.category;
      }
    }
  }

  return 'Misc';
}

function detectPaymentMethod(lower: string, isCredit: boolean): 'CASH' | 'BANK' | 'CREDIT_UDHAR' {
  if (isCredit) return 'CREDIT_UDHAR';
  if (
    /\b(bank|online|transfer|transferred|easypaisa|jazzcash|raast|sadapay|nayapay|ibft|cheque|check|card|upi)\b/i.test(lower)
  ) {
    return 'BANK';
  }
  return 'CASH';
}

export function parseWithZeroAi(rawText: string, context: ZeroAiContext = {}): ExtractedFinancialIntent {
  const text = normalizeText(rawText);
  const lower = text.toLowerCase();

  if (!text) {
    return { intent: 'CLARIFICATION', confidence: 0.2 };
  }

  // 1. Greetings & Main Menu Triggers
  if (/^(hi|hello|hey|salam|salaam|assalam[\s-]*o?[\s-]*alaikum|aoa|adaab|menu|help|start|0|home)\b/i.test(lower)) {
    return {
      intent: 'GREETING',
      confidence: 0.99,
    };
  }

  // 2. Undo Last Entry Shortcut
  if (/^(undo|cancel last|delete last|wapas|reverse last)\b/i.test(lower)) {
    return {
      intent: 'UNDO',
      confidence: 0.98,
    };
  }

  // 3. Direct Welcome Menu Number Selection (1 to 10)
  if (/^(10|[1-9])$/.test(lower)) {
    return {
      intent: 'MENU_ACTION',
      menu_option: parseInt(lower, 10),
      confidence: 0.99,
    };
  }

  // 4. Power-User Shortcuts: "+5000 ali bank" or "-1200 petrol"
  if (/^[+-]\s*\d/.test(lower)) {
    const isPlus = lower.startsWith('+');
    const amount = extractAmount(lower.slice(1));
    const partyName = matchPartyName(text, context.knownParties);
    const isCredit = /\b(udhar|udhaar|credit)\b/i.test(lower);
    const txType = isCredit
      ? (isPlus ? 'CREDIT_SALE' : 'CREDIT_PURCHASE')
      : (isPlus ? 'INCOME' : 'EXPENSE');

    return {
      intent: 'TRANSACTION',
      type: txType,
      amount,
      category: classifyCategory(lower, txType),
      party_name: partyName,
      payment_method: detectPaymentMethod(lower, isCredit),
      notes: text,
      confidence: 0.98,
    };
  }

  // 5. Fast-Path Party Balance Shortcut: "bal bilal", "khata ali", "hisab pixel"
  if (/^(bal|balance|khata|hisab|ledger|statement)\s+.+/i.test(lower)) {
    const remainder = text.replace(/^(bal|balance|khata|hisab|ledger|statement)\s+/i, '').trim();
    const partyName = matchPartyName(remainder, context.knownParties) || remainder;
    return {
      intent: 'QUESTION',
      query_type: 'PARTY_LOOKUP',
      party_name: partyName,
      question_query: text,
      confidence: 0.97,
    };
  }

  // 6. Natural Language Financial Queries (English + Roman Urdu)
  const isToday = /\b(today|aaj|aj|todays|today's)\b/i.test(lower);
  const isMonthly = /\b(month|monthly|mahina|mahine|this month|is mahine)\b/i.test(lower);

  if (isToday && /\b(sale|sales|income|revenue|aamdani|kamai|bikri)\b/i.test(lower)) {
    return { intent: 'QUESTION', query_type: 'TODAY_SALES', question_query: text, confidence: 0.96 };
  }
  if (isToday && /\b(expense|expenses|kharcha|kharch|spend|spending)\b/i.test(lower)) {
    return { intent: 'QUESTION', query_type: 'TODAY_EXPENSES', question_query: text, confidence: 0.96 };
  }
  if (isToday && /\b(profit|munafa|summary|report|hisab|status)\b/i.test(lower)) {
    return { intent: 'QUESTION', query_type: 'TODAY_SUMMARY', question_query: text, confidence: 0.96 };
  }
  if (isMonthly && /\b(report|summary|hisab|sale|sales|profit|munafa|expense|kharcha)\b/i.test(lower)) {
    return { intent: 'QUESTION', query_type: 'MONTHLY_REPORT', question_query: text, confidence: 0.96 };
  }
  if (/\b(who owes|receivable|receivables|udhar lena|paise lene|kis se lene|lena hai|customers owe)\b/i.test(lower)) {
    return { intent: 'QUESTION', query_type: 'RECEIVABLES', question_query: text, confidence: 0.96 };
  }
  if (/\b(who i owe|payable|payables|paise dene|kis ko dene|dena hai|i owe)\b/i.test(lower)) {
    return { intent: 'QUESTION', query_type: 'PAYABLES', question_query: text, confidence: 0.96 };
  }
  if (/\b(pending invoice|pending invoices|overdue|pending bills?|unpaid bills?|invoices)\b/i.test(lower)) {
    return { intent: 'QUESTION', query_type: 'PENDING_INVOICES', question_query: text, confidence: 0.96 };
  }
  if (/\b(recent|last|aakhri|history|latest)\s+(transaction|transactions|entries|entry|hisab)\b/i.test(lower)) {
    return { intent: 'QUESTION', query_type: 'RECENT_TX', question_query: text, confidence: 0.96 };
  }
  if (/\b(how to|shortcuts|commands|guide|entry kaise)\b/i.test(lower)) {
    return { intent: 'QUESTION', query_type: 'HELP_SHORTCUTS', question_query: text, confidence: 0.95 };
  }

  // General Financial Question or Party-Specific Question
  const looksLikeQuestion =
    /\b(balance|profit|munafa|summary|report|kitna|kitne|hisab|khata|status|statement|total)\b/i.test(lower) ||
    lower.endsWith('?');

  const extractedAmount = extractAmount(lower);

  if (looksLikeQuestion && extractedAmount === 0) {
    const partyMatch = matchPartyName(text, context.knownParties);
    return {
      intent: 'QUESTION',
      query_type: partyMatch ? 'PARTY_LOOKUP' : 'GENERAL_SUMMARY',
      party_name: partyMatch,
      question_query: text,
      confidence: 0.94,
    };
  }

  // 7. Transaction Extraction (English + Roman Urdu)
  const partyName = matchPartyName(text, context.knownParties);
  const isCredit = /\b(udhar|udhaar|credit|baki|baqi|on account)\b/i.test(lower);

  const isIncomeSignal = /\b(received|recieved|sale|sales|sold|income|aamdani|mila|mile|mili|wasool|got|collected|client sent|payment from)\b/i.test(lower);
  const isExpenseSignal = /\b(paid|pay|gave|give|spent|spend|bought|purchase|purchased|diya|diye|kharch|kharcha|sent|transferred|bheja|bheje)\b/i.test(lower);

  let type: 'INCOME' | 'EXPENSE' | 'CREDIT_SALE' | 'CREDIT_PURCHASE' = 'EXPENSE';

  if (isCredit) {
    // "Sold 5k goods to Ali on credit" / "Ali ko 5000 udhar diya" => CREDIT_SALE
    // "Bought 3000 stock from Bilal on credit" / "Bilal se 3000 udhar liya" => CREDIT_PURCHASE
    if (/\b(bought|purchase|purchased|liya|liye|from|se)\b/i.test(lower) && !/\b(sold|sale|diya|diye|gave|give|to|ko)\b/i.test(lower)) {
      type = 'CREDIT_PURCHASE';
    } else {
      type = 'CREDIT_SALE';
    }
  } else if (isIncomeSignal && !isExpenseSignal) {
    type = 'INCOME';
  } else if (isIncomeSignal && /\b(from|se)\b/i.test(lower)) {
    type = 'INCOME';
  } else {
    type = 'EXPENSE';
  }

  const category = classifyCategory(lower, type);
  const paymentMethod = detectPaymentMethod(lower, isCredit);

  return {
    intent: 'TRANSACTION',
    type,
    amount: extractedAmount,
    category,
    party_name: partyName,
    payment_method: paymentMethod,
    notes: text,
    confidence: extractedAmount > 0 ? 0.92 : 0.4,
  };
}
