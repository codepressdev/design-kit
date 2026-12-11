import React from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { CalendarCheck, TrendingUp, Users } from "lucide-react";

const weeks = [
  { week: "Mar 3", trips: 42, travellers: 180 },
  { week: "Mar 10", trips: 51, travellers: 214 },
  { week: "Mar 17", trips: 48, travellers: 205 },
  { week: "Mar 24", trips: 63, travellers: 262 },
  { week: "Mar 31", trips: 71, travellers: 301 },
  { week: "Apr 7", trips: 68, travellers: 296 },
  { week: "Apr 14", trips: 84, travellers: 352 },
  { week: "Apr 21", trips: 97, travellers: 410 },
  { week: "Apr 28", trips: 104, travellers: 447 },
  { week: "May 5", trips: 121, travellers: 519 },
];

const tiles = [
  { label: "Trips booked", value: "749", delta: "+18%", Icon: CalendarCheck },
  { label: "Travellers", value: "3,186", delta: "+22%", Icon: Users },
  { label: "Avg. group", value: "4.3", delta: "+0.4", Icon: TrendingUp },
];

export default function Bookings() {
  return (
    <div className="min-h-screen bg-white p-7 font-sans text-slate-900">
      <div className="flex items-start justify-between">
        <div>
          <p className="text-sm font-medium text-teal-700">
            Tidepool · Insights
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight">
            Bookings this spring
          </h1>
        </div>
        <span className="rounded-full bg-teal-50 px-3 py-1 text-sm font-semibold text-teal-700">
          Last 10 weeks
        </span>
      </div>
      <div className="mt-6 grid grid-cols-3 gap-4">
        {tiles.map(({ label, value, delta, Icon }) => (
          <div key={label} className="rounded-xl border border-slate-200 p-4">
            <div className="flex items-center gap-2 text-sm text-slate-500">
              <Icon size={16} className="text-teal-600" />
              {label}
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-bold">{value}</span>
              <span className="text-sm font-semibold text-emerald-600">
                {delta}
              </span>
            </div>
          </div>
        ))}
      </div>
      <div className="mt-5 h-56 rounded-xl border border-slate-200 p-4">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart
            data={weeks}
            margin={{ top: 8, right: 8, left: -18, bottom: 0 }}
          >
            <defs>
              <linearGradient id="trips" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#0e7c86" stopOpacity={0.35} />
                <stop offset="100%" stopColor="#0e7c86" stopOpacity={0} />
              </linearGradient>
              <linearGradient id="travellers" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#f2765b" stopOpacity={0.25} />
                <stop offset="100%" stopColor="#f2765b" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="#eef2f6" vertical={false} />
            <XAxis
              dataKey="week"
              tick={{ fontSize: 12, fill: "#64748b" }}
              tickLine={false}
              axisLine={false}
            />
            <YAxis
              tick={{ fontSize: 12, fill: "#64748b" }}
              tickLine={false}
              axisLine={false}
            />
            <Tooltip />
            <Area
              type="monotone"
              dataKey="travellers"
              stroke="#f2765b"
              strokeWidth={2}
              fill="url(#travellers)"
            />
            <Area
              type="monotone"
              dataKey="trips"
              stroke="#0e7c86"
              strokeWidth={2.5}
              fill="url(#trips)"
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
