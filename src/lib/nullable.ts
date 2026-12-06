/**
 * 生成客户端的类型里，部分「可空标量」被兜底成了 `Record<string, unknown> | null`
 * （生成器对 nullable schema 的保守处理），运行时实际是 string / number / boolean。
 * 读取时统一走这里，不要直接当对象用；写入 Mock 时用 toNullable。
 */
export function asText(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return null;
}

export function asNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function asBoolean(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return null;
}

/** 把可空标量塞进 DTO 里被标成 `Record<string, unknown> | null` 的字段。 */
export function toNullable<T>(value: T | null | undefined): Record<string, unknown> | null {
  return (value ?? null) as unknown as Record<string, unknown> | null;
}

/** 从 `Record<string, unknown> | null` 形状的字段里取字符串。 */
export function textOf(value: unknown): string {
  return asText(value) ?? '';
}
