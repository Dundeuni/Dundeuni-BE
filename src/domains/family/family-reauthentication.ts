import type { IncomingHttpHeaders } from 'node:http';

export abstract class FamilyReauthentication {
  /**
   * Verify and consume a fresh, single-use credential issued by the auth
   * service for this user, family and the safe-code write action.
   */
  abstract verifySafeCodeWrite(
    userId: string,
    familyId: string,
    headers: Readonly<IncomingHttpHeaders>,
  ): Promise<boolean>;
}
