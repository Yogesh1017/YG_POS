"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { Spinner } from "@/components/ui";

// Stock now lives under Products & stock. Old links to /inventory/ land on its Stock now tab.
export default function InventoryPage() {
  const router = useRouter();
  useEffect(() => { router.replace("/products/?tab=stock"); }, [router]);
  return <Spinner />;
}
