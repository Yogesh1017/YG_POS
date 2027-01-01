// The YG POS core: everything that touches the database. The window (and the tests) talk to it
// only through core.call(method, args, token).
import path from "node:path";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { z } from "zod";
import { Core, type CoreOptions, type ShopDetails } from "./core";
import { cleanInterruptedRestore } from "./backup";
import { fillShopDetails } from "./auth";
export { shopName } from "./auth";
import "./catalog";
import "./stock";
import "./parties";
import "./sales";
import "./purchases";
import "./reports";
import "./backup";
import "./periods";

export { Core, methodNames } from "./core";
export type { Role, ShopDetails, User } from "./core";
export { backupNow, backupStatus, inspectBackup, listBackups, prune, restoreBackup } from "./backup";
export { latestVersion } from "./db";

export function createCore(opts: CoreOptions): Core {
  cleanInterruptedRestore(opts.dataDir);
  const core = new Core({
    // Before a newer app version changes an existing database, keep a plain copy of the file as it was.
    beforeUpgrade: (dbFile, from) => {
      const dir = path.join(opts.dataDir, "backups");
      mkdirSync(dir, { recursive: true });
      const d = new Date();
      const p = (n: number) => String(n).padStart(2, "0");
      copyFileSync(dbFile, path.join(dir, `ygpos-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-pre-upgrade.db`));
      void from;
    },
    ...opts,
  });
  fillShopDetails(core);
  return core;
}

/** Reads the details file of a shop's installer. Only plain text values under known names are used; anything else is ignored. */
export function readShopDetails(file: string): ShopDetails | undefined {
  if (!existsSync(file)) return undefined;
  const text = z.string().trim().min(1).max(600).optional().catch(undefined);
  const r = z.object({
    business_name: text, phone: text, address: text, city: text, pincode: text, state_code: text, gstin: text, invoice_terms: text, bill_tagline: text, bill_address: text,
    invoice_prefix: z.string().max(6).optional().catch(undefined), prices_include_tax: z.boolean().optional().catch(undefined), default_tax_rate_bp: z.number().int().min(0).max(10000).optional().catch(undefined),
  });
  try { return r.parse(JSON.parse(readFileSync(file, "utf8"))); } catch { return undefined; }
}
