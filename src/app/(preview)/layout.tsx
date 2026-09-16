import { Suspense } from "react";
import { Inter } from "next/font/google";
import "@/app/globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-sans" });

/** Root document of the theme editor's preview frame: the storefront's shell, nothing of the admin. */
export default function PreviewRootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <body className="min-h-screen bg-white text-neutral-900 antialiased">
        <Suspense fallback={null}>{children}</Suspense>
      </body>
    </html>
  );
}
