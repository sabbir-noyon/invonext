"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import {
  appearanceCookie,
  readAppearance,
  type Appearance,
} from "./appearance";

const appearanceContext = createContext<{
  appearance: Appearance;
  update: (value: Appearance) => void;
} | null>(null);

export function AppearanceProvider({
  initialAppearance,
  children,
}: {
  initialAppearance: Appearance;
  children: ReactNode;
}) {
  const [appearance, setAppearance] = useState(initialAppearance);

  function update(value: Appearance) {
    setAppearance(value);
    document.documentElement.dataset.theme = value;
    const secure = location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `${appearanceCookie}=${value}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
  }

  return (
    <appearanceContext.Provider value={{ appearance, update }}>
      {children}
    </appearanceContext.Provider>
  );
}

export function AppearanceControl() {
  const context = useContext(appearanceContext);
  if (!context) throw new Error("Appearance context is missing.");

  return (
    <label className="appearance-control">
      Appearance
      <select
        value={context.appearance}
        onChange={(event) => context.update(readAppearance(event.target.value))}
      >
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
    </label>
  );
}
