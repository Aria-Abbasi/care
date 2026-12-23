export function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid HR operation");
}
export function field(f: FormData, k: string, optional = false) {
  const s = f.get(k) ?? "";
  check(typeof s === "string" && s.length <= 400 && (optional || s.trim()));
  return s.trim();
}
export function date(f: FormData, k: string) {
  const d = field(f, k);
  check(
    /^[12]\d{3}-\d\d-\d\d$/.test(d) &&
      new Date(d).toISOString().slice(0, 10) === d,
  );
  return d;
}
export function today() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tehran" }).format(
    new Date(),
  );
}
export function age(b: string) {
  const d = today();
  return +d.slice(0, 4) - +b.slice(0, 4) - Number(d.slice(5) < b.slice(5));
}
