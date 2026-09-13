import { DM_Sans, Inter, Lora, Playfair_Display, Space_Grotesk } from "next/font/google";

/** Fonts selectable in theme settings. Each exposes a CSS variable used by the theme styles. */
export const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
export const playfair = Playfair_Display({ subsets: ["latin"], variable: "--font-playfair", display: "swap" });
export const dmSans = DM_Sans({ subsets: ["latin"], variable: "--font-dm-sans", display: "swap" });
export const spaceGrotesk = Space_Grotesk({ subsets: ["latin"], variable: "--font-space-grotesk", display: "swap" });
export const lora = Lora({ subsets: ["latin"], variable: "--font-lora", display: "swap" });

export const FONT_VARIABLES = [inter, playfair, dmSans, spaceGrotesk, lora].map((f) => f.variable).join(" ");

export const FONT_STACKS: Record<string, string> = {
  inter: "var(--font-inter), ui-sans-serif, system-ui, sans-serif",
  playfair: "var(--font-playfair), ui-serif, Georgia, serif",
  dm_sans: "var(--font-dm-sans), ui-sans-serif, system-ui, sans-serif",
  space_grotesk: "var(--font-space-grotesk), ui-sans-serif, system-ui, sans-serif",
  lora: "var(--font-lora), ui-serif, Georgia, serif",
};
