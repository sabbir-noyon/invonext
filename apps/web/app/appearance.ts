export const appearanceCookie = "invonext_appearance";
export type Appearance = "light" | "dark" | "system";

export function readAppearance(value: string | undefined): Appearance {
  return value === "light" || value === "dark" ? value : "system";
}
