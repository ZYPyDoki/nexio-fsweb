"use strict";
const crypto = require("node:crypto");
const { config } = require("./config");
const { db } = require("./db");

function hash(token) { return crypto.createHash("sha256").update(token).digest("hex"); }

function cookieOptions(maxAgeSec) {
  const secure = /^https:\/\//i.test(config.publicBaseUrl);
  return {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure,
    maxAge: maxAgeSec,
  };
}

async function issue(reply, openId) {
  const token = crypto.randomBytes(32).toString("base64url");
  const ttlMs = config.session.ttlDays * 86400000;
  await db().createSession(hash(token), openId, Date.now() + ttlMs);
  reply.setCookie(config.session.cookieName, token, cookieOptions(Math.floor(ttlMs / 1000)));
  return token;
}

async function currentUser(req) {
  const token = req.cookies?.[config.session.cookieName];
  if (!token) return null;
  const sess = await db().getSession(hash(token));
  if (!sess) return null;
  const user = await db().getUser(sess.open_id);
  if (!user) return null;
  return { user, session: sess, token };
}

async function destroy(req, reply) {
  const token = req.cookies?.[config.session.cookieName];
  if (token) await db().deleteSession(hash(token));
  reply.clearCookie(config.session.cookieName, { path: "/" });
}

module.exports = { issue, currentUser, destroy, hash, cookieOptions };
