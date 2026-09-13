import { Suspense } from "react";
import { Inter } from "next/font/google";
import "@/app/globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-sans" });

/** Root layout for every storefront host. The store itself is resolved in s/[store]/layout.tsx. */
export default function StorefrontRootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <body className="min-h-screen bg-white text-neutral-900 antialiased">
        <Suspense fallback={null}>{children}</Suspense>
      </body>
    </html>
  );
}
