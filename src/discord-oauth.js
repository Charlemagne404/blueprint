"use strict";

const crypto = require("node:crypto");

const { readResponseText } = require("./http-client");

const DISCORD_AUTHORIZE_URL = "https://discord.com/oauth2/authorize";
const DISCORD_TOKEN_URL = "https://discord.com/api/v10/oauth2/token";
const DISCORD_USER_URL = "https://discord.com/api/v10/users/@me";
const DISCORD_OAUTH_SCOPE = "identify";
const OAUTH_TRANSACTION_MAX_AGE_MS = 10 * 60 * 1000;

function createOAuthTransaction({ returnTo, now = Date.now() } = {}) {
  const state = crypto.randomBytes(32).toString("base64url");
  const codeVerifier = crypto.randomBytes(48).toString("base64url");
  const codeChallenge = crypto
    .createHash("sha256")
    .update(codeVerifier)
    .digest("base64url");

  return {
    codeChallenge,
    codeVerifier,
    createdAt: now,
    returnTo,
    state,
  };
}

function isOAuthTransactionFresh(transaction, now = Date.now()) {
  const createdAt = Number(transaction?.createdAt);
  return Number.isFinite(createdAt) && now - createdAt >= 0 && now - createdAt <= OAUTH_TRANSACTION_MAX_AGE_MS;
}

function buildAuthorizationUrl({ clientId, redirectUri, state, codeChallenge }) {
  const url = new URL(DISCORD_AUTHORIZE_URL);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", DISCORD_OAUTH_SCOPE);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

async function exchangeDiscordCode({
  clientId,
  clientSecret,
  code,
  codeVerifier,
  fetchImpl = fetch,
  redirectUri,
}) {
  const response = await fetchImpl(DISCORD_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      code_verifier: codeVerifier,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
    }),
  });

  const payload = await parseJsonResponse(response);
  if (!response.ok || !payload.access_token) {
    throw createOAuthError(
      payload.error_description || payload.message || "Discord authorization could not be completed.",
      response.status || 502,
      "discord_token_exchange_failed",
    );
  }

  return payload;
}

async function fetchDiscordUser(accessToken, fetchImpl = fetch) {
  const response = await fetchImpl(DISCORD_USER_URL, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
  });

  const payload = await parseJsonResponse(response);
  if (!response.ok || !payload.id) {
    throw createOAuthError(
      payload.message || "Discord account details could not be loaded.",
      response.status || 502,
      "discord_profile_fetch_failed",
    );
  }

  return payload;
}

function buildSessionUser(discordUser) {
  const discordUserId = String(discordUser?.id || "").trim();
  if (!/^\d{16,20}$/.test(discordUserId)) {
    throw createOAuthError("Discord returned an invalid account identifier.", 502, "discord_profile_invalid");
  }

  const username = String(discordUser.global_name || discordUser.username || "Discord user")
    .trim()
    .slice(0, 80) || "Discord user";
  const discordProviderUsername = String(discordUser.username || username).trim().slice(0, 120);
  const avatarHash = String(discordUser.avatar || "").trim();

  return {
    avatarUrl: avatarHash
      ? `https://cdn.discordapp.com/avatars/${discordUserId}/${encodeURIComponent(avatarHash)}.png?size=256`
      : "",
    discordLinked: true,
    discordProviderUsername,
    discordUserId,
    id: discordUserId,
    username,
  };
}

async function parseJsonResponse(response) {
  const responseText = await readResponseText(response);
  if (!responseText) {
    return {};
  }

  try {
    return JSON.parse(responseText);
  } catch {
    return {};
  }
}

function createOAuthError(message, statusCode, code) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

module.exports = {
  DISCORD_AUTHORIZE_URL,
  DISCORD_OAUTH_SCOPE,
  DISCORD_TOKEN_URL,
  DISCORD_USER_URL,
  OAUTH_TRANSACTION_MAX_AGE_MS,
  buildAuthorizationUrl,
  buildSessionUser,
  createOAuthTransaction,
  exchangeDiscordCode,
  fetchDiscordUser,
  isOAuthTransactionFresh,
};
