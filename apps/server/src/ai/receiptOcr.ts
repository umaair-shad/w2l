import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { createWorker, type Worker } from 'tesseract.js';
import { config } from '../config.js';

export type ReceiptQualityReason =
  | 'INVALID_IMAGE'
  | 'LOW_RESOLUTION'
  | 'TOO_DARK'
  | 'TOO_BRIGHT'
  | 'BLURRY'
  | 'LOW_CONFIDENCE'
  | 'NO_AMOUNT_FOUND';

export interface ReceiptOcrResult {
  ok: boolean;
  reason?: ReceiptQualityReason;
  userMessage?: string;
  rawText?: string;
  confidence?: number;
  sharpnessScore?: number;
  brightness?: number;
  extractedTotal?: number;
  vendorName?: string;
  filePath?: string;
  fileHash?: string;
}

let cachedWorker: Worker | null = null;
let workerPromise: Promise<Worker> | null = null;

async function getOcrWorker(): Promise<Worker> {
  if (cachedWorker) return cachedWorker;
  if (!workerPromise) {
    workerPromise = (async () => {
      const worker = await createWorker('eng');
      cachedWorker = worker;
      return worker;
    })();
  }
  return workerPromise;
}

export async function terminateOcrWorker(): Promise<void> {
  if (cachedWorker) {
    await cachedWorker.terminate();
    cachedWorker = null;
    workerPromise = null;
  }
}

/**
 * Computes sharpness score using a 3x3 Laplacian edge filter over grayscale pixels.
 * Crisp text receipts typically score > 15; heavily blurred photos score < 6.
 */
async function evaluateImageQuality(buffer: Buffer): Promise<{
  width: number;
  height: number;
  brightness: number;
  sharpnessScore: number;
}> {
  const metadata = await sharp(buffer).metadata();
  const width = metadata.width || 0;
  const height = metadata.height || 0;

  // Resize to a normalized 512px width for fast, consistent sharpness & brightness metrics
  const grayBuf = await sharp(buffer)
    .resize({ width: 512, withoutEnlargement: true })
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const pixels = grayBuf.data;
  const w = grayBuf.info.width;
  const h = grayBuf.info.height;

  // 1. Mean brightness (0 - 255)
  let sum = 0;
  for (let i = 0; i < pixels.length; i++) {
    sum += pixels[i];
  }
  const brightness = pixels.length > 0 ? sum / pixels.length : 0;

  // 2. Laplacian variance (focus / sharpness metric)
  let lapSum = 0;
  let lapSqSum = 0;
  let count = 0;

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      const lap =
        4 * pixels[idx] -
        pixels[idx - 1] -
        pixels[idx + 1] -
        pixels[idx - w] -
        pixels[idx + w];
      lapSum += lap;
      lapSqSum += lap * lap;
      count++;
    }
  }

  const meanLap = count > 0 ? lapSum / count : 0;
  const variance = count > 0 ? lapSqSum / count - meanLap * meanLap : 0;
  // Standard deviation of Laplacian response (intuitive 0..100+ scale)
  const sharpnessScore = Math.round(Math.sqrt(Math.max(0, variance)) * 10) / 10;

  return { width, height, brightness: Math.round(brightness), sharpnessScore };
}

function extractReceiptTotal(text: string): number {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Priority 1: Explicit total lines (Grand Total, Net Total, Total Payable, Total Amount, Total, Amount Due)
  const totalRegex =
    /(?:grand\s*total|net\s*total|total\s*payable|total\s*amount|amount\s*due|balance\s*due|net\s*payable|total)\s*[:=\-]?\s*(?:rs\.?|pkr|\$|usd)?\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/i;

  let matchedTotal = 0;
  for (const line of lines) {
    // Skip subtotal if a grand total appears later
    if (/sub\s*total/i.test(line)) continue;
    const m = line.match(totalRegex);
    if (m && m[1]) {
      const val = parseFloat(m[1].replace(/,/g, ''));
      if (!isNaN(val) && val > 0) {
        matchedTotal = val; // Keep the last/bottom-most Total line on receipt
      }
    }
  }
  if (matchedTotal > 0) return matchedTotal;

  // Priority 2: Currency-prefixed numbers (Rs 3,450 / PKR 1200 / $45.00)
  const currRegex = /(?:rs\.?|pkr|\$)\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/gi;
  const currAmounts: number[] = [];
  let cm: RegExpExecArray | null;
  while ((cm = currRegex.exec(text)) !== null) {
    const val = parseFloat(cm[1].replace(/,/g, ''));
    if (!isNaN(val) && val > 0 && val < 100000000) {
      currAmounts.push(val);
    }
  }
  if (currAmounts.length > 0) {
    return Math.max(...currAmounts);
  }

  return 0;
}

function extractVendorName(text: string): string | undefined {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/[^a-zA-Z0-9\s&.-]/g, '').trim())
    .filter((l) => l.length >= 3 && /[a-zA-Z]{3,}/.test(l));

  for (const line of lines.slice(0, 4)) {
    // Ignore generic headers like "RECEIPT", "INVOICE", "TAX INVOICE", dates, phone numbers
    if (/^(receipt|invoice|tax\s*invoice|cash\s*memo|bill|date|tel|phone|gst|ntn)/i.test(line)) {
      continue;
    }
    return line.slice(0, 45);
  }

  return undefined;
}

