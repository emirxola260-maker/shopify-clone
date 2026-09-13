import type { Metadata } from "next";
import { Suspense } from "react";
import { Inter } from "next/font/google";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import "@/app/globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-sans" });

export const metadata: Metadata = {
  title: { default: "Admin", template: "%s · Admin" },
  description: "Store administration",
};

export default function PlatformRootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <body className="min-h-screen bg-[var(--p-bg)] text-[var(--p-text)] antialiased">
        <TooltipProvider>
          <Suspense fallback={null}>{children}</Suspense>
        </TooltipProvider>
        <Toaster position="bottom-center" richColors />
      </body>
    </html>
  );
}
