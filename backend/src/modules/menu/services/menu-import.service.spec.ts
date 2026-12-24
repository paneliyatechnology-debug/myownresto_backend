import { DataSource } from 'typeorm';
import * as XLSX from 'xlsx';
import { MenuImportService } from './menu-import.service';

describe('MenuImportService (CSV & Excel import)', () => {
  let service: MenuImportService;

  beforeEach(() => {
    service = new MenuImportService({} as DataSource);
  });

  it('parses valid CSV rows and converts price_rupees to integer paise', () => {
    const csv = [
      'category,name,description,dietary_type,price_rupees,gst_rate,gst_mode,hsn_code,kitchen_station',
      'Starters,Paneer Tikka,Grilled paneer,veg,280,5,exclusive,996331,tandoor',
      'Beverages,Masala Chai,Spiced tea,veg,60,5,inclusive,996331,beverages',
    ].join('\n');

    const { rows, errors } = service.parseSpreadsheet(Buffer.from(csv, 'utf-8'));
    expect(errors).toHaveLength(0);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      category: 'Starters',
      name: 'Paneer Tikka',
      dietaryType: 'veg',
      basePricePaise: 28000,
      gstRate: 5,
      gstMode: 'exclusive',
      kitchenStation: 'tandoor',
    });
    expect(rows[1].basePricePaise).toBe(6000);
    expect(rows[1].gstMode).toBe('inclusive');
  });

  it('parses Excel (.xlsx) workbook buffers', () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet([
      {
        category: 'Mains',
        name: 'Dal Makhani',
        dietary_type: 'veg',
        price_paise: 32000,
        gst_rate: 5,
        gst_mode: 'exclusive',
      },
    ]);
    XLSX.utils.book_append_sheet(wb, ws, 'Menu');
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;

    const { rows, errors } = service.parseSpreadsheet(buffer);
    expect(errors).toHaveLength(0);
    expect(rows).toHaveLength(1);
    expect(rows[0].basePricePaise).toBe(32000);
  });

  it('collects row-level errors for invalid GST rate or missing fields', () => {
    const csv = [
      'category,name,dietary_type,price_rupees,gst_rate',
      'Mains,Bad GST Dish,veg,200,15',
      ',Missing Category,veg,100,5',
    ].join('\n');

    const { rows, errors } = service.parseSpreadsheet(Buffer.from(csv, 'utf-8'));
    expect(rows).toHaveLength(0);
    expect(errors).toHaveLength(2);
    expect(errors[0].row).toBe(2);
    expect(errors[0].message).toContain('Invalid GST rate');
    expect(errors[1].row).toBe(3);
  });
});
