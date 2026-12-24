import { dishSearchName, matchesDishTitle } from './dish-photo';
import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as dotenv from 'dotenv';
import { DataSource, IsNull, Repository } from 'typeorm';
import { GstRate, VALID_GST_RATES } from '../../../common/money.util';
import { AuthenticatedUser } from '../../auth/decorators/auth.decorators';
import { CategoryEntity } from '../entities/category.entity';
import { ItemAddonEntity } from '../entities/item-addon.entity';
import { ItemVariantEntity } from '../entities/item-variant.entity';
import { MenuImportJobEntity } from '../entities/menu-import-job.entity';
import { DietaryType, MenuItemEntity } from '../entities/menu-item.entity';

export interface ParsedMenuVariant {
  name: string;
  priceRupees: number;
}

export interface ParsedMenuAddon {
  groupName: string;
  name: string;
  priceRupees: number;
}

export interface ParsedMenuItem {
  name: string;
  categoryName: string;
  priceRupees: number;
  priceUnclear: boolean;
  confidence: 'high' | 'medium' | 'low';
  isDuplicate: boolean;
  dietaryType: DietaryType;
  gstRate: GstRate;
  description?: string;
  variants?: ParsedMenuVariant[];
  addons?: ParsedMenuAddon[];
}

export interface BulkMenuItemInput {
  name: string;
  categoryName: string;
  priceRupees: number;
  dietaryType?: DietaryType;
  gstRate?: number;
  description?: string;
  imageUrl?: string | null;
  kitchenStation?: string;
  variants?: ParsedMenuVariant[];
  addons?: ParsedMenuAddon[];
}

