/**
 * Fields no webhook payload may ever carry (docs/PLAN.md Appendix M, "Never sent").
 *
 * It lives here rather than inside one suite because it is a promise about *every* payload builder,
 * and the copy that is easiest to forget is the one a new area writes. Held over the envelopes a
 * suite produces, a field added to a builder later fails there rather than in the wild.
 *
 * `Order.statusPageToken` is a capability, the gift-card pair is money, and the rest is auth.
 */
export const NEVER_SENT = ["statusPageToken", "clientIp", "codeHash", "encryptedCode", "sharedSecret", "passwordHash", "sessionToken"];
