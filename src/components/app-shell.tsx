"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { BarChart3, HardDriveDownload, LayoutDashboard, LogOut, Menu, Moon, Package, ReceiptText, ScrollText, Settings, Sun, Truck, Users, Wallet, X, Factory } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Dialog, Field, Input, cn } from "@/components/ui";
import { api, errorText, onPasswordNeeded, useApi } from "@/lib/api";
import { useSession, useShop } from "@/lib/session";
import type { Role } from "@/lib/types";

/** A name typed all in capitals for the printed bill reads easier on screen with only its first letters in capitals. */
export const screenName = (name: string): string => (name === name.toUpperCase() ? name.toLowerCase().replace(/(^|[\s.(&-])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase()) : name);

const ALL: Role[] = ["owner", "manager", "cashier"], MGR: Role[] = ["owner", "manager"];
const NAV: { href: string; label: string; icon: typeof Package; roles: Role[]; key?: string }[] = [
  { href: "/billing/", label: "New invoice", icon: ScrollText, roles: ALL, key: "F1" },
  { href: "/sales-summary/", label: "Sales", icon: BarChart3, roles: ALL },
  { href: "/sales/", label: "Invoices", icon: ReceiptText, roles: ALL },
  { href: "/customers/", label: "Customers", icon: Users, roles: ALL },
  { href: "/products/", label: "Products", icon: Package, roles: MGR },
  { href: "/purchases/", label: "Purchases", icon: Truck, roles: MGR },
  { href: "/suppliers/", label: "Suppliers", icon: Factory, roles: MGR },
  { href: "/cashbook/", label: "Receipts & payments", icon: Wallet, roles: MGR },
  { href: "/expenses/", label: "Expenses", icon: Wallet, roles: MGR },
  { href: "/", label: "Dashboard", icon: LayoutDashboard, roles: ALL },
  { href: "/reports/", label: "Reports", icon: BarChart3, roles: MGR },
  { href: "/settings/", label: "Settings", icon: Settings, roles: ALL },
];

/** Shows whether backups are healthy; owner/manager only. */
function BackupBadge() {
  const { data } = useApi<{ warning: string | null }>("backup.status");
  if (!data) return null;
  return (
    <Link href="/settings/?tab=backup" title={data.warning ?? "Backups are up to date"} className={cn("flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-sm hover:bg-side-hover", data.warning ? "text-mango" : "text-side-muted")}>
      <HardDriveDownload className="size-4 shrink-0" aria-hidden /> {data.warning ? "Backup needs attention" : "Backups OK"}
    </Link>
  );
}

function ThemeToggle() {
  const [dark, setDark] = useState(false);
  useEffect(() => setDark(document.documentElement.classList.contains("dark")), []);
  const toggle = () => {
    const next = !dark;
    document.documentElement.classList.toggle("dark", next);
    localStorage.setItem("ygpos-theme", next ? "dark" : "light");
    setDark(next);
  };
  return (
    <button onClick={toggle} className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-sm text-side-muted hover:bg-side-hover">
      {dark ? <Sun className="size-4" /> : <Moon className="size-4" />} {dark ? "Light theme" : "Dark theme"}
    </button>
  );
}

/** Asks for the password when someone who signed in with a PIN does one of the riskier owner steps. */
function PasswordBox() {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const answer = useRef<((ok: boolean) => void) | null>(null);
  useEffect(() => {
    onPasswordNeeded(() => new Promise((resolve) => { answer.current?.(false); answer.current = resolve; setPassword(""); setError(""); setOpen(true); }));
    return () => { onPasswordNeeded(null); answer.current?.(false); };
  }, []);
  const done = (ok: boolean) => { setOpen(false); answer.current?.(ok); answer.current = null; };
  return (
    <Dialog open={open} onClose={() => done(false)} title="Type your password">
      <form className="space-y-4" noValidate onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try { await api("auth.confirm", { password }); done(true); } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
      }}>
        <p className="text-sm text-muted">You signed in with your PIN. This step needs your password too.</p>
        <Field label="Your password" error={error || undefined}>{(p) => <Input {...p} type="password" autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
        <div className="flex justify-end gap-2"><Button onClick={() => done(false)}>Cancel</Button><Button type="submit" variant="primary" loading={busy}>Continue</Button></div>
      </form>
    </Dialog>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { settings, user, role, canManage, stock } = useShop();
  const { signOut } = useSession();
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => setMenuOpen(false), [pathname]);
  // Match whole path segments only, so "/sales-summary/" does not also light up "/sales/".
  const isActive = (href: string) => {
    const base = href.replace(/\/$/, "");
    return href === "/" ? pathname === "/" : pathname === base || pathname.startsWith(base + "/");
  };

  const sidebar = (
    <>
      <div className="px-4 pt-4 pb-3">
        <div className="text-2xl leading-7 font-bold text-balance">{screenName(settings.business_name)}</div>
        <div className="mt-1 truncate text-sm text-side-muted">{user.display_name} · {role}</div>
        {process.env.NEXT_PUBLIC_YGPOS_TEST === "1" && <div className="mt-2 rounded-md bg-warn-soft px-2 py-1 text-xs font-medium text-warn">Test copy. Nothing here reaches the shop&apos;s POS.</div>}
      </div>
      <nav className="flex-1 space-y-0.5 overflow-y-auto px-2" aria-label="Main">
        {NAV.filter((n) => n.roles.includes(role)).map((n) => (
          <Link key={n.href} href={n.href} aria-current={isActive(n.href) ? "page" : undefined} className={cn(
            "flex items-center gap-2.5 rounded-md px-2.5 py-2 text-base font-medium",
            isActive(n.href) ? "bg-mango font-semibold text-mango-fg" : "hover:bg-side-hover",
          )}>
            <n.icon className="size-4" aria-hidden /> {n.label}{stock && n.href === "/products/" && " & stock"}
          </Link>
        ))}
      </nav>
      <div className="space-y-0.5 border-t border-side-hover p-2">
        {canManage && <BackupBadge />}
        <ThemeToggle />
        <button onClick={() => void signOut()} className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-sm text-side-muted hover:bg-side-hover">
          <LogOut className="size-4" /> Sign out
        </button>
      </div>
    </>
  );

  return (
    <div className="flex h-dvh">
      <aside className="hidden w-56 shrink-0 flex-col bg-side text-side-text lg:flex">{sidebar}</aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-3 border-b border-border bg-surface px-3 py-2 lg:hidden">
          <button onClick={() => setMenuOpen(true)} aria-label="Open menu" className="rounded-md p-2 hover:bg-surface-2"><Menu className="size-5" /></button>
          <span className="truncate text-lg font-bold">{screenName(settings.business_name)}</span>
        </header>
        {menuOpen && (
          <div className="fixed inset-0 z-40 lg:hidden">
            <div className="absolute inset-0 bg-black/50" onClick={() => setMenuOpen(false)} />
            <aside className="absolute inset-y-0 left-0 flex w-64 flex-col bg-side text-side-text shadow-xl">
              <button onClick={() => setMenuOpen(false)} aria-label="Close menu" className="absolute top-3 right-3 rounded-md p-1.5 hover:bg-side-hover"><X className="size-4" /></button>
              {sidebar}
            </aside>
          </div>
        )}
        <main className="min-h-0 flex-1 overflow-y-auto">{children}</main>
        <PasswordBox />
      </div>
    </div>
  );
}

/** Wrap a screen that only owners/managers may open. (The database enforces this too; this is for a clear message.) */
export function ManagersOnly({ children }: { children: ReactNode }) {
  const { canManage } = useShop();
  if (!canManage) {
    return <div className="p-10 text-center text-sm text-muted">This screen is for the owner or a manager. Ask them if you need something changed here.</div>;
  }
  return <>{children}</>;
}

export function Page({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("mx-auto w-full max-w-7xl p-4 lg:p-6", className)}>{children}</div>;
}
