// Quick sign-in with a 4-digit PIN. The PIN belongs to one user and works only together with that user's
// name; the password stays the way back in and is still asked for before the riskier owner steps.
import { createHash, createHmac, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ANYONE, audit, define, hashPassword, verifyPassword, type Core, type Ctx, type User } from "./core";
import { AppError, zId } from "./util";

/** Wrong tries in a row before a wait starts, and before the PIN stops until the password is used. */
const FREE_TRIES = 4, LAST_TRY = 10;
/** Minutes to wait after the 5th, 6th, 7th … wrong try. */
const WAITS = [1, 5, 15, 30, 60];

/**
 * Four digits can be guessed by trying them all on a copied database. So the stored form also depends on a
 * random key kept beside the live database and never in a backup: a PIN cannot be worked out from a backup,
 * and on another computer the PIN has to be set again.
 */
function pinKey(core: Core, create = false): Buffer | null {
  const file = path.join(core.dataDir, "pin.key");
  if (existsSync(file)) { const k = readFileSync(file); if (k.length === 32) return k; }
  if (!create) return null;
  const key = randomBytes(32);
  writeFileSync(file, key, { mode: 0o600 });
  return key;
}
const keyId = (key: Buffer) => createHash("sha256").update(key).digest("hex").slice(0, 12);
const mix = (key: Buffer, userId: number, pin: string) => createHmac("sha256", key).update(`${userId}:${pin}`).digest("hex");
const hashPin = (core: Core, userId: number, pin: string) => { const key = pinKey(core, true)!; return `${keyId(key)}:${hashPassword(mix(key, userId, pin))}`; };
/** The stored hash, when it was made with this computer's key. */
function usable(core: Core, stored: string | null): { key: Buffer; hash: string } | null {
  const key = stored ? pinKey(core) : null;
  return key && stored!.startsWith(`${keyId(key)}:`) ? { key, hash: stored!.slice(13) } : null;
}

/** Why a PIN is too easy to guess, or null. */
export function weakPin(pin: string, phone: string | null): string | null {
  const d = [...pin].map(Number), step = (by: number) => d.every((x, i) => i === 0 || x === (d[i - 1] + by + 10) % 10);
  if (step(0) || step(1) || step(9)) return "That PIN is too easy to guess. Choose one that is not like 1234 or 0000.";
  if ((d[0] === d[2] && d[1] === d[3]) || (d[0] === d[1] && d[2] === d[3]) || ["2580", "0852"].includes(pin)) return "That PIN is too easy to guess. Choose one that is not like 1212, 1122 or 2580.";
  if (/^(19|20)/.test(pin)) return "That PIN looks like a year, which is easy to guess. Choose another.";
  if ([...(phone ?? "").split(/[,/;]/), ...(phone ?? "").split(/\s+/)].some((p) => p.replace(/\D/g, "").endsWith(pin))) return "That PIN is the end of the shop's phone number, which is on every bill. Choose another.";
  return null;
}

interface PinUser extends User { is_active: number; pin_hash: string | null; pin_fails: number; pin_until: string | null }
const USE_PASSWORD = "Sign in with your username and password.";

/** For the sign-in page: only people who chose a PIN, by name. */
define("auth.pinUsers", "public", z.object({}), (ctx) =>
  ctx.db.all<PinUser>("select * from users where is_active = 1 and pin_hash is not null order by id").filter((u) => usable(ctx.core, u.pin_hash))
    .map((u) => ({ id: u.id, name: u.display_name, off: u.pin_fails >= LAST_TRY })));

