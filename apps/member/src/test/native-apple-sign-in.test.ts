import { describe, expect, it, vi } from 'vitest';
import { signInWithAppleToken } from '../lib/nativeSignIn';

// #1075: the one place a native Apple token becomes a Clerk session. Unverified
// on a device until the Apple account exists; these pin the three outcomes it
// must handle the way Clerk's own native SDKs do.

function fakeClerk(signIn: unknown, signUp: unknown = null) {
  return {
    client: {
      signIn: { create: vi.fn().mockResolvedValue(signIn) },
      signUp: { create: vi.fn().mockResolvedValue(signUp) },
    },
    setActive: vi.fn().mockResolvedValue(undefined),
  };
}

describe('signInWithAppleToken', () => {
  it('exchanges the token, activates the session and navigates', async () => {
    const clerk = fakeClerk({ status: 'complete', createdSessionId: 'sess_1' });
    const navigate = vi.fn();
    await signInWithAppleToken(clerk, 'tok', navigate);
    expect(clerk.client.signIn.create).toHaveBeenCalledWith({ strategy: 'oauth_token_apple', token: 'tok' });
    expect(clerk.setActive).toHaveBeenCalledWith({ session: 'sess_1' });
    expect(navigate).toHaveBeenCalledOnce();
  });

  it('completes a transferable identity as a sign-up', async () => {
    const clerk = fakeClerk(
      { status: 'needs_identifier', firstFactorVerification: { status: 'transferable' } },
      { status: 'complete', createdSessionId: 'sess_2' },
    );
    const navigate = vi.fn();
    await signInWithAppleToken(clerk, 'tok', navigate);
    expect(clerk.client.signUp.create).toHaveBeenCalledWith({ transfer: true });
    expect(clerk.setActive).toHaveBeenCalledWith({ session: 'sess_2' });
    expect(navigate).toHaveBeenCalledOnce();
  });

  it('throws, without activating anything, when Clerk does not complete it', async () => {
    const clerk = fakeClerk({ status: 'needs_second_factor' });
    const navigate = vi.fn();
    await expect(signInWithAppleToken(clerk, 'tok', navigate)).rejects.toThrow('apple_sign_in_needs_second_factor');
    expect(clerk.setActive).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('throws when a transfer is refused (restricted mode, no invitation)', async () => {
    const clerk = fakeClerk(
      { status: 'needs_identifier', firstFactorVerification: { status: 'transferable' } },
      { status: 'missing_requirements' },
    );
    await expect(signInWithAppleToken(clerk, 'tok', vi.fn())).rejects.toThrow('apple_sign_up_missing_requirements');
    expect(clerk.setActive).not.toHaveBeenCalled();
  });
});
