"use client";

import {RainbowKitProvider, darkTheme, lightTheme} from "@rainbow-me/rainbowkit";
import "@rainbow-me/rainbowkit/styles.css";
import {QueryClient, QueryClientProvider} from "@tanstack/react-query";
import {useState, type ReactNode} from "react";
import {WagmiProvider} from "wagmi";
import {wagmiConfig} from "@/lib/wagmi";

export function Providers({children}: {children: ReactNode}) {
  // One client per mount, created lazily — a module-level QueryClient leaks
  // cache between requests when the App Router renders on the server.
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // Testnet blocks are the source of truth; don't serve stale money.
            staleTime: 5_000,
            retry: 2,
          },
        },
      }),
  );

  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <RainbowKitProvider
          theme={{lightMode: lightTheme(), darkMode: darkTheme()}}
          modalSize="compact"
          initialChain={wagmiConfig.chains[0]}
        >
          {children}
        </RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
