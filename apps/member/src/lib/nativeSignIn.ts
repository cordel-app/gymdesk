/**
 * #1075 (mobile app WP3b) — how a native Apple identity token becomes a Clerk
 * session. One function, on purpose.
 *
 * **This is unverified on a device.** It needs an Apple Developer account (the
 * Services ID, Team ID, Key ID and private key of Clerk's Apple connection, and
 * the *Sign in with Apple* capability on the App ID) and an iPhone. It is
 * written the way Clerk's own native SDKs exchange an Apple token
 * (`@clerk/clerk-expo`'s `useSignInWithApple()`), with what the Google flow
 * taught us on top (#1285). Whatever the device test finds, this is the only
 * place that changes.
 *
 * Three of its answers are the rule rather than the implementation.
 *
 * **The token goes to `signIn.create({ strategy: 'oauth_token_apple' })`.**
 * Clerk verifies the token against the Apple connection's Bundle ID / Services
 * ID; the nonce the sheet was opened with (`googleSignInNonce()`, reused) is
 * Apple's replay protection, and Clerk is not handed it.
 *
 * **A transfer becomes a sign-up**, as Clerk's own Apple button does: an Apple
 * identity with no Clerk user answers `firstFactorVerification.status ===
 * 'transferable'`, and `signUp.create({ transfer: true })` completes it — which
 * Clerk's restricted mode still only allows for an invited email (a *Hide My
 * Email* relay address is linked by the invitation's member id, `POST /me/link`).
 *
 * **Activating the session is not the end**: the Google flow stayed on the
 * login with no error until #1285 made it navigate, so this lands on the
 * locale's home itself (`navigate`). Anything that is not a complete sign-in or
 * sign-up throws, and the button reports it.
 */
export async function signInWithAppleToken(
  clerk: any,
  token: string,
  navigate: () => void | Promise<void>,
): Promise<void> {
  const signIn = await clerk.client.signIn.create({ strategy: 'oauth_token_apple', token });

  let sessionId: string | null = null;
  if (signIn?.status === 'complete') {
    sessionId = signIn.createdSessionId ?? null;
  } else if (signIn?.firstFactorVerification?.status === 'transferable') {
    const signUp = await clerk.client.signUp.create({ transfer: true });
    if (signUp?.status !== 'complete') throw new Error(`apple_sign_up_${signUp?.status ?? 'incomplete'}`);
    sessionId = signUp.createdSessionId ?? null;
  } else {
    throw new Error(`apple_sign_in_${signIn?.status ?? 'incomplete'}`);
  }

  if (!sessionId) throw new Error('apple_sign_in_no_session');
  await clerk.setActive({ session: sessionId });
  await navigate();
}
