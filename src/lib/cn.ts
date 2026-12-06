export type ClassValue = string | number | false | null | undefined | ClassValue[];

/** 轻量 className 合并：过滤空值后拼接。Tailwind 类冲突由组件自身保证，不做去重。 */
export function cn(...inputs: ClassValue[]): string {
  const out: string[] = [];
  const walk = (value: ClassValue): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (typeof value === 'string' && value.length > 0) out.push(value);
  };
  for (const input of inputs) walk(input);
  return out.join(' ');
}
