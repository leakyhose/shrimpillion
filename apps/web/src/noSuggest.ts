import { useState } from "react";

/**
 * Props for a text input that browsers and password managers should never suggest anything in.
 * "off" stops the browser remembering what was typed. Chrome still offers saved cards and addresses
 * on "off" fields it thinks it recognises, so the field also gets a new name every time it mounts.
 */
export function useNoSuggest() {
  const [name] = useState(() => `shrimp-${Array.from({ length: 10 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("")}`);
  return {
    name,
    autoComplete: "off",
    autoCorrect: "off",
    spellCheck: false,
    "data-1p-ignore": true,
    "data-lpignore": "true",
    "data-form-type": "other",
  } as const;
}
