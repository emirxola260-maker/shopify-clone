import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GOOGLE_REFUSALS, googleCredentials, googleLoginNotice, googleSignInEnabled, googleSignInErrorMessage } from "@/lib/google-sign-in";
import { checkEnv } from "@/lib/env";

/**
 * The pure half of Sign in with Google: whether it is on at all, what the boot check says about a
 * half-configured client, and what /login tells a person Google sent back with an error. The flow
 * itself is tests/integration/google-sign-in.test.ts.
 */

const BOTH = { GOOGLE_CLIENT_ID: "id.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "secret" };

describe("googleCredentials", () => {
  it("is on only when both values are set", () => {
    expect(googleCredentials(BOTH)).toEqual({ clientId: "id.apps.googleusercontent.com", clientSecret: "secret" });
    expect(googleSignInEnabled(BOTH)).toBe(true);
  });

  it("is off with neither, and off with only one", () => {
    expect(googleCredentials({})).toBeNull();
    expect(googleCredentials({ GOOGLE_CLIENT_ID: BOTH.GOOGLE_CLIENT_ID })).toBeNull();
    expect(googleCredentials({ GOOGLE_CLIENT_SECRET: BOTH.GOOGLE_CLIENT_SECRET })).toBeNull();
    expect(googleSignInEnabled({ GOOGLE_CLIENT_ID: BOTH.GOOGLE_CLIENT_ID })).toBe(false);
  });

  /** A value pasted from the console with a trailing newline is the typo this invites. */
  it("trims, and treats a blank value as unset", () => {
    expect(googleCredentials({ GOOGLE_CLIENT_ID: " id \n", GOOGLE_CLIENT_SECRET: "\tsecret " })).toEqual({ clientId: "id", clientSecret: "secret" });
    expect(googleCredentials({ GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "   " })).toBeNull();
  });
});

describe("the boot check", () => {
  it("warns when exactly one of the two is set, naming the one that is missing", () => {
    const idOnly = checkEnv({ GOOGLE_CLIENT_ID: "id" });
    expect(idOnly.fatal).toEqual([]);
    expect(idOnly.warnings).toHaveLength(1);
    expect(idOnly.warnings[0]).toContain("GOOGLE_CLIENT_SECRET is not set");

    const secretOnly = checkEnv({ GOOGLE_CLIENT_SECRET: "secret" });
    expect(secretOnly.warnings).toHaveLength(1);
    expect(secretOnly.warnings[0]).toContain("GOOGLE_CLIENT_ID is not set");
  });

  it("says nothing when both or neither are set, and never makes either required", () => {
    expect(checkEnv({}).warnings).toEqual([]);
    expect(checkEnv(BOTH).warnings).toEqual([]);
    // production requires its four; Google is not one of them
    const production = { NODE_ENV: "production", GOOGLE_CLIENT_ID: "id" };
    expect(checkEnv(production).fatal.some((f) => f.includes("GOOGLE"))).toBe(false);
  });
});

describe("googleSignInErrorMessage", () => {
  const CODES = [
    GOOGLE_REFUSALS.inviteOnly,
    GOOGLE_REFUSALS.providerEmailUnverified,
    GOOGLE_REFUSALS.customerAccount,
    "account_not_linked",
    "email_not_verified",
    "access_denied",
    "state_mismatch",
  ];

  it("has a sentence of its own for every refusal the server can send back", () => {
    const messages = CODES.map((code) => googleSignInErrorMessage(code));
    for (const [i, message] of messages.entries()) expect(message, CODES[i]).toBeTruthy();
    expect(new Set(messages).size).toBe(CODES.length);
  });

  it("says what to do: an invitation, a password, a different Google account", () => {
    expect(googleSignInErrorMessage(GOOGLE_REFUSALS.inviteOnly)).toMatch(/invit/i);
    expect(googleSignInErrorMessage("account_not_linked")).toMatch(/password/i);
    expect(googleSignInErrorMessage(GOOGLE_REFUSALS.customerAccount)).toMatch(/different Google account/i);
    expect(googleSignInErrorMessage("access_denied")).toMatch(/cancel/i);
  });

  it("groups the ways a round trip goes stale under one sentence", () => {
    const stale = googleSignInErrorMessage("state_mismatch");
    for (const code of ["state_invalid", "state_not_found", "invalid_code", "no_code"]) expect(googleSignInErrorMessage(code), code).toBe(stale);
  });

  /** ?error= is anybody's to write, so it only ever selects one of our sentences and never appears in one. */
  it("answers an unknown code with the general sentence, never with the code itself", () => {
    const general = googleSignInErrorMessage("unable_to_create_user");
    expect(general).toBeTruthy();
    const crafted = googleSignInErrorMessage("Call 555-0100 to restore your account");
    expect(crafted).toBe(general);
    expect(crafted).not.toContain("555");
  });

  it("is silent when there is no error to report", () => {
    expect(googleSignInErrorMessage(undefined)).toBeNull();
    expect(googleSignInErrorMessage("")).toBeNull();
    expect(googleSignInErrorMessage(["access_denied", "state_mismatch"])).toBeNull();
  });

  /**
   * `account_not_linked` usually means somebody registered this address with a password and never
   * verified it — quite possibly not the person reading. Verifying it first would let Google link onto
   * a row whose password and sessions are someone else's. A reset first replaces that password and
   * (revokeSessionsOnPasswordReset in src/server/auth.ts) ends every session it opened, so the sentence
   * puts the reset first and says why.
   */
  it("sends an account Google could not link through a password reset before anything else", () => {
    const sentence = googleSignInErrorMessage("account_not_linked")!;
    expect(sentence).toMatch(/reset (its|your|the) password first/i);
    expect(sentence).toMatch(/signs? out/i);
    expect(sentence.search(/reset/i)).toBeLessThan(sentence.search(/verif/i));
  });
});

describe("the notice on /login", () => {
  /** With Google off there is no button and no round trip to report on, so /login stays as it was. */
  it("is shown only while Sign in with Google is switched on", () => {
    expect(googleLoginNotice(BOTH, "state_mismatch")).toBe(googleSignInErrorMessage("state_mismatch"));
    expect(googleLoginNotice(BOTH, undefined)).toBeNull();
    expect(googleLoginNotice({}, "state_mismatch")).toBeNull();
    expect(googleLoginNotice({ GOOGLE_CLIENT_ID: "id" }, "access_denied")).toBeNull();
  });
});

/**
 * Both names are read through an env record (`googleCredentials(process.env)`), which the
 * `process.env.NAME` scan in tests/unit/docs.test.ts cannot see, so this is what notices them going
 * missing from the documents — along with the one value Google has to be given character for character.
 */
describe("the documents", () => {
  const read = (relative: string) => readFileSync(path.resolve(__dirname, "../..", relative), "utf8");

  it("declare both variables and the redirect URI Google must be given", () => {
    const envExample = read(".env.example");
    const deploy = read("docs/DEPLOY.md");
    for (const name of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]) {
      expect(envExample).toMatch(new RegExp(`^${name}=`, "m"));
      expect(deploy).toContain(name);
    }
    for (const text of [envExample, deploy]) expect(text).toContain("http://localhost:3210/api/auth/callback/google");
  });
});
