"use client";

import { Area, AreaChart, Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { formatValue, type ValueFormat } from "@/lib/analytics/format";

/** Compact axis labels: money in whole units, counts and percents as they are. */
const axisTick = (format: ValueFormat, currency: string) => (value: number) =>
  format === "money" ? formatValue(Math.round(value), "money", currency).replace(/\.00$/, "") : formatValue(value, format, currency);

export function TimeSeriesChart({ data, series, format, currency }: { data: Record<string, string | number>[]; series: { key: string; label: string }[]; format: ValueFormat; currency: string }) {
  const config: ChartConfig = Object.fromEntries(series.map((s, i) => [s.key, { label: s.label, color: `var(--chart-${(i % 5) + 1})` }]));
  return (
    <ChartContainer config={config} className="h-[240px] w-full">
      <AreaChart data={data} margin={{ left: 4, right: 4, top: 8 }}>
        <CartesianGrid vertical={false} strokeDasharray="3 3" />
        <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} minTickGap={24} />
        <YAxis tickLine={false} axisLine={false} width={64} tickFormatter={axisTick(format, currency)} />
        <ChartTooltip content={<ChartTooltipContent formatter={(value) => formatValue(Number(value), format, currency)} />} />
        {series.map((s) => (
          <Area key={s.key} dataKey={s.key} type="monotone" stroke={`var(--color-${s.key})`} fill={`var(--color-${s.key})`} fillOpacity={0.15} strokeWidth={2} />
        ))}
      </AreaChart>
    </ChartContainer>
  );
}

export function RankedBarChart({ data, dataKey, labelKey, label, format, currency }: { data: Record<string, string | number>[]; dataKey: string; labelKey: string; label: string; format: ValueFormat; currency: string }) {
  const config: ChartConfig = { [dataKey]: { label, color: "var(--chart-1)" } };
  return (
    <ChartContainer config={config} className="h-[240px] w-full">
      <BarChart data={data} layout="vertical" margin={{ left: 4, right: 12 }}>
        <CartesianGrid horizontal={false} strokeDasharray="3 3" />
        <XAxis type="number" tickLine={false} axisLine={false} tickFormatter={axisTick(format, currency)} />
        <YAxis type="category" dataKey={labelKey} width={140} tickLine={false} axisLine={false} />
        <ChartTooltip content={<ChartTooltipContent formatter={(value) => formatValue(Number(value), format, currency)} />} />
        <Bar dataKey={dataKey} fill={`var(--color-${dataKey})`} radius={4} />
      </BarChart>
    </ChartContainer>
  );
}
