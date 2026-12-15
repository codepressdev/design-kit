/**
 * Replica of `@react-native-community/datetimepicker` as iOS draws it
 * (UIDatePicker): `display="inline"` is the month calendar, `"compact"`
 * (and `"default"`) the grey date and time capsules, `"spinner"` the wheels.
 * Takes `value`, `mode` (date, time, datetime, countdown), `display`,
 * `timeZoneName`, `timeZoneOffsetInMinutes`, `locale`, `is24Hour`,
 * `accentColor`, `textColor`, `themeVariant` and `style`.
 *
 * On Android the picker is a dialog the system draws over the screen when it
 * opens, which the kit leaves out (as it does every OS-drawn sheet), so the
 * Android variant renders nothing in place.
 */
import React from "react";

import {
  Chevron,
  colorOr,
  cssBox,
  iosColors,
  replicaPlatform,
  textStyle,
  useDark,
} from "../../_shared/native";

export type DateTimePickerProps = {
  value?: Date | number | string;
  mode?: "date" | "time" | "datetime" | "countdown";
  display?: "default" | "inline" | "compact" | "spinner";
  timeZoneName?: string;
  timeZoneOffsetInMinutes?: number;
  locale?: string;
  is24Hour?: boolean;
  accentColor?: string;
  textColor?: string;
  themeVariant?: "dark" | "light";
  style?: unknown;
  testID?: string;
};

type Parts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
};

function partsOf(
  date: Date,
  timeZone: string | undefined,
  offset: number | undefined,
): Parts {
  if (typeof offset === "number") {
    const shifted = new Date(date.getTime() + offset * 60_000);
    return {
      year: shifted.getUTCFullYear(),
      month: shifted.getUTCMonth(),
      day: shifted.getUTCDate(),
      hour: shifted.getUTCHours(),
      minute: shifted.getUTCMinutes(),
      weekday: shifted.getUTCDay(),
    };
  }
  const fields = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
    weekday: "short",
  }).formatToParts(date);
  const get = (type: string) =>
    fields.find((f) => f.type === type)?.value ?? "0";
  const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return {
    year: Number(get("year")),
    month: Number(get("month")) - 1,
    day: Number(get("day")),
    hour: Number(get("hour")) % 24,
    minute: Number(get("minute")),
    weekday: weekdays.indexOf(get("weekday")),
  };
}

function names(
  locale: string,
  options: Intl.DateTimeFormatOptions,
  count: number,
  make: (n: number) => Date,
) {
  const format = new Intl.DateTimeFormat(locale, {
    ...options,
    timeZone: "UTC",
  });
  return Array.from({ length: count }, (_, n) => format.format(make(n)));
}

const utc = (year: number, month: number, day: number) =>
  new Date(Date.UTC(year, month, day, 12));

function timeText(p: Parts, locale: string, h24: boolean) {
  return new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    hour12: !h24,
    timeZone: "UTC",
  }).format(new Date(Date.UTC(2000, 0, 1, p.hour, p.minute)));
}

function Capsule({
  text,
  dark,
  color,
}: {
  text: string;
  dark: boolean;
  color: string;
}) {
  return (
    <div
      style={{
        height: 32,
        padding: "0 11px",
        borderRadius: 16,
        display: "flex",
        alignItems: "center",
        background: dark ? "#1f1f21" : "#efeff0",
      }}
    >
      <span style={textStyle(17, 400, color, { letterSpacing: "-0.4px" })}>
        {text}
      </span>
    </div>
  );
}

