import crypto from 'crypto';
import { getDb } from './connection.js';
import { initializeDatabase } from './schema.js';

function seedRichMockData() {
  initializeDatabase();
  const db = getDb();

  console.log('🧹 Clearing old mock records and seeding rich test dataset...');

  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      DELETE FROM agent_sessions;
      DELETE FROM receipts;
      DELETE FROM invoices;
      DELETE FROM ledger_entries;
      DELETE FROM transactions;
      DELETE FROM parties;
      DELETE FROM accounts;
      DELETE FROM user_profile;
    `);

    // 1. User Profile
    db.prepare(`
      INSERT INTO user_profile (id, name, business_name, email, phone, currency, currency_symbol, theme)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'usr_default',
      'Umair Shad',
      'Shad Enterprises & Digital',
      'umair@w2l.pk',
      '+92 300 1234567',
      'PKR',
      'Rs',
      'light'
    );

    // 2. Chart of Accounts
    const insertAccount = db.prepare(`
      INSERT INTO accounts (id, code, name, type, currency)
      VALUES (?, ?, ?, ?, ?)
    `);

    const accounts = [
      { id: 'acc_cash', code: '1010', name: 'Cash on Hand', type: 'ASSET' },
      { id: 'acc_bank', code: '1020', name: 'Bank Business Account', type: 'ASSET' },
      { id: 'acc_ar', code: '1200', name: 'Accounts Receivable (Udhar)', type: 'ASSET' },
      { id: 'acc_ap', code: '2010', name: 'Accounts Payable', type: 'LIABILITY' },
      { id: 'acc_equity', code: '3010', name: "Owner's Capital", type: 'EQUITY' },
      { id: 'acc_sales', code: '4010', name: 'Product Sales Revenue', type: 'REVENUE' },
      { id: 'acc_services', code: '4020', name: 'Service Fees Revenue', type: 'REVENUE' },
      { id: 'acc_software', code: '5010', name: 'Software & Tools Expense', type: 'EXPENSE' },
      { id: 'acc_marketing', code: '5020', name: 'Marketing & Ads Expense', type: 'EXPENSE' },
      { id: 'acc_contractors', code: '5030', name: 'Contractors & Freelancers Expense', type: 'EXPENSE' },
      { id: 'acc_utilities', code: '5040', name: 'Utilities & Bills Expense', type: 'EXPENSE' },
      { id: 'acc_misc', code: '5050', name: 'Miscellaneous Office Expense', type: 'EXPENSE' },
      { id: 'acc_entertainment', code: '5060', name: 'Entertainment & Food Expense', type: 'EXPENSE' },
      { id: 'acc_extra', code: '5070', name: 'Extra Operational Costs', type: 'EXPENSE' },
    ];

    for (const acc of accounts) {
      insertAccount.run(acc.id, acc.code, acc.name, acc.type, 'PKR');
    }

    // 3. Parties (Mix of Receivables > 0, Payables < 0, and Settled = 0, plus 2 Bilals for disambiguation!)
    const insertParty = db.prepare(`
      INSERT INTO parties (id, name, phone, tag, current_balance, notes)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    const parties = [
      // Receivables (They owe us -> Menu Option 5)
      { id: 'pty_bilal_elec', name: 'Bilal', phone: '0300-1122334', tag: 'Electrician', bal: 4500, notes: 'Electrical work client' },
      { id: 'pty_bilal_cloth', name: 'Bilal', phone: '0321-4455667', tag: 'Cloth Merchant', bal: 18500, notes: 'Wholesale fabric buyer' },
      { id: 'pty_ali_traders', name: 'Ali Traders', phone: '0301-5566778', tag: 'Wholesale Client', bal: 32000, notes: 'Regular monthly buyer' },
      { id: 'pty_pixel', name: 'Pixel Studio', phone: '0333-7788990', tag: 'Agency Client', bal: 12500, notes: 'Design retainer client' },
      { id: 'pty_nova', name: 'NovaTech ILC', phone: '0312-9988776', tag: 'SaaS Client', bal: 24000, notes: 'Mobile app project' },
      { id: 'pty_bluetech', name: 'BlueOcean Ltd', phone: '0345-6677889', tag: 'Web Client', bal: 9800, notes: 'Web redesign balance' },
      { id: 'pty_sana_boutique', name: 'Sana Boutique', phone: '0322-8899001', tag: 'Retail Client', bal: 7200, notes: 'Credit sale pending' },

      // Payables (We owe them -> Menu Option 6)
      { id: 'pty_lahore_fabrics', name: 'Lahore Fabrics', phone: '0300-9988112', tag: 'Supplier', bal: -28000, notes: 'Raw stock supplier' },
      { id: 'pty_karachi_elec', name: 'Karachi Electronics', phone: '0315-4433221', tag: 'Vendor', bal: -15500, notes: 'Hardware & accessories' },
      { id: 'pty_zain_wholesale', name: 'Zain Wholesalers', phone: '0334-1122990', tag: 'Supplier', bal: -9000, notes: 'Packaging material credit' },
      { id: 'pty_tariq_logistics', name: 'Tariq Logistics', phone: '0341-7766554', tag: 'Courier', bal: -3500, notes: 'Monthly delivery bill' },

      // Settled / Vendors (Balance = 0)
      { id: 'pty_usman_hw', name: 'Usman Hardware', phone: '0302-6655443', tag: 'Vendor', bal: 0, notes: 'Cash hardware store' },
      { id: 'pty_google_ads', name: 'Google Ads', phone: '', tag: 'Marketing', bal: 0, notes: 'Paid digital ads' },
      { id: 'pty_freelancer', name: 'Nasir Dev', phone: '0301-2233445', tag: 'Contractor', bal: 0, notes: 'Backend developer' },
    ];

    for (const p of parties) {
      insertParty.run(p.id, p.name, p.phone, p.tag, p.bal, p.notes);
    }

    // 4. Invoices (Mix of PAID, PENDING, OVERDUE -> Menu Option 7)
    const insertInvoice = db.prepare(`
      INSERT INTO invoices (id, invoice_number, party_id, service_description, amount, status, issue_date, due_date)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const invoices = [
      { id: 'inv_10021', num: 'INV-10021', party: 'pty_pixel', service: 'Branding & UI Kit', amount: 15000, status: 'PAID', issue: '2026-11-02', due: '2026-11-10' },
      { id: 'inv_10022', num: 'INV-10022', party: 'pty_nova', service: 'Mobile App Milestone 2', amount: 24000, status: 'PENDING', issue: '2026-11-18', due: '2026-12-05' },
      { id: 'inv_10023', num: 'INV-10023', party: 'pty_bluetech', service: 'Web Redesign Balance', amount: 9800, status: 'OVERDUE', issue: '2026-10-25', due: '2026-11-15' },
      { id: 'inv_10024', num: 'INV-10024', party: 'pty_ali_traders', service: 'Bulk Stock Order #44', amount: 32000, status: 'PENDING', issue: '2026-11-22', due: '2026-12-02' },
      { id: 'inv_10025', num: 'INV-10025', party: 'pty_bilal_cloth', service: 'Winter Fabric Lot', amount: 18500, status: 'OVERDUE', issue: '2026-11-01', due: '2026-11-20' },
      { id: 'inv_10026', num: 'INV-10026', party: 'pty_sana_boutique', service: 'Custom Packaging & Prints', amount: 7200, status: 'PENDING', issue: '2026-11-25', due: '2026-12-10' },
      { id: 'inv_10027', num: 'INV-10027', party: 'pty_bilal_elec', service: 'LED Panel Batch', amount: 11000, status: 'PAID', issue: '2026-11-10', due: '2026-11-15' },
    ];

    for (const inv of invoices) {
      insertInvoice.run(inv.id, inv.num, inv.party, inv.service, inv.amount, inv.status, inv.issue, inv.due);
    }

    // 5. Transactions (Today + This Month -> Menu Options 1, 2, 3, 4, 8 & Dashboard)
    const insertTx = db.prepare(`
      INSERT INTO transactions (id, date, description, source_channel, raw_input, status)
      VALUES (?, ?, ?, ?, ?, 'POSTED')
    `);

    const insertEntry = db.prepare(`
      INSERT INTO ledger_entries (id, transaction_id, account_id, party_id, debit, credit, memo)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    function addTx(
      desc: string,
      channel: 'WHATSAPP_VOICE' | 'WHATSAPP_IMAGE' | 'WHATSAPP_TEXT' | 'WEB_MANUAL',
      raw: string,
      debitAcc: string,
      creditAcc: string,
      amount: number,
      partyId?: string,
      daysAgo: number = 0,
      hoursAgo: number = 0
    ) {
      const txId = 'tx_' + crypto.randomUUID();
      const dt = new Date(Date.now() - daysAgo * 86400000 - hoursAgo * 3600000).toISOString();
      insertTx.run(txId, dt, desc, channel, raw);
      insertEntry.run('ent_' + crypto.randomUUID(), txId, debitAcc, partyId || null, amount, 0.0, desc);
      insertEntry.run('ent_' + crypto.randomUUID(), txId, creditAcc, partyId || null, 0.0, amount, desc);
    }

    // === TODAY'S SALES (Option 1 & 3) ===
    addTx('Counter Cash Sale — Morning Walk-ins', 'WHATSAPP_TEXT', 'Received 8500 cash morning sales', 'acc_cash', 'acc_sales', 8500, undefined, 0, 5);
    addTx('Ali Traders — Bank Transfer (JazzCash)', 'WHATSAPP_TEXT', 'Ali Traders se 15000 bank me mile', 'acc_bank', 'acc_sales', 15000, 'pty_ali_traders', 0, 3);
    addTx('Pixel Studio — Consultation Fee', 'WHATSAPP_TEXT', '+6500 pixel bank', 'acc_bank', 'acc_services', 6500, 'pty_pixel', 0, 1);
    addTx('Retail Cash Sale — Sana Boutique', 'WHATSAPP_VOICE', 'Sana Boutique paid 4200 cash', 'acc_cash', 'acc_sales', 4200, 'pty_sana_boutique', 0, 0);

    // === TODAY'S EXPENSES (Option 2 & 3) ===
    addTx('Generator & Bike Petrol', 'WHATSAPP_TEXT', 'Paid 1800 cash for petrol', 'acc_utilities', 'acc_cash', 1800, undefined, 0, 4);
    addTx('Staff Chai & Lunch', 'WHATSAPP_TEXT', '-950 chai lunch', 'acc_entertainment', 'acc_cash', 950, undefined, 0, 2);
    addTx('Courier Rider Delivery Charges', 'WHATSAPP_TEXT', 'Paid 1200 to Tariq Logistics courier', 'acc_contractors', 'acc_cash', 1200, 'pty_tariq_logistics', 0, 1);
    addTx('Meta / Facebook Boost Ads', 'WHATSAPP_TEXT', 'Paid 2500 bank for facebook ads', 'acc_marketing', 'acc_bank', 2500, 'pty_google_ads', 0, 0);

    // === EARLIER THIS MONTH (Option 4 & Dashboard Charts) ===
    addTx('NovaTech ILC — App Milestone 1', 'WHATSAPP_TEXT', 'Received 35000 from NovaTech bank', 'acc_bank', 'acc_services', 35000, 'pty_nova', 2, 0);
    addTx('Bilal Cloth Merchant — Partial Cash', 'WHATSAPP_VOICE', 'Bilal se 12000 cash wasool', 'acc_cash', 'acc_sales', 12000, 'pty_bilal_cloth', 3, 0);
    addTx('BlueOcean Ltd — Retainer Payment', 'WEB_MANUAL', 'BlueOcean retainer bank transfer 18000', 'acc_bank', 'acc_services', 18000, 'pty_bluetech', 5, 0);
    addTx('Wholesale Cash Sales — Weekend', 'WHATSAPP_TEXT', 'Weekend cash sale 22500', 'acc_cash', 'acc_sales', 22500, undefined, 6, 0);
    addTx('Pixel Studio — Branding Invoice INV-10021', 'WEB_MANUAL', 'Paid INV-10021 15000', 'acc_bank', 'acc_services', 15000, 'pty_pixel', 9, 0);
    addTx('Bilal Electrician — LED Batch Cash', 'WHATSAPP_TEXT', 'Received 11000 cash from Bilal', 'acc_cash', 'acc_sales', 11000, 'pty_bilal_elec', 12, 0);

    // Monthly Expenses
    addTx('Shop Electricity Bill (LESCO)', 'WHATSAPP_IMAGE', 'Bijli bill paid 14500 via bank', 'acc_utilities', 'acc_bank', 14500, undefined, 2, 0);
    addTx('Nasir Dev — Backend Sprint Payout', 'WHATSAPP_VOICE', 'Transferred 18000 to Nasir developer', 'acc_contractors', 'acc_bank', 18000, 'pty_freelancer', 3, 0);
    addTx('Cloud Hosting & Figma Pro', 'WHATSAPP_IMAGE', 'Software cloud hosting 6800 bank', 'acc_software', 'acc_bank', 6800, undefined, 4, 0);
    addTx('Google Ads Search Campaign', 'WHATSAPP_TEXT', 'Google ads 9500 bank', 'acc_marketing', 'acc_bank', 9500, 'pty_google_ads', 6, 0);
    addTx('Office Stationery & Printer Ink', 'WHATSAPP_TEXT', 'Stationery 3200 cash', 'acc_misc', 'acc_cash', 3200, 'pty_usman_hw', 7, 0);
    addTx('Internet Fiber & PTCL Bill', 'WHATSAPP_TEXT', 'Wifi internet bill 4500 bank', 'acc_utilities', 'acc_bank', 4500, undefined, 8, 0);
    addTx('Client Dinner & Hospitality', 'WHATSAPP_TEXT', 'Client dinner food 4800 cash', 'acc_entertainment', 'acc_cash', 4800, undefined, 10, 0);
    addTx('Shop Rent — November', 'WEB_MANUAL', 'Paid shop rent 25000 bank', 'acc_utilities', 'acc_bank', 25000, undefined, 14, 0);

    db.exec('COMMIT');
    console.log('✅ Rich mock data seeded successfully!');
    console.log('• 14 Parties (7 Receivables, 4 Payables, 3 Settled, including 2 Bilals)');
    console.log('• 7 Invoices (2 Paid, 3 Pending, 2 Overdue)');
    console.log('• 22 Transactions (8 Today: 4 Sales + 4 Expenses, plus 14 earlier this month)');
  } catch (err) {
    db.exec('ROLLBACK');
    console.error('❌ Failed to seed mock data:', err);
    process.exit(1);
  }
}

seedRichMockData();
