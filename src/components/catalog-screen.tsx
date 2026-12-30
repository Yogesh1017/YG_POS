"use client";
import { Boxes, CalendarRange, Package } from "lucide-react";
import { useEffect, useState } from "react";
import { ManagersOnly } from "@/components/app-shell";
import { ProductsTab } from "@/components/products-screen";
import { StockTab } from "@/components/stock-screen";
import { PageHeader, cn } from "@/components/ui";
import { useShop } from "@/lib/session";

export type CatalogTab = "products" | "stock" | "movement";
const TABS: { id: CatalogTab; label: string; icon: typeof Package }[] = [
  { id: "products", label: "Products", icon: Package },
  { id: "stock", label: "Stock now", icon: Boxes },
  { id: "movement", label: "Movement for a period", icon: CalendarRange },
];

/** Products & stock: one place for the product list, what is in stock now, and how stock moved over a period. */
export function CatalogScreen() {
  const { stock } = useShop();
  return <ManagersOnly>{stock ? <Catalog /> : <ProductsTab header={<PageHeader title="Products" />} />}</ManagersOnly>;
}

function Catalog() {
  const [tab, setTab] = useState<CatalogTab>("products");
  // Open the tab named in the address (?tab=stock), so links from the dashboard land in the right place.
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("tab");
    if (t === "stock" || t === "movement" || t === "products") setTab(t);
  }, []);
  const choose = (t: CatalogTab) => {
    setTab(t);
    window.history.replaceState(null, "", t === "products" ? "/products/" : `/products/?tab=${t}`);
  };
  const header = (
    <>
      <PageHeader title="Products & stock" />
      <div role="tablist" aria-label="Products and stock" className="mb-5 inline-flex flex-wrap gap-1 rounded-lg bg-surface-2 p-1">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => choose(t.id)}
            className={cn("flex items-center gap-2 rounded-md px-3.5 py-1.5 text-sm font-medium transition-colors",
              tab === t.id ? "bg-surface text-text shadow-sm" : "text-muted hover:text-text")}>
            <t.icon className="size-4" aria-hidden /> {t.label}
          </button>
        ))}
      </div>
    </>
  );
  if (tab === "products") return <ProductsTab header={header} />;
  return <StockTab view={tab === "stock" ? "now" : "period"} header={header} />;
}
