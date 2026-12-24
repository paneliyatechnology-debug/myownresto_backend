import { Injectable } from '@nestjs/common';

export interface TranslatableItem {
  id: string;
  name: string;
  description: string | null;
}

export interface TranslatedItemOutput {
  id: string;
  name: string;
  description?: string;
}

@Injectable()
export class MenuTranslationService {
  /**
   * Translates menu item names and descriptions into `targetLanguage` using
   * the Claude API when ANTHROPIC_API_KEY is configured, or falls back to a
   * deterministic local mock translator for offline/dev testing.
   */
  async translateItems(
    items: TranslatableItem[],
    targetLanguage: string,
  ): Promise<{ provider: 'claude' | 'offline-fallback'; results: TranslatedItemOutput[] }> {
    if (items.length === 0) {
      return { provider: 'offline-fallback', results: [] };
    }

    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (apiKey) {
      try {
        const response = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: process.env.CLAUDE_MODEL || 'claude-3-5-sonnet-latest',
            max_tokens: 1024,
            messages: [
              {
                role: 'user',
                content: `Translate these Indian restaurant menu items into ${targetLanguage}. Return ONLY valid JSON array of {id, name, description}: ${JSON.stringify(items)}`,
              },
            ],
          }),
        });

        if (response.ok) {
          const data = (await response.json()) as {
            content?: Array<{ type: string; text?: string }>;
          };
          const text = data.content?.find((c) => c.type === 'text')?.text ?? '';
          const parsed = JSON.parse(text) as TranslatedItemOutput[];
          if (Array.isArray(parsed)) {
            return { provider: 'claude', results: parsed };
          }
        }
      } catch {
        // Fall through to offline fallback
      }
    }

    const results: TranslatedItemOutput[] = items.map((item) => ({
      id: item.id,
      name: `[${targetLanguage}] ${item.name}`,
      ...(item.description ? { description: `[${targetLanguage}] ${item.description}` } : {}),
    }));

    return { provider: 'offline-fallback', results };
  }
}
