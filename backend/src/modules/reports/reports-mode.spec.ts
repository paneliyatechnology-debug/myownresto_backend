import { ReportsService } from './reports.module';

describe('financial reports by payment mode', () => {
  it('excludes test orders and test payments from revenue, GST and collections', async () => {
    const orderRepo = { find: jest.fn().mockResolvedValue([
      { paymentMode: 'live', status: 'settled', totalPaise: 10000, gstPaise: 500, cgstPaise: 250, sgstPaise: 250, discountPaise: 0 },
      { paymentMode: 'test', status: 'settled', totalPaise: 145500, gstPaise: 10000, cgstPaise: 5000, sgstPaise: 5000, discountPaise: 0 },
    ]) };
    const paymentRepo = { find: jest.fn().mockResolvedValue([
      { paymentMode: 'live', provider: 'manual', status: 'captured', method: 'cash', amountPaise: 10000, refundedPaise: 0 },
      { paymentMode: 'test', provider: 'razorpay_test', status: 'captured', method: 'upi', amountPaise: 145500, refundedPaise: 0 },
    ]) };
    const expenses = { find: jest.fn().mockResolvedValue([]) };
    const service = new ReportsService(orderRepo as any, paymentRepo as any, expenses as any, {} as any);
    const report = await service.getDashboardSummary('tenant-a', 'outlet-a');
    expect(report.grossSalesPaise).toBe(10000);
    expect(report.totalGstPaise).toBe(500);
    expect(report.byPaymentMode).toMatchObject({ cash: 10000, upi: 0 });
    expect(orderRepo.find).toHaveBeenCalledWith({ where: { tenantId: 'tenant-a', outletId: 'outlet-a', paymentMode: 'live' } });
  });
});
