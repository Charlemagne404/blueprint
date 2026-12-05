const test = require("node:test");
const assert = require("node:assert/strict");

const {
  DISCORD_OAUTH_SCOPE,
  buildAuthorizationUrl,
  buildSessionUser,
  createOAuthTransaction,
  exchangeDiscordCode,
  fetchDiscordUser,
  isOAuthTransactionFresh,
} = require("../src/discord-oauth");

test("Discord OAuth transactions use state and S256 PKCE", () => {
  const transaction = createOAuthTransaction({
    returnTo: "/dashboard/123",
    now: 1_700_000_000_000,
  });
  const url = new URL(
    buildAuthorizationUrl({
      clientId: "client-123",
      codeChallenge: transaction.codeChallenge,
      redirectUri: "https://blueprint.example/auth/discord/callback",
      state: transaction.state,
    }),
  );

  assert.equal(url.origin, "https://discord.com");
  assert.equal(url.pathname, "/oauth2/authorize");
  assert.equal(url.searchParams.get("client_id"), "client-123");
  assert.equal(url.searchParams.get("redirect_uri"), "https://blueprint.example/auth/discord/callback");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("scope"), DISCORD_OAUTH_SCOPE);
  assert.equal(url.searchParams.get("state"), transaction.state);
  assert.equal(url.searchParams.get("code_challenge"), transaction.codeChallenge);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(isOAuthTransactionFresh(transaction, 1_700_000_000_000 + 60_000), true);
  assert.equal(isOAuthTransactionFresh(transaction, 1_700_000_000_000 + 601_000), false);
});

test("Discord code exchange sends the authorization code server-side", async () => {
  let requestUrl = "";
  let requestBody = "";
  const payload = await exchangeDiscordCode({
    clientId: "client-123",
    clientSecret: "client-secret",
    code: "authorization-code",
    codeVerifier: "code-verifier",
    redirectUri: "https://blueprint.example/auth/discord/callback",
    fetchImpl: async (url, options) => {
      requestUrl = url;
      requestBody = options.body.toString();
      return new Response(JSON.stringify({ access_token: "blueprint-test-access-token" }), {
        headers: { "Content-Type": "application/json" },
        status: 200,
      });
    },
  });

  const form = new URLSearchParams(requestBody);
  assert.equal(requestUrl, "https://discord.com/api/v10/oauth2/token");
  assert.equal(form.get("client_id"), "client-123");
  assert.equal(form.get("client_secret"), "client-secret");
  assert.equal(form.get("code"), "authorization-code");
  assert.equal(form.get("code_verifier"), "code-verifier");
  assert.equal(form.get("grant_type"), "authorization_code");
  assert.equal(payload.access_token, "blueprint-test-access-token");
});

test("Discord profile data becomes a Blueprint session user", async () => {
  const user = await fetchDiscordUser("discord-access-token", async (url, options) => {
    assert.equal(url, "https://discord.com/api/v10/users/@me");
    assert.equal(options.headers.Authorization, "Bearer discord-access-token");
    return new Response(
      JSON.stringify({
        avatar: "avatar-hash",
        global_name: "Server Operator",
        id: "123456789012345678",
        username: "operator",
      }),
      { headers: { "Content-Type": "application/json" }, status: 200 },
    );
  });

  assert.deepEqual(buildSessionUser(user), {
    avatarUrl: "https://cdn.discordapp.com/avatars/123456789012345678/avatar-hash.png?size=256",
    discordLinked: true,
    discordProviderUsername: "operator",
    discordUserId: "123456789012345678",
    id: "123456789012345678",
    username: "Server Operator",
  });
});

test("invalid Discord profile identifiers are rejected", () => {
  assert.throws(
    () => buildSessionUser({ id: "not-a-snowflake", username: "operator" }),
    (error) => error.code === "discord_profile_invalid" && error.statusCode === 502,
  );
});
