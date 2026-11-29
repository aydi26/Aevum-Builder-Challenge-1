import type {Metadata, Viewport} from "next";
import type {ReactNode} from "react";
import {AppShell} from "@/components/AppShell";
import "./globals.css";
import {Providers} from "./providers";

export const metadata: Metadata = {
  title: "Fiducia — pre-authorization rails for stablecoin payments",
  description:
    "Authorize, capture, void. The card-rail primitive stablecoins are missing, built on the Aevum testnet with tUSD8.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({children}: {children: ReactNode}) {
  return (
    <html lang="en">
      <body>
        <Providers>
          <AppShell>{children}</AppShell>
        </Providers>
      </body>
    </html>
  );
}
