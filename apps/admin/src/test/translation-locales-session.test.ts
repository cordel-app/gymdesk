import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * On a page reload the languages were requested before the session was ready: the request went out
 * with no token, answered 401 and was never repeated, so the translations' globe did not appear.
 */
const state = vi.hoisted(() => ({ loading: true, apiFetch: vi.fn() }));

vi.mock('@/context/GymContext', () => ({ useGym: () => ({ loading: state.loading }) }));
vi.mock('@/lib/apiClient', () => ({ useApiClient: () => ({ apiFetch: state.apiFetch }) }));
// No DOM in this suite: a render is one call of the hook, and its effect runs on every render.
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useState: (initial: unknown) => [initial, () => {}],
  useEffect: (effect: () => void) => { effect(); },
}));

import { useWorkoutTemplateLocales as renderLocales } from '../app/[locale]/workout-templates/WorkoutTemplateTextFields';

describe('useWorkoutTemplateLocales', () => {
  beforeEach(() => {
    state.apiFetch.mockReset().mockResolvedValue({ base_locale: 'en', translatable: ['es', 'ca'] });
  });

  it('asks for nothing until the session and the gym are ready, then asks', () => {
    state.loading = true;
    renderLocales('/training-plans/locales');
    expect(state.apiFetch).not.toHaveBeenCalled();

    state.loading = false;
    renderLocales('/training-plans/locales');
    expect(state.apiFetch).toHaveBeenCalledTimes(1);
    expect(state.apiFetch).toHaveBeenCalledWith('/training-plans/locales');
  });
});
