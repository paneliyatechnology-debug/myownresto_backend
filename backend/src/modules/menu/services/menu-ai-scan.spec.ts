import { ServiceUnavailableException } from '@nestjs/common';
import { MenuAiService } from './menu-ai.service';

describe('menu card scanner errors', () => {
  const originalFetch = global.fetch;
  const originalGemini = process.env.GEMINI_API_KEY;
  const originalOpenAi = process.env.OPENAI_API_KEY;
  afterEach(() => { global.fetch = originalFetch; if (originalGemini === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = originalGemini; if (originalOpenAi === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = originalOpenAi; });
  it('reports provider quota errors rather than blaming the image', async () => {
    process.env.GEMINI_API_KEY = 'test-key'; delete process.env.OPENAI_API_KEY;
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 429 }) as any;
    const jobs = { update: jest.fn().mockResolvedValue({}), create: jest.fn((x) => x), save: jest.fn(async (x) => ({ ...x, id: 'job' })) };
    const service = new MenuAiService({} as any, {} as any, {} as any, jobs as any);
    await expect(service.parseMenuCard({ tenantId: 't', outletId: 'o', userId: 'u' } as any, Buffer.from('x'), 'image/png', 'menu.png')).rejects.toThrow(ServiceUnavailableException);
    expect(jobs.update).toHaveBeenLastCalledWith('job', expect.objectContaining({ status: 'failed', errorMessage: expect.stringContaining('usage limit') }));
  });
});
