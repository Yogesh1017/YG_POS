"use client";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button, Field, Input } from "@/components/ui";
import { today } from "@/lib/api";

export interface Period { from: string; to: string }

/** Quick choices for the period: today, this week, this month, last month, this financial year (April–March). */
export function presets(): { label: string; from: string; to: string }[] {
  const t = today(), now = new Date(), dow = now.getDay();
  const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const lastEnd = new Date(now.getFullYear(), now.getMonth(), 0);
  const fyStart = new Date(now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1, 3, 1);
  return [
    { label: "Today", from: t, to: t },
    { label: "This week", from: today(-((dow + 6) % 7)), to: t },
    { label: "This month", from: `${t.slice(0, 8)}01`, to: t },
    { label: "Last month", from: ymd(new Date(lastEnd.getFullYear(), lastEnd.getMonth(), 1)), to: ymd(lastEnd) },
    { label: "This financial year", from: ymd(fyStart), to: t },
  ];
}

/** Period choice: quick buttons, or any start and end date. Calls onChange only for a valid range. */
export function PeriodPicker({ value, onChange }: { value: Period; onChange: (p: Period) => void }) {
  const [from, setFrom] = useState(value.from);
  const [to, setTo] = useState(value.to);
  const apply = (e: FormEvent) => {
    e.preventDefault();
    if (from > to) return void toast.error("The start date is after the end date");
    onChange({ from, to });
  };
  return (
    <div className="mb-4 flex flex-wrap items-end gap-2">
      {presets().map((p) => (
        <Button key={p.label} size="sm" variant={value.from === p.from && value.to === p.to ? "primary" : "secondary"} onClick={() => { setFrom(p.from); setTo(p.to); onChange({ from: p.from, to: p.to }); }}>{p.label}</Button>
      ))}
      <form className="ml-auto flex flex-wrap items-end gap-2" onSubmit={apply}>
        <Field label="From">{(p) => <Input {...p} type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />}</Field>
        <Field label="To">{(p) => <Input {...p} type="date" value={to} max={today()} onChange={(e) => setTo(e.target.value)} />}</Field>
        <Button type="submit">Show</Button>
      </form>
    </div>
  );
}
