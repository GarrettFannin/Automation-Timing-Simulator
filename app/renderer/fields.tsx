import { useEffect, useState } from "react";
import type { RangeInput } from "../../src/schema/time.js";
import { cleanId } from "../../src/edit/model.js";

/** A text box that commits on Enter or when it loses focus. Escape puts the old value back. */
export function TextField(props: {
  value: string;
  onCommit: (v: string) => void;
  placeholder?: string;
  multiline?: boolean;
  width?: number | string;
  testId?: string;
}) {
  const [text, setText] = useState(props.value);
  useEffect(() => setText(props.value), [props.value]);
  const commit = () => {
    if (text !== props.value) props.onCommit(text);
  };
  const common = {
    value: text,
    placeholder: props.placeholder,
    "data-testid": props.testId,
    style: { width: props.width ?? "100%" },
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setText(e.target.value),
    onBlur: commit,
  };
  if (props.multiline) return <textarea rows={3} {...common} />;
  return (
    <input
      {...common}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        if (e.key === "Escape") setText(props.value);
      }}
    />
  );
}

export function NumberField(props: { value: number | undefined; onCommit: (v: number | undefined) => void; width?: number; allowEmpty?: boolean; testId?: string }) {
  const [text, setText] = useState(props.value === undefined ? "" : String(props.value));
  useEffect(() => setText(props.value === undefined ? "" : String(props.value)), [props.value]);
  const commit = () => {
    if (text.trim() === "") {
      if (props.allowEmpty && props.value !== undefined) props.onCommit(undefined);
      else setText(props.value === undefined ? "" : String(props.value));
      return;
    }
    const n = Number(text);
    if (!Number.isFinite(n)) {
      setText(props.value === undefined ? "" : String(props.value));
      return;
    }
    if (n !== props.value) props.onCommit(n);
  };
  return (
    <input
      className="num"
      data-testid={props.testId}
      style={{ width: props.width ?? 70 }}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && commit()}
    />
  );
}

/** min / typ / max. Writes one number when all three are equal. */
export function RangeField(props: { value: RangeInput | undefined; onCommit: (v: RangeInput) => void; unit?: string; testId?: string }) {
  const r = props.value === undefined ? undefined : typeof props.value === "number" ? { min: props.value, typ: props.value, max: props.value } : props.value;
  const set = (k: "min" | "typ" | "max", n: number | undefined) => {
    if (n === undefined || n < 0) return;
    const base = r ?? { min: n, typ: n, max: n };
    let next = { ...base, [k]: n };
    // typing only "typ" into an empty or single value moves all three, which is what people expect
    if (!r || (k === "typ" && base.min === base.typ && base.typ === base.max)) next = { min: n, typ: n, max: n };
    props.onCommit(next.min === next.typ && next.typ === next.max ? next.typ : next);
  };
  const bad = r && (r.min > r.typ || r.typ > r.max);
  return (
    <span className={`range ${bad ? "bad" : ""}`} data-testid={props.testId}>
      <NumberField value={r?.min} onCommit={(n) => set("min", n)} width={56} />
      <NumberField value={r?.typ} onCommit={(n) => set("typ", n)} width={56} />
      <NumberField value={r?.max} onCommit={(n) => set("max", n)} width={56} />
      {props.unit && <span className="unit">{props.unit}</span>}
    </span>
  );
}

export function Select<T extends string>(props: {
  value: T | undefined;
  options: (T | { value: T; label: string })[];
  onChange: (v: T) => void;
  placeholder?: string;
  testId?: string;
}) {
  const opts = props.options.map((o) => (typeof o === "string" ? { value: o, label: o } : o));
  const known = props.value === undefined || opts.some((o) => o.value === props.value);
  return (
    <select data-testid={props.testId} value={props.value ?? ""} onChange={(e) => props.onChange(e.target.value as T)}>
      {(props.value === undefined || props.placeholder) && <option value="" disabled>{props.placeholder ?? "choose…"}</option>}
      {!known && <option value={props.value}>{props.value} (missing)</option>}
      {opts.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function rangeText(v: RangeInput | boolean | undefined, unit = ""): string {
  if (v === undefined) return "–";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "number") return `${v}${unit ? " " + unit : ""}`;
  return v.min === v.max ? `${v.typ}${unit ? " " + unit : ""}` : `${v.min}/${v.typ}/${v.max}${unit ? " " + unit : ""}`;
}

/** An id box: cleans up what is typed, shows the result and any clash right under it, renames on Enter / leaving the box. */
export function IdField(props: { value: string; kind: "step" | "block" | "signal" | "subsystem" | "buffer"; taken: string[]; onRename: (to: string) => void; testId?: string }) {
  const [text, setText] = useState(props.value);
  const [problem, setProblem] = useState<string | undefined>();
  useEffect(() => {
    setText(props.value);
    setProblem(undefined);
  }, [props.value]);
  const cleaned = cleanId(text, props.kind === "subsystem" || props.kind === "buffer" ? "block" : props.kind);
  const what = props.kind === "block" ? "device" : props.kind;
  const clash = cleaned !== props.value && props.taken.includes(cleaned);
  const commit = () => {
    if (cleaned === props.value) {
      setText(props.value);
      return;
    }
    if (!cleaned) {
      setProblem(`An id needs at least one letter. Kept "${props.value}".`);
      setText(props.value);
      return;
    }
    if (clash) {
      setProblem(`There is already a ${what} "${cleaned}". Kept "${props.value}".`);
      setText(props.value);
      return;
    }
    setProblem(undefined);
    props.onRename(cleaned);
  };
  return (
    <span className="idfield">
      <input
        value={text}
        data-testid={props.testId}
        className={clash ? "bad" : ""}
        onChange={(e) => {
          setText(e.target.value);
          setProblem(undefined);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") setText(props.value);
        }}
      />
      {text !== props.value && cleaned && cleaned !== text && !clash && <span className="idhint">will be saved as {cleaned}</span>}
      {clash && <span className="idhint bad">there is already a {what} "{cleaned}"</span>}
      {problem && <span className="idhint bad">{problem}</span>}
    </span>
  );
}
