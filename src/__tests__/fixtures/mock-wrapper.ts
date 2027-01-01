import type { HooksWrapper } from '../../hooks/hooks-wrapper.js';

const BASE_MOCK_WRAPPER = {
  runHook: async () => {},
  snapshot: { entries: [] },
  dispose: () => {},
  createHostEventHandlers: () => ({}),
} as unknown as HooksWrapper;

export const createMockWrapper = (overrides: Partial<HooksWrapper> = {}): HooksWrapper =>
  ({ ...BASE_MOCK_WRAPPER, ...overrides }) as unknown as HooksWrapper;
