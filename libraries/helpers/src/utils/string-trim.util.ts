/**
 * Linear-time O(n) trailing character strippers that avoid polynomial ReDoS
 * backtracking from unanchored trailing quantifiers such as `/\/+$/` or `/\.+$/`.
 */
export function trimTrailingChar(value: string, char: string): string {
  if (!value || char.length !== 1) {
    return value;
  }
  const targetCode = char.charCodeAt(0);
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === targetCode) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

export function trimTrailingChars(value: string, chars: string): string {
  if (!value || !chars) {
    return value;
  }
  let end = value.length;
  while (end > 0 && chars.includes(value[end - 1])) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

export function trimTrailingSlashes(value: string): string {
  return trimTrailingChar(value, "/");
}

export function trimTrailingDots(value: string): string {
  return trimTrailingChar(value, ".");
}
