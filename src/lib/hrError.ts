export class HrError extends Error {
  constructor(
    public status = 400,
    message = "عملیات منابع انسانی نامعتبر است",
    public code = "INVALID_HR_OPERATION",
  ) {
    super(message);
  }
}

export function check(
  ok: unknown,
  status = 400,
  message = "عملیات منابع انسانی نامعتبر است",
  code = "INVALID_HR_OPERATION",
): asserts ok {
  if (!ok) throw new HrError(status, message, code);
}
