import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import * as XLSX from 'xlsx';
import { assertGstRate, assertPaise, GstMode, GstRate } from '../../../common/money.util';
import { CategoryEntity } from '../entities/category.entity';
import { DietaryType, MenuItemEntity } from '../entities/menu-item.entity';

export interface ParsedMenuRow {
  category: string;
  name: string;
  description?: string;
  dietaryType: DietaryType;
  basePricePaise: number;
  gstRate: GstRate;
  gstMode: GstMode;
  hsnCode?: string;
  kitchenStation?: string;
}

export interface ImportMenuResult {
  importedCount: number;
  categoriesCreated: number;
  errors: Array<{ row: number; message: string }>;
}

@Injectable()
export class MenuImportService {
  constructor(private readonly dataSource: DataSource) {}

  parseSpreadsheet(buffer: Buffer): {
    rows: ParsedMenuRow[];
    errors: Array<{ row: number; message: string }>;
  } {
    const workbook = XLSX.read(buffer, { type: 'buffer' });
    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) {
      throw new BadRequestException('Spreadsheet contains no sheets');
    }

    const sheet = workbook.Sheets[firstSheetName];
    const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
      defval: '',
    });

    const rows: ParsedMenuRow[] = [];
    const errors: Array<{ row: number; message: string }> = [];

    rawRows.forEach((raw, idx) => {
      const rowNum = idx + 2; // 1-indexed + header row
      try {
        const category = String(raw.category ?? raw.Category ?? '').trim();
        const name = String(raw.name ?? raw.Name ?? '').trim();
        if (!category || !name) {
          throw new Error('category and name are required');
        }

        let basePricePaise: number;
        if (raw.price_paise !== undefined && raw.price_paise !== '') {
          basePricePaise = assertPaise(Number(raw.price_paise), 'price_paise');
        } else if (raw.price_rupees !== undefined && raw.price_rupees !== '') {
          const rupees = Number(raw.price_rupees);
          if (Number.isNaN(rupees) || rupees < 0) {
            throw new Error('price_rupees must be a non-negative number');
          }
          basePricePaise = Math.round(rupees * 100);
        } else {
          throw new Error('price_paise or price_rupees is required');
        }

        const rawDiet = String(raw.dietary_type ?? 'veg')
          .trim()
          .toLowerCase();
        if (!['veg', 'non_veg', 'egg'].includes(rawDiet)) {
          throw new Error(`Invalid dietary_type: ${rawDiet}`);
        }

        const rawGst = raw.gst_rate !== undefined && raw.gst_rate !== '' ? Number(raw.gst_rate) : 5;
        const gstRate = assertGstRate(rawGst);

        const rawMode = String(raw.gst_mode ?? 'exclusive')
          .trim()
          .toLowerCase();
        if (!['inclusive', 'exclusive'].includes(rawMode)) {
          throw new Error(`Invalid gst_mode: ${rawMode}`);
        }

        rows.push({
          category,
          name,
          description: String(raw.description ?? '').trim() || undefined,
          dietaryType: rawDiet as DietaryType,
          basePricePaise,
          gstRate,
          gstMode: rawMode as GstMode,
          hsnCode: String(raw.hsn_code ?? '').trim() || undefined,
          kitchenStation: String(raw.kitchen_station ?? 'main').trim() || 'main',
        });
      } catch (err) {
        errors.push({
          row: rowNum,
          message: err instanceof Error ? err.message : 'Invalid row',
        });
      }
    });

    return { rows, errors };
  }

  async importBuffer(
    tenantId: string,
    outletId: string,
    buffer: Buffer,
  ): Promise<ImportMenuResult> {
    const { rows, errors } = this.parseSpreadsheet(buffer);
    if (rows.length === 0) {
      return { importedCount: 0, categoriesCreated: 0, errors };
    }

    let categoriesCreated = 0;
    let importedCount = 0;

    await this.dataSource.transaction(async (manager) => {
      const categoryCache = new Map<string, CategoryEntity>();
      const existingCats = await manager.find(CategoryEntity, {
        where: { tenantId, outletId },
      });
      existingCats.forEach((c) => categoryCache.set(c.name.toLowerCase(), c));

      for (const row of rows) {
        let cat = categoryCache.get(row.category.toLowerCase());
        if (!cat) {
          cat = await manager.save(
            manager.create(CategoryEntity, {
              tenantId,
              outletId,
              name: row.category,
              sortOrder: categoryCache.size,
              isActive: true,
            }),
          );
          categoryCache.set(row.category.toLowerCase(), cat);
          categoriesCreated += 1;
        }

        await manager.save(
          manager.create(MenuItemEntity, {
            tenantId,
            outletId,
            categoryId: cat.id,
            name: row.name,
            description: row.description ?? null,
            dietaryType: row.dietaryType,
            basePricePaise: row.basePricePaise,
            gstRate: row.gstRate,
            gstMode: row.gstMode,
            hsnCode: row.hsnCode ?? null,
            kitchenStation: row.kitchenStation ?? 'main',
            isAvailable: true,
            translations: {},
          }),
        );
        importedCount += 1;
      }
    });

    return { importedCount, categoriesCreated, errors };
  }
}
