import type { ReactNode } from "react";
export function Form({
  id = "",
  op,
  title,
  target = "",
  children,
}: {
  id?: string;
  op: string;
  title: string;
  target?: string;
  children?: ReactNode;
}) {
  return (
    <form
      action="/api/hr"
      method="post"
      autoComplete="off"
      className="flex flex-wrap items-end gap-3 my-3"
    >
      <input type="hidden" name="personId" value={id} />
      <input type="hidden" name="action" value={op} />
      <input type="hidden" name="target" value={target} />
      {children}
      <button className="rounded-xl bg-teal-700 text-white px-4 py-2">
        {title}
      </button>
    </form>
  );
}
export function Input({
  name,
  label,
  type = "text",
  value,
  optional = false,
}: {
  name: string;
  label: string;
  type?: string;
  value?: string;
  optional?: boolean;
}) {
  return (
    <label className="grid gap-1">
      {label}
      <input
        required={!optional}
        type={type}
        name={name}
        defaultValue={value}
        className="border bg-transparent rounded-lg p-2 w-44"
      />
    </label>
  );
}