@Injectable()
export class MenuAiService {
  private readonly logger = new Logger(MenuAiService.name);

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(CategoryEntity)
    private readonly categoryRepo: Repository<CategoryEntity>,
    @InjectRepository(MenuItemEntity)
    private readonly itemRepo: Repository<MenuItemEntity>,
    @InjectRepository(MenuImportJobEntity)
    private readonly importJobRepo: Repository<MenuImportJobEntity>,
  ) {
    if (!process.env.GEMINI_API_KEY) {
      dotenv.config();
    }
  }

  async generateDishImage(
    itemName: string,
    regenerateSeed?: number,
  ): Promise<{ imageUrl: string; provider: string }> {
    const cleanName = (itemName || '').trim();
    if (dishSearchName(cleanName).length < 2) {
      throw new BadRequestException('Enter the full dish name.');
    }

    const prompt = `Photorealistic professional restaurant menu food photography of "${dishSearchName(cleanName)}", served neatly on a clean ceramic plate, appetizing garnishing, natural studio lighting, square 1:1 composition, sharp focus, no text, no watermark, no logo`;

    // 1. Try Gemini image generation (gemini-2.5-flash-image) if GEMINI_API_KEY is configured
    const geminiKey = process.env.GEMINI_API_KEY?.trim();
    if (geminiKey) {
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent?key=${encodeURIComponent(geminiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: { responseModalities: ['IMAGE', 'TEXT'] },
            }),
            signal: AbortSignal.timeout(18000),
          },
        );
        if (res.ok) {
          const data: any = await res.json();
          const imgPart = (data?.candidates?.[0]?.content?.parts || []).find(
            (p: any) => p?.inlineData?.data,
          );
          if (imgPart?.inlineData?.data) {
            const mime = imgPart.inlineData.mimeType || 'image/jpeg';
            return {
              imageUrl: `data:${mime};base64,${imgPart.inlineData.data}`,
              provider: 'gemini-image',
            };
          }
        }
      } catch (err) {
        this.logger.debug(`Gemini image gen skipped: ${(err as Error).message}`);
      }
    }

    // 2. Try Pollinations AI (with optional POLLINATIONS_API_KEY)
    const baseSeed = Math.abs(
      cleanName.split('').reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) | 0, 7),
    );
    const seed = regenerateSeed ? Math.abs(baseSeed + regenerateSeed) : baseSeed;
    try {
      const pollKey = process.env.POLLINATIONS_API_KEY?.trim();
      const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=512&height=512&nologo=true&seed=${seed}${pollKey ? `&key=${encodeURIComponent(pollKey)}` : ''}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
      if (res.ok) {
        const contentType = res.headers.get('content-type') || 'image/jpeg';
        if (contentType.startsWith('image/')) {
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.length > 1500) {
            return {
              imageUrl: `data:${contentType};base64,${buf.toString('base64')}`,
              provider: 'pollinations',
            };
          }
        }
      }
    } catch (err) {
      this.logger.debug(`Pollinations skipped: ${(err as Error).message}`);
    }

    // Never broaden to individual words (e.g. "rice" for "lemon rice").
    const searchCandidates = [dishSearchName(cleanName)];

    for (const candidate of searchCandidates) {
      try {
        const searchQuery = encodeURIComponent('"' + candidate + '"');
        const apiUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${searchQuery}&gsrnamespace=6&gsrlimit=8&prop=imageinfo&iiprop=url|mime&iiurlwidth=512&format=json&origin=*`;
        const res = await fetch(apiUrl, {
          headers: { 'User-Agent': 'MyOwnResto-POS/1.0 (https://myownresto.local)' },
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) continue;
        const data: any = await res.json();
        const pages: any[] = Object.values(data?.query?.pages || {});
        const validImages = pages.filter((p) => {
          const m = p?.imageinfo?.[0]?.mime || '';
          return ['image/jpeg', 'image/png', 'image/webp'].includes(m)
            && matchesDishTitle(candidate, String(p?.title || ''));
        });
        if (validImages.length === 0) continue;
        const pickIdx = regenerateSeed ? Math.abs(regenerateSeed) % validImages.length : 0;
        const chosen = validImages[pickIdx]?.imageinfo?.[0];
        const imgUrl = chosen?.thumburl || chosen?.url;
        if (!imgUrl) continue;
        const imgRes = await fetch(imgUrl, {
          headers: { 'User-Agent': 'MyOwnResto-POS/1.0 (https://myownresto.local)' },
          signal: AbortSignal.timeout(8000),
        });
        if (!imgRes.ok) continue;
        const ct = imgRes.headers.get('content-type') || 'image/jpeg';
        if (!ct.startsWith('image/')) continue;
        const buf = Buffer.from(await imgRes.arrayBuffer());
        if (buf.length > 1500) {
          return {
            imageUrl: `data:${ct};base64,${buf.toString('base64')}`,
            provider: 'wikimedia-matched',
          };
        }
      } catch (err) {
        this.logger.debug(`Wikimedia candidate "${candidate}" failed: ${(err as Error).message}`);
      }
    }

    // 4. Clean SVG placeholder ONLY if all providers fail (never marked as generated food photo)
    return {
      imageUrl: this.buildFallbackDishSvg(cleanName),
      provider: 'fallback',
    };
  }

  async parseMenuCard(
    actor: AuthenticatedUser,
    buffer: Buffer,
    mimeType: string,
    fileName = 'menu-card',
    outletId?: string,
  ): Promise<{
    jobId: string;
    items: ParsedMenuItem[];
    hasLowConfidence: boolean;
    hasDuplicates: boolean;
  }> {
    const maxBytes = Number(process.env.MENU_CARD_MAX_BYTES || 5 * 1024 * 1024);
    if (buffer.length > maxBytes) {
      throw new BadRequestException(
        `File exceeds maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB.`,
      );
    }

    const supported = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'application/pdf'];
    const normalizedMime = mimeType === 'image/jpg' ? 'image/jpeg' : mimeType;
    if (!supported.includes(mimeType)) {
      throw new BadRequestException(
        'Unsupported file type. Please upload a JPG, JPEG, PNG image, or PDF menu card.',
      );
    }

    const targetOutletId = outletId ?? actor.outletId;
    // Supersede any stale uncompleted review jobs for this outlet before starting a new scan.
    await this.importJobRepo.update(
      { tenantId: actor.tenantId, outletId: targetOutletId, status: 'review' },
      { status: 'dismissed' },
    );
    const job = await this.importJobRepo.save(
      this.importJobRepo.create({
        tenantId: actor.tenantId,
        outletId: targetOutletId,
        userId: actor.userId,
        fileName: fileName.slice(0, 250),
        mimeType: normalizedMime,
        status: 'scanning',
        itemsJson: [],
      }),
    );

    const base64Data = buffer.toString('base64');
    const extractionPrompt = `You are an expert restaurant menu OCR & digitization specialist.
Analyze this menu card carefully and extract EVERY food and beverage item printed on it.
CRITICAL RULES:
1. NEVER invent or guess missing food items or prices.
2. If an item's price is missing, unreadable, or ambiguous, set "priceRupees": 0 and "priceUnclear": true.
3. Rate your OCR confidence for each row as "high", "medium", or "low".

For each item return:
- name: string (clean dish name, title case)
- categoryName: string (section heading like "Starters", "Main Course", "Indian Breads", "Pizza", "Beverages", "Desserts", or "Non-categorized" if no heading)
- priceRupees: number (selling price in INR; 0 if unclear)
- priceUnclear: boolean (true if price is missing or hard to read)
- confidence: "high" | "medium" | "low"
- dietaryType: "veg" | "non_veg" | "egg" (infer from veg/non-veg symbols or dish name)
- gstRate: 5 (use 5 unless explicitly printed on menu; allowed: 0, 5, 12, 18)
- description: string (short description if printed, else "")
- variants: array of {"name": string, "priceRupees": number} if multiple sizes like Half/Full or Regular/Large are shown, otherwise []
- addons: array of {"groupName": string, "name": string, "priceRupees": number} if add-ons/extras are shown, otherwise []

Respond ONLY with a valid JSON array (no markdown fences, no commentary).`;

    let rawJsonText = '';
    const failures: Array<'unavailable' | 'rate_limit' | 'credentials' | 'empty'> = [];

    const geminiKey = process.env.GEMINI_API_KEY?.trim();
    const geminiModel = process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash';
    if (geminiKey) {
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(geminiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [
                {
                  parts: [
                    { text: extractionPrompt },
                    { inlineData: { mimeType: normalizedMime, data: base64Data } },
                  ],
                },
              ],
            }),
            signal: AbortSignal.timeout(45000),
          },
        );
        if (res.ok) {
          const data: any = await res.json();
          rawJsonText = (data?.candidates?.[0]?.content?.parts || []).map((part: any) => typeof part?.text === 'string' ? part.text : '').join('');
          if (!rawJsonText) failures.push('empty');
        } else {
          failures.push(res.status === 429 ? 'rate_limit' : [401, 403].includes(res.status) ? 'credentials' : 'unavailable');
          this.logger.warn(`Gemini menu parse HTTP ${res.status}`);
        }
      } catch (err) {
        failures.push('unavailable');
        this.logger.warn(`Gemini menu parse request failed: ${(err as Error).name}`);
      }
    }

    // Fallback to OpenAI Vision for image files
    const openaiKey = process.env.OPENAI_API_KEY?.trim();
    if (!rawJsonText && openaiKey && normalizedMime.startsWith('image/')) {
      try {
        const res = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${openaiKey}`,
          },
          body: JSON.stringify({
            model: process.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini',
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', text: extractionPrompt },
                  {
                    type: 'image_url',
                    image_url: { url: `data:${normalizedMime};base64,${base64Data}` },
                  },
                ],
              },
            ],
            temperature: 0.1,
          }),
          signal: AbortSignal.timeout(45000),
        });
        if (res.ok) {
          const data: any = await res.json();
          rawJsonText = data?.choices?.[0]?.message?.content || '';
          if (!rawJsonText) failures.push('empty');
        } else {
          failures.push(res.status === 429 ? 'rate_limit' : [401, 403].includes(res.status) ? 'credentials' : 'unavailable');
          this.logger.warn(`OpenAI menu parse HTTP ${res.status}`);
        }
      } catch (err) {
        failures.push('unavailable');
        this.logger.warn(`OpenAI menu parse request failed: ${(err as Error).name}`);
      }
    }

    if (!rawJsonText) {
      const message = failures.length === 0
        ? 'Menu scanning is not configured for this file type. Contact the administrator.'
        : failures.includes('rate_limit')
        ? 'The menu scanning provider is temporarily unavailable or has reached its usage limit. Try again later or check provider quota.'
        : failures.includes('credentials')
        ? 'Menu scanning could not authenticate with an AI provider. Check the backend credentials and provider access.'
        : failures.every((failure) => failure === 'empty')
        ? 'The scanning provider returned no readable result. Try a clearer image or split the menu into smaller pages.'
        : 'The menu scanning service did not respond. Check the backend connection and try again.';
      await this.importJobRepo.update(job.id, {
        status: 'failed',
        errorMessage: message,
      });
      throw new ServiceUnavailableException(message);
    }

    const existingItems = await this.itemRepo.find({
      where: { tenantId: actor.tenantId, outletId: targetOutletId, deletedAt: IsNull() },
      select: ['id', 'name'],
    });
    const existingNames = new Set(existingItems.map((i) => i.name.trim().toLowerCase()));

    const parsed = this.extractJsonArray(rawJsonText);
    const items: ParsedMenuItem[] = [];
    const seen = new Set<string>();

    for (const row of parsed) {
      const name = String(row?.name || '').trim();
      if (!name) continue;
      const categoryName = String(row?.categoryName || 'Non-categorized').trim() || 'Non-categorized';
      const priceNum = Number(row?.priceRupees ?? row?.price ?? 0);
      const priceUnclear =
        Boolean(row?.priceUnclear) || !Number.isFinite(priceNum) || priceNum <= 0;
      const priceRupees =
        Number.isFinite(priceNum) && priceNum >= 0 ? Math.round(priceNum * 100) / 100 : 0;
      const confRaw = String(row?.confidence || 'high').toLowerCase();
      const confidence: 'high' | 'medium' | 'low' =
        confRaw === 'low' ? 'low' : confRaw === 'medium' ? 'medium' : 'high';
      const dietaryRaw = String(row?.dietaryType || 'veg').toLowerCase();
      const dietaryType: DietaryType =
        dietaryRaw === 'non_veg' || dietaryRaw === 'non-veg' || dietaryRaw === 'nonveg'
          ? 'non_veg'
          : dietaryRaw === 'egg'
          ? 'egg'
          : 'veg';
      const gstRaw = Number(row?.gstRate ?? 5);
      const gstRate: GstRate = (VALID_GST_RATES as readonly number[]).includes(gstRaw)
        ? (gstRaw as GstRate)
        : 5;

      const key = `${categoryName.toLowerCase()}::${name.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const variants: ParsedMenuVariant[] = Array.isArray(row?.variants)
        ? row.variants
            .filter((v: any) => v?.name && Number.isFinite(Number(v.priceRupees)))
            .map((v: any) => ({
              name: String(v.name).trim(),
              priceRupees: Math.max(0, Number(v.priceRupees)),
            }))
        : [];

      const addons: ParsedMenuAddon[] = Array.isArray(row?.addons)
        ? row.addons
            .filter((a: any) => a?.name && Number.isFinite(Number(a.priceRupees)))
            .map((a: any) => ({
              groupName: String(a.groupName || 'Add-ons').trim(),
              name: String(a.name).trim(),
              priceRupees: Math.max(0, Number(a.priceRupees)),
            }))
        : [];

      items.push({
        name: name.slice(0, 155),
        categoryName: categoryName.slice(0, 115),
        priceRupees,
        priceUnclear,
        confidence: priceUnclear && confidence === 'high' ? 'medium' : confidence,
        isDuplicate: existingNames.has(name.toLowerCase()),
        dietaryType,
        gstRate,
        description: row?.description ? String(row.description).trim().slice(0, 300) : '',
        variants,
        addons,
      });
    }

    if (items.length === 0) {
      await this.importJobRepo.update(job.id, {
        status: 'failed',
        errorMessage: 'No menu items detected on the uploaded menu card.',
      });
      throw new BadRequestException('No menu items could be detected on the uploaded menu card.');
    }

    const enriched = items.map((it) => ({
      ...it,
      status: 'pending' as const,
      savedItemId: null as string | null,
      imageUrl: null as string | null,
    }));

    await this.importJobRepo.update(job.id, {
      status: 'review',
      itemsJson: enriched as any,
    });

    return {
      jobId: job.id,
      items: enriched,
      hasLowConfidence: enriched.some((i) => i.confidence === 'low' || i.priceUnclear),
      hasDuplicates: enriched.some((i) => i.isDuplicate),
    };
  }

  async bulkSaveMenuItems(
    actor: AuthenticatedUser,
    inputs: BulkMenuItemInput[],
    outletId?: string,
    jobId?: string,
  ) {
    if (!Array.isArray(inputs) || inputs.length === 0) {
      throw new BadRequestException('At least one menu item is required to save');
    }

    const targetOutletId = outletId ?? actor.outletId;

    // Idempotency guard: if this import job already completed, do not create duplicates
    if (jobId) {
      const existingJob = await this.importJobRepo.findOne({
        where: { id: jobId, tenantId: actor.tenantId },
      });
      if (existingJob?.status === 'completed') {
        return {
          alreadyImported: true,
          createdCategories: 0,
          createdItems: existingJob.importedCount,
          skippedDuplicates: 0,
          items: [],
        };
      }
    }

    const result = await this.dataSource.transaction(async (manager) => {
      const catRepo = manager.getRepository(CategoryEntity);
      const itemRepo = manager.getRepository(MenuItemEntity);
      const variantRepo = manager.getRepository(ItemVariantEntity);
      const addonRepo = manager.getRepository(ItemAddonEntity);

      const existingCats = await catRepo.find({
        where: { tenantId: actor.tenantId, outletId: targetOutletId, deletedAt: IsNull() },
        order: { sortOrder: 'ASC' },
      });
      const existingItems = await itemRepo.find({
        where: { tenantId: actor.tenantId, outletId: targetOutletId, deletedAt: IsNull() },
        select: ['id', 'categoryId', 'name'],
      });

      const catMap = new Map<string, CategoryEntity>();
      for (const c of existingCats) {
        catMap.set(c.name.trim().toLowerCase(), c);
      }
      const existingItemKeys = new Set(
        existingItems.map((i) => `${i.categoryId}::${i.name.trim().toLowerCase()}`),
      );

      let nextSortOrder = existingCats.length;
      let createdCategories = 0;
      let skippedDuplicates = 0;
      const savedItems: MenuItemEntity[] = [];

      for (const raw of inputs) {
        const name = (raw.name || '').trim();
        if (!name) continue;

        const catName = (raw.categoryName || 'Non-categorized').trim() || 'Non-categorized';
        const catKey = catName.toLowerCase();
        let category = catMap.get(catKey);
        if (!category) {
          category = await catRepo.save(
            catRepo.create({
              tenantId: actor.tenantId,
              outletId: targetOutletId,
              name: catName.slice(0, 115),
              sortOrder: nextSortOrder++,
              isActive: true,
            }),
          );
          catMap.set(catKey, category);
          createdCategories++;
        }

        const dupKey = `${category.id}::${name.toLowerCase()}`;
        if (existingItemKeys.has(dupKey)) {
          skippedDuplicates++;
          continue;
        }
        existingItemKeys.add(dupKey);

        const priceRupees = Number(raw.priceRupees);
        const basePricePaise =
          Number.isFinite(priceRupees) && priceRupees >= 0 ? Math.round(priceRupees * 100) : 0;
        const gstNum = Number(raw.gstRate ?? 5);
        const gstRate: GstRate = (VALID_GST_RATES as readonly number[]).includes(gstNum)
          ? (gstNum as GstRate)
          : 5;
        const dietaryType: DietaryType =
          raw.dietaryType === 'non_veg' || raw.dietaryType === 'egg' ? raw.dietaryType : 'veg';

        const saved = await itemRepo.save(
          itemRepo.create({
            tenantId: actor.tenantId,
            outletId: targetOutletId,
            categoryId: category.id,
            name: name.slice(0, 155),
            description: raw.description?.trim() || null,
            dietaryType,
            basePricePaise,
            gstRate,
            gstMode: 'exclusive',
            hsnCode: '996331',
            imageUrl: raw.imageUrl || null,
            kitchenStation: raw.kitchenStation?.trim() || 'main',
            isAvailable: true,
            onlineAvailable: true,
            dineInAvailable: true,
            takeawayAvailable: true,
            sortOrder: existingItems.length + savedItems.length,
          }),
        );

        if (raw.variants?.length) {
          await variantRepo.save(
            raw.variants.map((v, idx) =>
              variantRepo.create({
                tenantId: actor.tenantId,
                outletId: targetOutletId,
                itemId: saved.id,
                name: v.name.slice(0, 64),
                pricePaise: Math.max(0, Math.round(Number(v.priceRupees) * 100)),
                isDefault: idx === 0,
              }),
            ),
          );
        }

        if (raw.addons?.length) {
          await addonRepo.save(
            raw.addons.map((a) =>
              addonRepo.create({
                tenantId: actor.tenantId,
                outletId: targetOutletId,
                itemId: saved.id,
                groupName: (a.groupName || 'Add-ons').slice(0, 80),
                name: a.name.slice(0, 80),
                pricePaise: Math.max(0, Math.round(Number(a.priceRupees) * 100)),
                isRequired: false,
              }),
            ),
          );
        }

        savedItems.push(saved);
      }

      return {
        alreadyImported: false,
        createdCategories,
        createdItems: savedItems.length,
        skippedDuplicates,
        items: savedItems,
      };
    });

    if (jobId) {
      await this.importJobRepo.update(
        { id: jobId, tenantId: actor.tenantId },
        { status: 'completed', importedCount: result.createdItems },
      );
    }
    // Dismiss any earlier review jobs so stale paused banners don't resurface after bulk import.
    await this.importJobRepo.update(
      { tenantId: actor.tenantId, outletId: targetOutletId, status: 'review' },
      { status: 'dismissed' },
    );

    return result;
  }

  async getImportJob(actor: AuthenticatedUser, jobId: string) {
    const job = await this.importJobRepo.findOne({
      where: { id: jobId, tenantId: actor.tenantId },
    });
    if (!job) {
      throw new BadRequestException('Import job not found for your restaurant');
    }
    return job;
  }

  async getActiveImportJob(actor: AuthenticatedUser, outletId?: string) {
    const targetOutletId = outletId ?? actor.outletId;
    const job = await this.importJobRepo.findOne({
      where: { tenantId: actor.tenantId, outletId: targetOutletId, status: 'review' },
      order: { createdAt: 'DESC' },
    });
    if (!job || job.importedCount <= 0) {
      return null;
    }
    return job;
  }

  async dismissImportJob(actor: AuthenticatedUser, jobId: string) {
    await this.importJobRepo.update(
      { id: jobId, tenantId: actor.tenantId },
      { status: 'dismissed' },
    );
    return { dismissed: true };
  }

  async saveSequentialJobItem(
    actor: AuthenticatedUser,
    jobId: string,
    index: number,
    body: {
      name: string;
      categoryId?: string;
      categoryName?: string;
      subcategory?: string | null;
      description?: string;
      dietaryType?: DietaryType;
      basePricePaise: number;
      discountedPricePaise?: number | null;
      gstRate?: number;
      gstMode?: 'inclusive' | 'exclusive';
      hsnCode?: string;
      barcode?: string;
      imageUrl?: string | null;
      kitchenStation?: string;
      prepTimeMins?: number;
      isAvailable?: boolean;
      isRecommended?: boolean;
      dineInAvailable?: boolean;
      takeawayAvailable?: boolean;
      onlineAvailable?: boolean;
    },
  ) {
    const job = await this.importJobRepo.findOne({
      where: { id: jobId, tenantId: actor.tenantId },
    });
    if (!job) {
      throw new BadRequestException('Import job not found for your restaurant');
    }

    const itemsArr: any[] = Array.isArray(job.itemsJson) ? [...job.itemsJson] : [];
    if (index < 0 || index >= itemsArr.length) {
      throw new BadRequestException('Invalid item index in import job');
    }

    const cleanName = (body.name || '').trim();
    if (!cleanName) {
      throw new BadRequestException('Food item name is required');
    }

    const saved = await this.dataSource.transaction(async (manager) => {
      const catRepo = manager.getRepository(CategoryEntity);
      const itemRepo = manager.getRepository(MenuItemEntity);

      let category: CategoryEntity | null = null;
      if (body.categoryId) {
        category = await catRepo.findOne({
          where: { id: body.categoryId, tenantId: actor.tenantId, deletedAt: IsNull() },
        });
      }
      if (!category) {
        const catName = (body.categoryName || itemsArr[index]?.categoryName || 'Non-categorized').trim();
        const allCats = await catRepo.find({
          where: { tenantId: actor.tenantId, outletId: job.outletId, deletedAt: IsNull() },
          order: { sortOrder: 'ASC' },
        });
        category =
          allCats.find((c) => c.name.trim().toLowerCase() === catName.toLowerCase()) || null;
        if (!category) {
          category = await catRepo.save(
            catRepo.create({
              tenantId: actor.tenantId,
              outletId: job.outletId,
              name: catName.slice(0, 115),
              sortOrder: allCats.length,
              isActive: true,
            }),
          );
        }
      }

      const gstNum = Number(body.gstRate ?? 5);
      const gstRate: GstRate = (VALID_GST_RATES as readonly number[]).includes(gstNum)
        ? (gstNum as GstRate)
        : 5;
      const dietaryType: DietaryType =
        body.dietaryType === 'non_veg' || body.dietaryType === 'egg' ? body.dietaryType : 'veg';

      const existingSavedId = itemsArr[index]?.savedItemId;
      let targetItem: MenuItemEntity | null = null;
      if (existingSavedId) {
        targetItem = await itemRepo.findOne({
          where: { id: existingSavedId, tenantId: actor.tenantId, deletedAt: IsNull() },
        });
      }
      if (!targetItem) {
        const catItems = await itemRepo.find({
          where: {
            tenantId: actor.tenantId,
            outletId: job.outletId,
            categoryId: category.id,
            deletedAt: IsNull(),
          },
        });
        targetItem =
          catItems.find((i) => i.name.trim().toLowerCase() === cleanName.toLowerCase()) || null;
      }

      const fields = {
        categoryId: category.id,
        name: cleanName.slice(0, 155),
        subcategory: body.subcategory?.trim() || null,
        description: body.description?.trim() || null,
        dietaryType,
        basePricePaise: Math.max(0, Math.round(Number(body.basePricePaise) || 0)),
        discountedPricePaise:
          body.discountedPricePaise !== null && body.discountedPricePaise !== undefined
            ? Math.max(0, Math.round(Number(body.discountedPricePaise)))
            : null,
        gstRate,
        gstMode: body.gstMode === 'inclusive' ? ('inclusive' as const) : ('exclusive' as const),
        hsnCode: body.hsnCode?.trim() || '996331',
        barcode: body.barcode?.trim() || null,
        imageUrl: body.imageUrl || null,
        kitchenStation: body.kitchenStation?.trim() || 'main',
        prepTimeMins: Math.max(1, Number(body.prepTimeMins) || 15),
        isAvailable: body.isAvailable !== false,
        isRecommended: Boolean(body.isRecommended),
        dineInAvailable: body.dineInAvailable !== false,
        takeawayAvailable: body.takeawayAvailable !== false,
        onlineAvailable: body.onlineAvailable !== false,
      };

      if (targetItem) {
        Object.assign(targetItem, fields);
        return itemRepo.save(targetItem);
      }

      return itemRepo.save(
        itemRepo.create({
          tenantId: actor.tenantId,
          outletId: job.outletId,
          ...fields,
          translations: {},
        }),
      );
    });

    itemsArr[index] = {
      ...itemsArr[index],
      name: saved.name,
      priceRupees: saved.basePricePaise / 100,
      imageUrl: saved.imageUrl,
      status: 'completed',
      savedItemId: saved.id,
      error: null,
    };

    const completedCount = itemsArr.filter((it) => it.status === 'completed').length;
    const allDone = itemsArr.every(
      (it) => it.status === 'completed' || it.status === 'skipped' || it.status === 'failed',
    );

    await this.importJobRepo.update(job.id, {
      itemsJson: itemsArr as any,
      importedCount: completedCount,
      status: allDone ? 'completed' : 'review',
    });

    return {
      item: saved,
      jobStatus: allDone ? 'completed' : 'review',
      completedCount,
    };
  }

  async updateSequentialJobItemStatus(
    actor: AuthenticatedUser,
    jobId: string,
    index: number,
    status: 'skipped' | 'failed' | 'pending',
    error?: string,
  ) {
    const job = await this.importJobRepo.findOne({
      where: { id: jobId, tenantId: actor.tenantId },
    });
    if (!job) {
      throw new BadRequestException('Import job not found for your restaurant');
    }
    const itemsArr: any[] = Array.isArray(job.itemsJson) ? [...job.itemsJson] : [];
    if (index < 0 || index >= itemsArr.length) {
      throw new BadRequestException('Invalid item index in import job');
    }

    itemsArr[index] = {
      ...itemsArr[index],
      status,
      error: error || null,
    };

    const allDone = itemsArr.every(
      (it) => it.status === 'completed' || it.status === 'skipped' || it.status === 'failed',
    );
    await this.importJobRepo.update(job.id, {
      itemsJson: itemsArr as any,
      status: allDone ? 'completed' : 'review',
    });

    return { index, status, jobStatus: allDone ? 'completed' : 'review' };
  }

  private extractJsonArray(rawText: string): any[] {
    const cleaned = rawText.replace(/```json/gi, '').replace(/```/g, '').trim();
    const start = cleaned.indexOf('[');
    const end = cleaned.lastIndexOf(']');
    const slice = start !== -1 && end > start ? cleaned.slice(start, end + 1) : cleaned;
    try {
      const parsed = JSON.parse(slice);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private buildFallbackDishSvg(name: string): string {
    const initials = name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() || '')
      .join('');
    const safeText = (initials || 'FD').replace(/[^A-Z0-9]/g, '');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><rect width="256" height="256" rx="24" fill="#EEF4FF"/><circle cx="128" cy="128" r="76" fill="#FFFFFF" stroke="#C7D9FD" stroke-width="4"/><text x="128" y="142" text-anchor="middle" font-family="system-ui,sans-serif" font-size="44" font-weight="700" fill="#1D63ED">${safeText}</text></svg>`;
    return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  }
}
