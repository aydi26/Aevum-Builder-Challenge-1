import type {Metadata, Viewport} from "next";
import type {ReactNode} from "react";
import "./globals.css";
import {Providers} from "./providers";

export const metadata: Metadata = {
  title: "Hold8 — pre-authorization rails for stablecoin payments",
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
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