export async function analyzeReceiptImage(
  imageBase64: string,
  mimeType: string = 'image/jpeg'
): Promise<ReceiptOcrResult> {
  let buffer: Buffer;
  try {
    const cleanBase64 = imageBase64.replace(/^data:image\/[a-zA-Z+]+;base64,/, '');
    buffer = Buffer.from(cleanBase64, 'base64');
    if (buffer.length < 100) {
      return {
        ok: false,
        reason: 'INVALID_IMAGE',
        userMessage: `⚠️ The uploaded image appears corrupted or empty. Please retake the receipt photo and resend.`,
      };
    }
  } catch {
    return {
      ok: false,
      reason: 'INVALID_IMAGE',
      userMessage: `⚠️ Could not read the uploaded image file. Please send a valid JPG or PNG receipt photo.`,
    };
  }

  // 1. Pre-OCR Image Quality & Blur Check
  let quality: { width: number; height: number; brightness: number; sharpnessScore: number };
  try {
    quality = await evaluateImageQuality(buffer);
  } catch {
    return {
      ok: false,
      reason: 'INVALID_IMAGE',
      userMessage: `⚠️ Could not decode the image. Please send a standard JPG or PNG photo of your receipt.`,
    };
  }

  if (quality.width < 150 || quality.height < 150) {
    return {
      ok: false,
      reason: 'LOW_RESOLUTION',
      sharpnessScore: quality.sharpnessScore,
      brightness: quality.brightness,
      userMessage:
        `⚠️ *Receipt Image Too Small / Low Resolution* (${quality.width}×${quality.height}px)\n\n` +
        `Please take a closer, clearer photo of the receipt and resend it — or type the entry manually (e.g., \`-1500 petrol\`).`,
    };
  }

  if (quality.brightness < 35) {
    return {
      ok: false,
      reason: 'TOO_DARK',
      sharpnessScore: quality.sharpnessScore,
      brightness: quality.brightness,
      userMessage:
        `⚠️ *Receipt Image Is Too Dark*\n\n` +
        `Please rescan the receipt in better lighting (or turn on flash) and resend it.`,
    };
  }

  if (quality.brightness > 250) {
    return {
      ok: false,
      reason: 'TOO_BRIGHT',
      sharpnessScore: quality.sharpnessScore,
      brightness: quality.brightness,
      userMessage:
        `⚠️ *Receipt Image Is Overexposed / Blank*\n\n` +
        `The photo looks washed out or empty. Please retake the receipt photo clearly and resend it.`,
    };
  }

  if (quality.sharpnessScore < 6.0) {
    return {
      ok: false,
      reason: 'BLURRY',
      sharpnessScore: quality.sharpnessScore,
      brightness: quality.brightness,
      userMessage:
        `⚠️ *Receipt Photo Looks Blurry* (Sharpness: ${quality.sharpnessScore})\n\n` +
        `Hold the camera steady so the text is in focus, then rescan and resend the receipt — or type the amount manually (e.g., \`-1500 groceries\`).`,
    };
  }

  // 2. Preprocess Image for Maximum OCR Accuracy (upscale, grayscale, normalize, sharpen)
  const enhancedPng = await sharp(buffer)
    .resize({ width: Math.max(quality.width, 1200), withoutEnlargement: false })
    .grayscale()
    .normalize()
    .sharpen()
    .png()
    .toBuffer();

  // 3. Run Local Free OCR (Tesseract.js)
  const worker = await getOcrWorker();
  const { data } = await worker.recognize(enhancedPng);
  const rawText = (data.text || '').trim();
  const confidence = Math.round(data.confidence || 0);
  const alphaNumCount = (rawText.match(/[a-zA-Z0-9]/g) || []).length;

  if (confidence < 45 || alphaNumCount < 6) {
    return {
      ok: false,
      reason: 'LOW_CONFIDENCE',
      rawText,
      confidence,
      sharpnessScore: quality.sharpnessScore,
      brightness: quality.brightness,
      userMessage:
        `⚠️ *Receipt Text Could Not Be Read Clearly* (OCR Confidence: ${confidence}%)\n\n` +
        `Please rescan the receipt flat in good lighting and resend — or type the entry manually (e.g., \`-1500 petrol\`).`,
    };
  }

  // 4. Extract Total & Vendor
  const extractedTotal = extractReceiptTotal(rawText);
  const vendorName = extractVendorName(rawText);

  if (!extractedTotal || extractedTotal <= 0) {
    return {
      ok: false,
      reason: 'NO_AMOUNT_FOUND',
      rawText,
      confidence,
      sharpnessScore: quality.sharpnessScore,
      brightness: quality.brightness,
      vendorName,
      userMessage:
        `⚠️ *Could Not Find Total Amount on Receipt* (OCR Confidence: ${confidence}%)\n\n` +
        `Make sure the *Total* line is clearly visible and rescan the receipt — or reply with the amount directly (e.g., \`-2500 ${vendorName ? vendorName.toLowerCase() : 'expense'}\`).`,
    };
  }

  // 5. Persist Receipt File Locally
  const fileHash = crypto.createHash('sha256').update(buffer).digest('hex');
  const ext = mimeType.includes('png') ? 'png' : 'jpg';
  const fileName = `rcpt_${Date.now()}_${fileHash.slice(0, 8)}.${ext}`;
  const filePath = path.resolve(config.receiptsDir, fileName);

  try {
    if (!fs.existsSync(config.receiptsDir)) {
      fs.mkdirSync(config.receiptsDir, { recursive: true });
    }
    fs.writeFileSync(filePath, buffer);
  } catch {
    // Non-fatal if disk write fails
  }

  return {
    ok: true,
    rawText,
    confidence,
    sharpnessScore: quality.sharpnessScore,
    brightness: quality.brightness,
    extractedTotal,
    vendorName,
    filePath,
    fileHash,
  };
}
