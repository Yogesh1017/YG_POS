import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { backupNow, createCore } from "../desktop/core";
import { weakPin } from "../desktop/core/pin";
import { BUSINESS, newShop, type Shop } from "./helpers";

const PIN = "4907";
const idOf = (shop: Shop, username: string): number => shop.sql("select id from users where username = ?", username)[0].id;
const set = (shop: Shop, token: string, password: string, pin: string | null = PIN) => shop.ok(token, "auth.setPin", { password, pin });
const enter = (shop: Shop, user: string, pin = PIN) => ({ user_id: idOf(shop, user), pin });
const at = (minutes: number) => new Date(new Date("2026-11-16T10:00:00").getTime() + minutes * 60_000).toISOString();

describe("signing in with a PIN", () => {
  it("nobody has one until they set it with their password; then it signs that person in", () => {
    const shop = newShop();
    expect(shop.ok(null, "auth.pinUsers")).toEqual([]);
    expect(shop.fail(null, "auth.pinLogin", enter(shop, "yogesh")).message).toMatch(/username and password/);
    expect(shop.fail(shop.owner, "auth.setPin", { password: "wrong-pass", pin: PIN }).message).toMatch(/password is not correct/);
    expect(shop.fail(null, "auth.setPin", { password: "owner-pass", pin: PIN }).code).toBe("auth");
    set(shop, shop.owner, "owner-pass");
    expect(shop.ok(null, "auth.pinUsers")).toEqual([{ id: idOf(shop, "yogesh"), name: "Yogesh", off: false }]);
    const r = shop.ok<any>(null, "auth.pinLogin", enter(shop, "yogesh"));
    expect(r.user).toMatchObject({ username: "yogesh", role: "owner" });
    expect(shop.ok<any[]>(r.token, "products.list")).toEqual([]);
    set(shop, shop.owner, "owner-pass", null);
    expect(shop.fail(null, "auth.pinLogin", enter(shop, "yogesh")).message).toMatch(/username and password/);
  });

  it("is exactly 4 digits and not an easy one", () => {
    const shop = newShop({ ...BUSINESS, phone: "9000001234, 90000 54061" });
    for (const pin of ["123", "12345", "12a4", "१२३४", " 490", ""]) expect(shop.fail(shop.owner, "auth.setPin", { password: "owner-pass", pin }).message).toMatch(/4 digits/);
    for (const pin of ["0000", "9999", "1234", "0123", "7890", "9876", "3210", "1212", "1122", "2580", "1987", "2026", "4061"]) expect(shop.fail(shop.owner, "auth.setPin", { password: "owner-pass", pin }).message).toMatch(/easy to guess|phone number/);
    expect(shop.ok<any>(shop.owner, "auth.pinStatus").set).toBe(false);
    const allowed = Array.from({ length: 10_000 }, (_, i) => String(i).padStart(4, "0")).filter((p) => !weakPin(p, null)).length;
    expect(allowed).toBeGreaterThan(9_500);
  });

  it("opens only its own user's account, even when two people choose the same PIN", () => {
    const shop = newShop();
    set(shop, shop.owner, "owner-pass", "4907");
    set(shop, shop.cashier, "cashier-pass", "8361");
    expect(shop.fail(null, "auth.pinLogin", enter(shop, "yogesh", "8361")).message).toMatch(/Wrong PIN/);
    expect(shop.fail(null, "auth.pinLogin", enter(shop, "meena", "4907")).message).toMatch(/username and password/);
    set(shop, shop.cashier, "cashier-pass", "4907");
    expect(shop.ok<any>(null, "auth.pinLogin", enter(shop, "sunil", "4907")).user.role).toBe("cashier");
    const [a, b] = shop.sql("select pin_hash as h from users where pin_hash is not null");
    expect(a.h).not.toBe(b.h);
  });

  it("waits longer after each wrong try, also after a restart, and stops after ten until the password is used", () => {
    const shop = newShop();
    set(shop, shop.owner, "owner-pass");
    const wrong = () => shop.fail(null, "auth.pinLogin", enter(shop, "yogesh", "5555")).message;
    for (let i = 0; i < 4; i++) expect(wrong()).toBe("Wrong PIN. Try again.");
    expect(wrong()).toMatch(/Wait 1 minute,/);
    expect(shop.fail(null, "auth.pinLogin", enter(shop, "yogesh")).message).toMatch(/Too many wrong tries. Wait 1 minute/);      // the right one too
    // closing and opening the app does not clear the wait
    const again = createCore({ dataDir: shop.dir, clock: () => new Date(at(0)) });
    expect(again.call("auth.pinLogin", enter(shop, "yogesh"), null)).toMatchObject({ ok: false, error: { message: expect.stringMatching(/Too many wrong tries/) } });
    again.close();
    let t = 0;
    for (const [after, next] of [[1, 5], [5, 15], [15, 30], [30, 60]]) { t += after + 0.1; shop.setDate(at(t)); expect(wrong()).toMatch(new RegExp(`Wait ${next} minutes`)); }
    shop.setDate(at(t += 61));
    expect(wrong()).toMatch(/now off after 10 wrong tries/);
    shop.setDate(at(t + 100_000));
    expect(shop.fail(null, "auth.pinLogin", enter(shop, "yogesh")).message).toMatch(/PIN is off after 10/);
    expect(shop.ok<any[]>(null, "auth.pinUsers")[0].off).toBe(true);
    shop.ok(null, "auth.login", { username: "yogesh", password: "owner-pass" });
    shop.ok(null, "auth.pinLogin", enter(shop, "yogesh"));
    const log = shop.sql("select action, details from audit_log where action like 'auth.pin%' order by id");
    expect(log.map((l) => l.action)).toEqual(["auth.pin_set", ...Array(10).fill("auth.pin_wrong")]);
    expect(JSON.stringify(shop.sql("select * from audit_log"))).not.toMatch(/4907|5555/);
  });

  it("the right PIN clears earlier wrong tries", () => {
    const shop = newShop();
    set(shop, shop.owner, "owner-pass");
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 4; i++) shop.fail(null, "auth.pinLogin", enter(shop, "yogesh", "5555"));
      shop.ok(null, "auth.pinLogin", enter(shop, "yogesh"));
    }
  });

  it("ends when access is removed, the password is reset by the owner, or the recovery key is used", () => {
    const shop = newShop();
    set(shop, shop.cashier, "cashier-pass"); set(shop, shop.manager, "manager-pass"); set(shop, shop.owner, "owner-pass");
    const open = shop.ok<any>(null, "auth.pinLogin", enter(shop, "sunil")).token;
    const change = (u: string, over: object) => shop.ok(shop.owner, "users.update", { id: idOf(shop, u), display_name: u, role: "cashier", is_active: true, ...over });
    change("sunil", { is_active: false });
    expect(shop.fail(open, "products.list").code).toBe("auth");
    expect(shop.fail(null, "auth.pinLogin", enter(shop, "sunil")).code).toBe("auth");
    change("sunil", {});
    expect(shop.fail(null, "auth.pinLogin", enter(shop, "sunil")).code).toBe("auth");                    // access is back, the old PIN is not
    change("meena", { password: "new-manager-pass" });
    expect(shop.fail(null, "auth.pinLogin", enter(shop, "meena")).code).toBe("auth");
    shop.ok(null, "auth.recover", { recovery_key: shop.recoveryKey, password: "new-owner-pass" });
    expect(shop.ok(null, "auth.pinUsers")).toEqual([]);
  });

  it("asks for the password before users, business settings and restoring; a password sign-in is not asked again", () => {
    const shop = newShop();
    set(shop, shop.owner, "owner-pass");
    const t = shop.ok<any>(null, "auth.pinLogin", enter(shop, "yogesh")).token;
    const steps: [string, object][] = [["users.create", { username: "ravi", display_name: "Ravi", role: "cashier", password: "ravi-pass" }], ["users.update", { id: idOf(shop, "sunil"), display_name: "Sunil", role: "manager", is_active: true }], ["settings.update", BUSINESS], ["backup.restore", { file: "x" }]];
    for (const [m, a] of steps) expect(shop.fail(t, m, a).code).toBe("needs_password");
    expect(shop.fail(t, "auth.changePassword", { current: PIN, next: "another-pass" }).message).toMatch(/password is not correct/);
    expect(shop.fail(t, "auth.setPin", { password: PIN, pin: "8361" }).message).toMatch(/password is not correct/);
    expect(shop.fail(t, "auth.confirm", { password: PIN }).message).toMatch(/password is not correct/);
    shop.ok(t, "auth.confirm", { password: "owner-pass" });
    for (const [m, a] of steps.slice(0, 3)) shop.ok(t, m, a);
    expect(shop.fail(t, "backup.restore", { file: "x" }).code).toBe("not_found");
    const c = shop.ok<any>(shop.owner, "auth.login", { username: "yogesh", password: "owner-pass" }).token;
    shop.ok(c, "settings.update", BUSINESS);
    // the box cannot be used to guess the password either
    const t2 = shop.ok<any>(null, "auth.pinLogin", enter(shop, "yogesh")).token;
    for (let i = 0; i < 5; i++) shop.fail(t2, "auth.confirm", { password: `guess-${i}` });
    expect(shop.fail(t2, "auth.confirm", { password: "owner-pass" }).message).toMatch(/Too many wrong attempts/);
  });

  it("is never stored readable, and a backup alone is not enough to work it out or use it", () => {
    const shop = newShop();
    set(shop, shop.owner, "owner-pass");
    const b = backupNow(shop.core, "manual");
    expect(readFileSync(b.file).includes(Buffer.from(PIN))).toBe(false);
    expect(readdirSync(path.dirname(b.file)).every((f) => f.endsWith(".db"))).toBe(true);
    expect(existsSync(path.join(shop.dir, "pin.key"))).toBe(true);
    const dir = mkdtempSync(path.join(tmpdir(), "ygpos-other-"));                                         // another computer with the backup
    copyFileSync(b.file, path.join(dir, "ygpos.db"));
    const other = createCore({ dataDir: dir });
    expect(other.call("auth.pinUsers", {}, null)).toMatchObject({ ok: true, data: [] });
    expect(other.call("auth.pinLogin", enter(shop, "yogesh"), null)).toMatchObject({ ok: false });
    const r = other.call("auth.login", { username: "yogesh", password: "owner-pass" }, null) as any;      // the password works there
    expect(other.call("auth.setPin", { password: "owner-pass", pin: "8361" }, r.data.token).ok).toBe(true);
    expect(other.call("auth.pinLogin", enter(shop, "yogesh", "8361"), null).ok).toBe(true);
    other.close();
  });
});
