import { ticketReference } from './ticket-reference';

it('distinguishes concurrent tickets within a single millisecond', () => {
  jest.useFakeTimers();
  try {
    for (const prefix of ['ORD', 'KOT', 'VOID'] as const) {
      const refs = Array.from({ length: 100 }, () => ticketReference(prefix));
      expect(new Set(refs).size).toBe(refs.length);
      expect(refs[0]).toMatch(new RegExp(`^${prefix}-[A-F0-9]{16}$`));
    }
  } finally {
    jest.useRealTimers();
  }
});