// Not in a transaction: a wrong try must stay counted although the call fails.
define("auth.pinLogin", "public", z.object({ user_id: zId, pin: z.string().regex(/^\d{4}$/, "The PIN is 4 digits") }), (ctx, a) => {
  const u = ctx.db.get<PinUser>("select * from users where id = ? and is_active = 1", a.user_id);
  const pin = u && usable(ctx.core, u.pin_hash);
  if (!u || !pin) throw new AppError(USE_PASSWORD, "auth");
  if (u.pin_fails >= LAST_TRY) throw new AppError(`The PIN is off after ${LAST_TRY} wrong tries. ${USE_PASSWORD}`, "auth");
  const left = u.pin_until ? Math.ceil((new Date(u.pin_until).getTime() - ctx.now.getTime()) / 60_000) : 0;
  if (left > 0) throw new AppError(`Too many wrong tries. Wait ${left} minute${left === 1 ? "" : "s"}, or use your password.`, "auth");
  const who = { id: u.id, username: u.username, display_name: u.display_name, role: u.role };
  if (verifyPassword(mix(pin.key, u.id, a.pin), pin.hash)) {
    if (u.pin_fails) clearPinFailures(ctx, u.id);
    return { token: ctx.core.startSession(u.id, "pin"), user: who };
  }
  const fails = u.pin_fails + 1, wait = fails > FREE_TRIES ? WAITS[Math.min(fails - FREE_TRIES, WAITS.length) - 1] : 0;
  ctx.db.tx(() => {
    ctx.db.run("update users set pin_fails = ?, pin_until = ? where id = ?", fails, wait ? new Date(ctx.now.getTime() + wait * 60_000).toISOString() : null, u.id);
    audit({ db: ctx.db, now: ctx.now, user: { ...who, id: 0 } }, "auth.pin_wrong", "user", u.id, { tries: fails });
  });
  if (fails >= LAST_TRY) throw new AppError(`Wrong PIN. It is now off after ${LAST_TRY} wrong tries. ${USE_PASSWORD}`, "auth");
  throw new AppError(wait ? `Wrong PIN. Wait ${wait} minute${wait === 1 ? "" : "s"}, or use your password.` : "Wrong PIN. Try again.", "auth");
}, { tx: false });

export const clearPinFailures = (ctx: Pick<Ctx, "db">, userId: number): void => void ctx.db.run("update users set pin_fails = 0, pin_until = null where id = ?", userId);
export const removePin = (ctx: Pick<Ctx, "db">, userId: number): void => void ctx.db.run("update users set pin_hash = null, pin_fails = 0, pin_until = null where id = ?", userId);

/** The signed-in user types their password again. Wrong ones count towards the same lock as signing in. */
export function checkOwnPassword(ctx: Ctx, password: string): void {
  ctx.core.checkLockout(ctx.user.username, "invalid");
  const ok = verifyPassword(password, ctx.db.get<{ password_hash: string }>("select password_hash from users where id = ?", ctx.user.id)!.password_hash);
  ctx.core.noteLogin(ctx.user.username, ok);
  if (!ok) throw new AppError("That password is not correct.");
}

define("auth.pinStatus", ANYONE, z.object({}), (ctx) =>
  ({ set: !!usable(ctx.core, ctx.db.get<{ pin_hash: string | null }>("select pin_hash from users where id = ?", ctx.user.id)!.pin_hash) }));

/** Set, change or (with null) remove your own PIN. */
define("auth.setPin", ANYONE, z.object({ password: z.string(), pin: z.string().regex(/^\d{4}$/, "The PIN is 4 digits").nullable() }), (ctx, a) => {
  checkOwnPassword(ctx, a.password);
  if (a.pin === null) removePin(ctx, ctx.user.id);
  else {
    const weak = weakPin(a.pin, ctx.db.get<{ phone: string | null }>("select phone from settings where id = 1")!.phone);
    if (weak) throw new AppError(weak);
    ctx.db.run("update users set pin_hash = ?, pin_fails = 0, pin_until = null where id = ?", hashPin(ctx.core, ctx.user.id, a.pin), ctx.user.id);
  }
  audit(ctx, a.pin === null ? "auth.pin_removed" : "auth.pin_set", "user", ctx.user.id);
});

/** After a PIN sign-in: the password opens the riskier owner steps for ten minutes. */
define("auth.confirm", ANYONE, z.object({ password: z.string() }), (ctx, a) => { checkOwnPassword(ctx, a.password); ctx.core.confirmSession(ctx.token); });
