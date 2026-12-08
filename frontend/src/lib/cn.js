/** Join conditional class names cleanly without extra whitespace. */
export function cn(...inputs) {
  return inputs
    .flat(Infinity)
    .filter((item) => typeof item === "string" && item.trim().length > 0)
    .join(" ");
}
