import { randomBytes } from 'node:crypto';
import { vi } from 'vitest';
import { installBillingStatusFixture } from './billingStatusFixture';

// #3816 stage 3: a fixture's hand-written Billing Event keeps its persisted status.
installBillingStatusFixture();

// #4860: a card is not saved without the master key of its gym's key.
process.env.PAYMENT_TOKENS_ENCRYPTION_KEY ??= randomBytes(32).toString('base64');

// Mock @clerk/backend so tests need no live Clerk instance.
// verifyToken accepts any token and resolves to a fixed userId.
// createClerkClient returns a stub that looks like a regular (non-superadmin) user.
vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockResolvedValue({
          publicMetadata: {},
          fullName: 'Test User',
          firstName: 'Test',
          lastName: 'User',
        }),
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
      invitations: {
        createInvitation: vi.fn().mockResolvedValue({ id: 'inv-test-id' }),
        revokeInvitation: vi.fn().mockResolvedValue({}),
      },
      emailAddresses: {
        getEmailAddress: vi.fn().mockResolvedValue({ emailAddress: 'test@example.com' }),
      },
    })),
  };
});