/** One wheel column: `rows` around `selected`, on the same cylinder as UIPickerView. */
function Wheel({
  rows,
  selected,
  width,
  align,
  color,
  dark,
}: {
  rows: string[];
  selected: number;
  width: number;
  align: "left" | "right" | "center";
  color: string;
  dark: boolean;
}) {
  const ROW = 32;
  const RADIUS = 100;
  return (
    <div style={{ position: "relative", width, height: "100%" }}>
      {rows.map((text, n) => {
        const angle = ((n - selected) * ROW) / RADIUS;
        if (Math.abs(angle) >= Math.PI / 2) return null;
        const active = n === selected;
        return (
          <div
            key={n}
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              top: "50%",
              height: ROW,
              marginTop: -ROW / 2,
              display: "flex",
              alignItems: "center",
              justifyContent:
                align === "left"
                  ? "flex-start"
                  : align === "right"
                    ? "flex-end"
                    : "center",
              transform: `translateY(${RADIUS * Math.sin(angle)}px) scaleY(${Math.cos(angle)})`,
              opacity: active
                ? 1
                : Math.max(0, (dark ? 0.42 : 0.36) * Math.cos(angle)),
            }}
          >
            <span style={textStyle(22, 400, color, { letterSpacing: "0.3px" })}>
              {text}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function Calendar({
  p,
  locale,
  accent,
  color,
  dark,
  h24,
  withTime,
}: {
  p: Parts;
  locale: string;
  accent: string;
  color: string;
  dark: boolean;
  h24: boolean;
  withTime: boolean;
}) {
  const c = iosColors(dark);
  const first = new Date(Date.UTC(p.year, p.month, 1)).getUTCDay();
  const days = new Date(Date.UTC(p.year, p.month + 1, 0)).getUTCDate();
  const weeks = Math.ceil((first + days) / 7);
  const title = new Intl.DateTimeFormat(locale, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(utc(p.year, p.month, 1));
  const weekdays = names(locale, { weekday: "short" }, 7, (n) =>
    utc(2026, 2, 1 + n),
  ).map((d) => d.toUpperCase().replace(".", ""));
  const ROW = 52.5;
  return (
    <div style={{ width: "100%", minWidth: 320, paddingTop: 5 }}>
      <div
        style={{
          height: 40,
          display: "flex",
          alignItems: "center",
          padding: "0 0 0 13px",
        }}
      >
        <span style={textStyle(17, 600, color, { letterSpacing: "-0.4px" })}>
          {title}
        </span>
        <span style={{ marginLeft: 7, marginTop: 1 }}>
          <Chevron direction="right" color={accent} size={15} weight={2.8} />
        </span>
        <span style={{ flex: 1 }} />
        <span style={{ marginRight: 27 }}>
          <Chevron direction="left" color={accent} size={20} weight={2.6} />
        </span>
        <span style={{ marginRight: 9 }}>
          <Chevron direction="right" color={accent} size={20} weight={2.6} />
        </span>
      </div>
      <div
        style={{
          display: "flex",
          height: 32,
          marginTop: 2.5,
          marginBottom: -7,
          alignItems: "center",
        }}
      >
        {weekdays.map((d) => (
          <div key={d} style={{ flex: "1 1 0%", textAlign: "center" }}>
            <span
              style={textStyle(
                13,
                600,
                dark ? "rgba(235, 235, 245, 0.5)" : "rgba(60, 60, 67, 0.55)",
              )}
            >
              {d}
            </span>
          </div>
        ))}
      </div>
      {Array.from({ length: weeks }, (_, week) => (
        <div
          key={week}
          style={{ display: "flex", height: ROW, alignItems: "center" }}
        >
          {Array.from({ length: 7 }, (_, col) => {
            const day = week * 7 + col - first + 1;
            const shown = day >= 1 && day <= days;
            const active = shown && day === p.day;
            return (
              <div
                key={col}
                style={{
                  flex: "1 1 0%",
                  display: "flex",
                  justifyContent: "center",
                }}
              >
                {shown ? (
                  <div
                    style={{
                      width: 44,
                      height: 44,
                      borderRadius: 22,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      background: active ? color : "transparent",
                    }}
                  >
                    <span
                      style={textStyle(
                        20,
                        active ? 600 : 400,
                        active ? c.background : color,
                        { letterSpacing: "0.2px" },
                      )}
                    >
                      {day}
                    </span>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ))}
      {withTime ? (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            height: 52,
            padding: "0 9px 0 13px",
            borderTop: `0.5px solid ${c.separator}`,
            marginTop: 8,
          }}
        >
          <span style={textStyle(17, 400, color, { flex: 1 })}>Time</span>
          <Capsule text={timeText(p, locale, h24)} dark={dark} color={color} />
        </div>
      ) : null}
    </div>
  );
}

export default function DateTimePicker(props: DateTimePickerProps) {
  const systemDark = useDark();
  if (replicaPlatform() === "android") return null;
  const dark = props.themeVariant ? props.themeVariant === "dark" : systemDark;
  const c = iosColors(dark);
  const color = colorOr(props.textColor, c.label);
  const accent = colorOr(props.accentColor, c.blue);
  const locale = props.locale ?? "en-US";
  const h24 = Boolean(props.is24Hour);
  const value =
    props.value instanceof Date
      ? props.value
      : new Date(props.value ?? Date.UTC(2026, 2, 14, 9, 41));
  const p = partsOf(value, props.timeZoneName, props.timeZoneOffsetInMinutes);
  const mode = props.mode ?? "date";
  const display = props.display ?? "default";
  const box = cssBox(props.style);
  const dateText = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(utc(p.year, p.month, p.day));

  if (display === "inline" && mode !== "time" && mode !== "countdown") {
    return (
      <div data-testid={props.testID} style={{ width: 370, ...box }}>
        <Calendar
          p={p}
          locale={locale}
          accent={accent}
          color={color}
          dark={dark}
          h24={h24}
          withTime={mode === "datetime"}
        />
      </div>
    );
  }
  if (display === "spinner" || mode === "countdown") {
    let columns: Array<{
      rows: string[];
      selected: number;
      width: number;
      align: "left" | "right" | "center";
      x?: number;
    }>;
    if (mode === "date") {
      const months = names(locale, { month: "long" }, 12, (n) =>
        utc(2026, n, 1),
      );
      columns = [
        { rows: months, selected: p.month, width: 120, align: "left", x: 27.5 },
        {
          rows: Array.from({ length: 31 }, (_, n) => String(n + 1)),
          selected: p.day - 1,
          width: 50,
          align: "center",
          x: 154,
        },
        {
          rows: Array.from({ length: 21 }, (_, n) => String(p.year - 10 + n)),
          selected: 10,
          width: 80,
          align: "center",
          x: 216,
        },
      ];
    } else {
      const hours = h24
        ? Array.from({ length: 24 }, (_, n) => String(n).padStart(2, "0"))
        : Array.from({ length: 12 }, (_, n) => String(n + 1));
      const hourIndex = h24 ? p.hour : (p.hour + 11) % 12;
      columns = [
        ...(mode === "datetime"
          ? [
              {
                rows: Array.from({ length: 9 }, (_, n) => {
                  const d = utc(p.year, p.month, p.day - 4 + n);
                  return new Intl.DateTimeFormat(locale, {
                    weekday: "short",
                    month: "short",
                    day: "numeric",
                    timeZone: "UTC",
                  })
                    .format(d)
                    .replace(",", "");
                }),
                selected: 4,
                width: 120,
                align: "right" as const,
              },
            ]
          : []),
        { rows: hours, selected: hourIndex, width: 50, align: "right" },
        {
          rows: Array.from({ length: 60 }, (_, n) =>
            String(n).padStart(2, "0"),
          ),
          selected: p.minute,
          width: 50,
          align: "center",
        },
        ...(h24
          ? []
          : [
              {
                rows: ["AM", "PM"],
                selected: p.hour >= 12 ? 1 : 0,
                width: 50,
                align: "left" as const,
              },
            ]),
      ];
    }
    return (
      <div
        data-testid={props.testID}
        style={{
          position: "relative",
          width: 320,
          height: 216,
          overflow: "hidden",
          ...box,
        }}
      >
        <div
          style={{
            position: "absolute",
            top: "50%",
            left: 9,
            right: 9,
            height: 32,
            marginTop: -16,
            borderRadius: 16,
            background: dark ? "#151517" : "#f4f4f5",
          }}
        />
        <div
          style={{
            position: "relative",
            display: "flex",
            height: "100%",
            justifyContent: "center",
            gap: 14,
          }}
        >
          {columns.map((col, n) =>
            col.x === undefined ? (
              <Wheel key={n} {...col} color={color} dark={dark} />
            ) : (
              <div
                key={n}
                style={{ position: "absolute", left: col.x, top: 0, bottom: 0 }}
              >
                <Wheel {...col} color={color} dark={dark} />
              </div>
            ),
          )}
        </div>
      </div>
    );
  }
  // compact (and default): grey capsules.
  return (
    <div
      data-testid={props.testID}
      style={{ display: "flex", gap: 8, alignItems: "center", ...box }}
    >
      {mode !== "time" ? (
        <Capsule text={dateText} dark={dark} color={color} />
      ) : null}
      {mode !== "date" ? (
        <Capsule text={timeText(p, locale, h24)} dark={dark} color={color} />
      ) : null}
    </div>
  );
}
