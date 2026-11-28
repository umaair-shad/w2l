import { GoogleGenerativeAI } from '@google/generative-ai';
import { config } from '../config.js';
import { parseWithZeroAi, type ExtractedFinancialIntent } from './zeroAiEngine.js';

export type { ExtractedFinancialIntent } from './zeroAiEngine.js';

export async function parseWithGemini(
  input: { text?: string; audioBase64?: string; mimeType?: string; imageBase64?: string },
  context: { knownParties?: string[] } = {}
): Promise<ExtractedFinancialIntent> {
  // Fast-path: Zero-AI Deterministic NLP Engine runs first for text messages (0ms latency, $0 cost)
  const hasRealGeminiKey =
    Boolean(config.geminiApiKey) &&
    !config.geminiApiKey.toLowerCase().includes('your_free') &&
    !config.geminiApiKey.toLowerCase().includes('placeholder');

  if (!hasRealGeminiKey || (!input.audioBase64 && !input.imageBase64)) {
    const zeroAiResult = parseWithZeroAi(input.text || '', context);
    // If Zero-AI is confident or no Gemini key is configured, return immediately
    if (!hasRealGeminiKey || zeroAiResult.confidence >= 0.85) {
      return zeroAiResult;
    }
  }

  // Optional Multimodal / Low-Confidence Hybrid Fallback to Gemini (only if real API key is set)
  if (hasRealGeminiKey) {
    try {
      const genAI = new GoogleGenerativeAI(config.geminiApiKey);
      const model = genAI.getGenerativeModel({ model: 'gemini-3.8-flash' });

      const systemPrompt = `
You are W2L (WhatsApp to Ledger), an expert financial bookkeeping agent for small businesses and shops.
Analyze the user's input (which can be a text message, voice transcript, or receipt photo) and extract the financial details.

Known parties in the ledger: ${context.knownParties ? context.knownParties.join(', ') : 'None'}

Return ONLY a valid JSON object matching this schema:
{
  "intent": "TRANSACTION" | "QUESTION" | "GREETING",
  "type": "INCOME" | "EXPENSE" | "TRANSFER" | "CREDIT_SALE" | "CREDIT_PURCHASE",
  "amount": number,
  "category": "Software" | "Marketing" | "Contractors" | "Utilities" | "Inventory" | "Entertainment" | "Misc" | "Sales",
  "party_name": string or null,
  "payment_method": "CASH" | "BANK" | "CREDIT_UDHAR",
  "notes": string,
  "question_query": string or null,
  "confidence": number (between 0.0 and 1.0)
}
No additional markdown or text outside the JSON.`;

      const contents: any[] = [{ text: systemPrompt }];

      if (input.text) {
        contents.push({ text: `User message: "${input.text}"` });
      }

      if (input.imageBase64) {
        contents.push({
          inlineData: {
            data: input.imageBase64,
            mimeType: input.mimeType || 'image/jpeg',
          },
        });
        contents.push({ text: 'Analyze this receipt/invoice photo. Extract the total, vendor, and category.' });
      }

      if (input.audioBase64) {
        contents.push({
          inlineData: {
            data: input.audioBase64,
            mimeType: input.mimeType || 'audio/ogg',
          },
        });
        contents.push({ text: 'Listen to this voice message and extract transaction or question.' });
      }

      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Gemini API timeout (3s limit reached)')), 3000)
      );

      const generatePromise = model.generateContent(contents);
      const result: any = await Promise.race([generatePromise, timeoutPromise]);
      const responseText = result.response.text().trim();
      const cleanJson = responseText.replace(/```json/g, '').replace(/```/g, '').trim();
      return JSON.parse(cleanJson);
    } catch (err: any) {
      const summary = err?.status === 503 ? '503 Service Unavailable (Model Busy)' : (err?.message?.substring(0, 90) || 'Timeout');
      console.warn(`⚡ Gemini API transient notice (${summary}) — Zero-AI Engine active.`);
    }
  }

  return parseWithZeroAi(input.text || '', context);
}
